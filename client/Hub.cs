using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Together
{
    public sealed class Map : Dictionary<string, object>
    {
        public Map(params object[] pairs)
        {
            for (int i=0; i+1<pairs.Length; i+=2) this[(string)pairs[i]]=pairs[i+1];
        }
        private Map(IDictionary<string, object> source):base(source){}
        object Read(string key) { object v; return TryGetValue(key,out v) ? v : null; }
        public string Str(string key) { return Convert.ToString(Read(key), CultureInfo.InvariantCulture) ?? ""; }
        public int Int(string key) { int v; return int.TryParse(Str(key),out v)? v : 0; }
        public bool Bool(string key) { return true.Equals(Read(key)); }
        public Map Obj(string key) { var d=Read(key) as IDictionary<string,object>; return d==null?new Map():new Map(d); }
        public List<Map> List(string key) {
            var result=new List<Map>();
            var list=Read(key) as IEnumerable;
            if (list!=null) foreach(var item in list) {
                var d=item as IDictionary<string,object>;
                if(d!=null) result.Add(new Map(d));
            }
            return result;
        }
        public static Map Parse(string data) {
            return new Map(new JavaScriptSerializer { RecursionLimit=24 }.Deserialize<Dictionary<string,object>>(data));
        }
        public string Json() { return new JavaScriptSerializer().Serialize(this); }
    }

    // Called on the WPF dispatcher thread. A new session cancels the old connection
    // and discards its pending writes rather than replaying them after resume.
    public sealed partial class Hub : IDisposable
    {
        public bool IsPeer {get;private set;}
        public event Action<string,string> PeerInfo = delegate {};
        public string PeerCode {get;private set;}
        public void CreatePeer(string name,string target,string signal="",int switchVotes=0) { StartPeer(name,target,null,signal,switchVotes); }
        public void JoinPeer(string invite,string name,string signal="") { StartPeer(name,"",invite.Trim(),signal); }
        public void Offer() { Publish(true); }
        public event Action<Map> State = delegate {};
        public event Action<string> Status = delegate {};
        public event Action<string> Ended = delegate {};
        public event Action<string> Notice = delegate {};
        public string Url { get; private set; }
        public const string Local="ws://127.0.0.1:8765";
        readonly string folder;
        readonly Dictionary<string,string> tickets=new Dictionary<string,string>();
        Map preferences=new Map();
        Session session;
        readonly LocalServer local = new LocalServer();
        sealed class Session
        {
            public CancellationTokenSource Stop=new CancellationTokenSource();
            public ClientWebSocket Socket;
            public SemaphoreSlim Writes=new SemaphoreSlim(1,1);
            public string Token="",Room="";
            public bool Ready;
        }
        public Hub() : this(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"TogetherScroll")) {}
        internal Hub(string storagePath) {
            folder=storagePath;
            Log("客户端启动 " + typeof(Hub).Assembly.GetName().Version);
            ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;
            try { preferences=Map.Parse(File.ReadAllText(Path.Combine(folder,"settings.json"))); } catch {}
            if(!preferences.ContainsKey("server")) {
                try {
                    var address=File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"server.txt")).Trim();
                    var endpoint=Normalize(address);
                    if(endpoint!=null && endpoint.StartsWith("wss://")) preferences["server"]=endpoint;
                } catch(IOException) {} catch(UnauthorizedAccessException) {}
            }
            PeerCode="";
            Url=Local;
        }
        public string Get(string key,string fallback="") {
            return preferences.ContainsKey(key)?preferences.Str(key):fallback;
        }
        public void Save(string key,string value) {
            if(Get(key,null)==value) return;
            preferences[key]=value;
            try {
                Directory.CreateDirectory(folder);
                File.WriteAllText(Path.Combine(folder,"settings.json"),preferences.Json(),Encoding.UTF8);
            } catch (IOException) {} catch(UnauthorizedAccessException) {}
        }
        public void Create(string url,string name,string target,int switchVotes=0) {
            Connect(url,new Map("type","create","name",name.Trim(),"target",target.Trim(),"switchVotes",switchVotes));
        }
        public void Join(string url,string room,string name) {
            var parts=Regex.Split(room.Trim(),@"\s+");
            if(parts.Length==2) { url=parts[0]; room=parts[1]; }
            Connect(url,new Map("type","join","room",room.Trim(),"name",name.Trim()));
        }
        // Bind the rejoin ticket to this user, endpoint, room and guest nickname.
        // The host and extension never persist their account control sessions.
        string Ticket(Map hello,string token) {
            if(hello.Str("type")!="join" || !Regex.IsMatch(hello.Str("room"),"^[0-9]{8}$")) return "";
            try {
                string service=IsPeer && rtcHost!="" ? "peer-"+rtcHost : Url;
                var key=Encoding.UTF8.GetBytes(service+"\n"+hello.Str("room")+"\n"+hello.Str("name"));
                var cacheKey=Convert.ToBase64String(key);
                string cached;
                if(token==null && tickets.TryGetValue(cacheKey,out cached)) return cached;
                if(token!=null) tickets[cacheKey]=token;
                byte[] hash;
                using(var sha=SHA256.Create()) hash=sha.ComputeHash(key);
                string dir=Path.Combine(folder,"sessions");
                Directory.CreateDirectory(dir);
                string file=Path.Combine(dir,BitConverter.ToString(hash)+".bin");
                if(token==null) {
                    if(File.Exists(file) && File.GetLastWriteTimeUtc(file)>DateTime.UtcNow.AddDays(-1))
                        return Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(file),hash,DataProtectionScope.CurrentUser));
                } else {
                    File.WriteAllBytes(file,ProtectedData.Protect(Encoding.UTF8.GetBytes(token),hash,DataProtectionScope.CurrentUser));
                    foreach(string f in Directory.EnumerateFiles(dir,"*.bin"))
                        if(File.GetLastWriteTimeUtc(f)<DateTime.UtcNow.AddDays(-1)) File.Delete(f);
                }
            } catch(IOException) {} catch(UnauthorizedAccessException) {} catch(CryptographicException) {}
            return "";
        }
        static string Normalize(string url) {
            Uri u;
            if(string.IsNullOrWhiteSpace(url)) url=Local;
            if (!Uri.TryCreate(url.Trim(),UriKind.Absolute,out u) ||
                (u.Scheme!="wss" && !(u.Scheme=="ws" && (u.Host=="127.0.0.1" || u.Host=="localhost" || u.Host=="[::1]"))) ||
                u.UserInfo!="" || u.Query!="" || u.Fragment!="" || u.Port<=0) return null;
            return u.AbsolutePath=="/"? u.GetLeftPart(UriPartial.Authority) : u.AbsoluteUri;
        }
        async void Connect(string address,Map hello)
        {
            if(session!=null) return;
            string url=Normalize(address);
            if(url==null) { Ended("请使用 wss:// 开头的服务器地址，或使用默认的本机服务。");return; }
            Url=url;
            lastDisplay="";
            lastRound=-1;
            Log((hello.Str("type")=="join" ? "加入" : "创建") + (IsPeer ? " P2P 房间" : url.StartsWith("wss:") ? " 公网房间" : " 本机房间"));
            string ticket=Ticket(hello,null);
            if(ticket!="") hello["token"]=ticket;
            var s=session=new Session();
            Status("正在连接房间服务…");
            try {
                if((url==Local || url=="ws://localhost:8765") && hello.Str("type")=="create")
                    await local.Ensure(s.Stop.Token);
                int failures=0;
                while (session==s) {
                    string finish=null;
                    s.Ready=false;
                    s.Writes=new SemaphoreSlim(1,1);
                    using(var socket=s.Socket=new ClientWebSocket()) {
                        socket.Options.KeepAliveInterval=TimeSpan.FromSeconds(15);
                        socket.Options.Proxy=null;
                        try {
                            using(var limit=CancellationTokenSource.CreateLinkedTokenSource(s.Stop.Token)) {
                                limit.CancelAfter(9000);
                                await socket.ConnectAsync(new Uri(url),limit.Token);
                                if(session!=s) return;
                                var login=s.Token=="" ? hello : new Map("type","resume","room",s.Room,"token",s.Token);
                                await Write(socket,s.Writes,login,limit.Token);
                            }
                            while(session==s) {
                                var data=await Receive(socket,s.Stop.Token,s.Ready?55000:12000);
                                if(session!=s || data==null) break;
                                switch(data.Str("type")) {
                                    case "welcome":
                                        s.Token=data.Str("token"); s.Room=data.Str("room");
                                        Ticket(hello,s.Token); break;
                                    case "state":
                                        if(!s.Ready) { Log("房间连接成功"); s.Ready=true; failures=0; Heartbeat(s,socket); }
                                        LogState(data);
                                        State(data);
                                        if(session==s && IsPeer && !guestPeer && !published) Publish(false);
                                        break;
                                    case "notice":
                                        LogResult(data.Str("message"));
                                        Notice(data.Str("message")); break;
                                    case "error":
                                        LogFailure(data.Str("message"));
                                        if(data.Bool("fatal") || !s.Ready) finish=data.Str("message");
                                        else Notice(data.Str("message")); break;
                                }
                                if(finish!=null) break;
                            }
                        } catch(WebSocketException ex) { Log("WebSocket " + ex.WebSocketErrorCode); }
                        catch(OperationCanceledException) { if(session==s) Log("房间通信超时"); }
                        catch(IOException) { Log("房间通信中断"); }
                        catch(ObjectDisposedException) {}
                        finally { s.Ready=false; }
                    }
                    if(session!=s) return;
                    if(finish!=null) { Finish(s,finish);return; }
                    if(s.Token=="" || ++failures>12) {
                        Finish(s,url==Local ? "连接失败，请确认本机房间已创建。异地加入请粘贴完整邀请。" : "无法连接房间服务，请检查服务器地址和网络。");
                        return;
                    }
                    Log("房间重连 " + failures);
                    Status("连接中断，正在重连（"+failures+"/12）…");
                    await Task.Delay(Math.Min(8000,500*failures),s.Stop.Token);
                }
            } catch(OperationCanceledException) { if(session==s) Finish(s,"连接超时"); }
            catch(Exception ex) { Log("房间连接异常 " + ex.GetType().Name); if(session==s) Finish(s,"连接失败 · "+ex.Message); }
        }
        async void Heartbeat(Session s,ClientWebSocket socket) {
            try {
                while(session==s && socket==s.Socket && s.Ready) {
                    await Task.Delay(20000,s.Stop.Token);
                    if(session==s && socket==s.Socket && s.Ready) Send("ping");
                }
            } catch(OperationCanceledException) {}
        }
        static async Task<Map> Receive(ClientWebSocket socket,CancellationToken stop,int timeout) {
            using(var limit=CancellationTokenSource.CreateLinkedTokenSource(stop)) {
                limit.CancelAfter(timeout);
                byte[] bytes=new byte[65536]; int len=0;
                while(len<bytes.Length) {
                    var part=await socket.ReceiveAsync(new ArraySegment<byte>(bytes,len,bytes.Length-len),limit.Token);
                    if(part.MessageType!=WebSocketMessageType.Text) return null;
                    len+=part.Count;
                    if(part.EndOfMessage) return Map.Parse(Encoding.UTF8.GetString(bytes,0,len));
                }
                throw new InvalidDataException("服务器响应过长");
            }
        }
        static async Task Write(ClientWebSocket socket, SemaphoreSlim gate,Map packet,CancellationToken stop) {
            using(var limit=CancellationTokenSource.CreateLinkedTokenSource(stop)) {
                limit.CancelAfter(5000);
                await gate.WaitAsync(limit.Token);
                try {
                    var bytes=Encoding.UTF8.GetBytes(packet.Json());
                    await socket.SendAsync(new ArraySegment<byte>(bytes),WebSocketMessageType.Text,true,limit.Token);
                } finally { gate.Release(); }
            }
        }
        public async void Send(string type,params object[] pairs) {
            var s=session;
            if(s==null || !s.Ready) { Notice("连接尚未就绪，请稍后再试");return; }
            var socket=s.Socket;
            try {
                var packet=new Map(pairs); packet["type"]=type;
                if (type=="vote" || type=="direct" || type=="pairCode") Log("发送 " + type);
                if (type=="action" || type=="decide") {
                    var action=packet.Str("action");
                    if (action=="like" || action=="favorite" || action=="comment" || action=="share")
                        Log("发送 " + type + " " + action);
                }
                await Write(socket,s.Writes,packet,s.Stop.Token);
            } catch(Exception) {
                if(session==s && s.Socket==socket) {
                    Log("房间发送失败");
                    s.Ready=false;
                    try { socket.Abort(); } catch(ObjectDisposedException) {}
                }
            }
        }
        void Finish(Session s,string message) {
            if(session!=s) return;
            Log(message=="" ? "离开房间" : "房间连接结束");
            session=null;
            s.Stop.Cancel();
            StopPeer();
            Ended(message);
        }
        public void Leave() {
            var s=session;
            if(s==null) { if(IsPeer) {StopPeer(); Ended("");} return; }
            if(s.Ready) Send("leave");
            Finish(s,"");
        }
        public void Dispose() {
            if(session!=null) {
                var s=session;
                session=null;
                if(s.Ready && s.Socket!=null && s.Writes.Wait(0)) {
                    try {
                        var bytes=Encoding.UTF8.GetBytes("{\"type\":\"leave\"}");
                        s.Socket.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text,true,CancellationToken.None).Wait(350);
                    } catch {}
                }
                s.Stop.Cancel();
            }
            StopPeer();
            local.Dispose();
        }
    }

    internal sealed class LocalServer : IDisposable
    {
        Process owned;
        static async Task<bool> Running() {
            try {
                var req=(HttpWebRequest)WebRequest.Create("http://127.0.0.1:8765/health");
                req.Proxy=null; req.AllowAutoRedirect=false;
                using(var timeout=new CancellationTokenSource(1200))
                using(timeout.Token.Register(req.Abort))
                using(var resp=await req.GetResponseAsync())
                using(var reader=new StreamReader(resp.GetResponseStream())) {
                    return Map.Parse(await reader.ReadToEndAsync()).Str("service")=="together-scroll";
                }
            } catch { return false; }
        }
        public async Task Ensure(CancellationToken token) {
            if(await Running()) return;
            token.ThrowIfCancellationRequested();
            var root=AppDomain.CurrentDomain.BaseDirectory;
            string server=Path.Combine(root,"server");
            var runtime=Path.Combine(server,"node.exe");
            if(!File.Exists(Path.Combine(server,"index.js"))) throw new FileNotFoundException("请解压完整的软件包后再运行，缺少 server 目录。");
            if(owned==null||owned.HasExited) {
                var info=new ProcessStartInfo(File.Exists(runtime)?runtime:"node.exe","index.js") {
                    UseShellExecute=false,WorkingDirectory=server,CreateNoWindow=true
                };
                info.EnvironmentVariables["HOST"]="127.0.0.1";
                info.EnvironmentVariables["PORT"]="8765";
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                owned=Process.Start(info);
            }
            for(int i=0;i<24;i++) {
                await Task.Delay(140,token);
                if(await Running()) return;
                if(owned.HasExited) break;
            }
            throw new IOException("本机服务未启动，请检查 8765 端口是否被占用、运行文件是否齐全。");
        }
        public void Dispose() {
            if(owned!=null) {
                try { if(!owned.HasExited) owned.Kill(); } catch {}
                owned.Dispose(); owned=null;
            }
        }
    }
}
