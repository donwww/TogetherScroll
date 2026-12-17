using System;
using System.Linq;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;
using System.Text;
using System.Windows.Threading;
using Together;

internal class Network
{
    sealed class Client:IDisposable {
        public Hub hub=new Hub(System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"test-data"));
        public Map state=new Map();
        public string error="";
        public Client(){
            hub.State += m => { state=m; };
            hub.Notice += msg => { error=msg; };
            hub.Ended += msg => { state=new Map(); error=msg; if(msg!="") Console.WriteLine("Ended "+msg); };
        }
        public void Dispose(){ hub.Dispose(); }
    }
    static async Task Until(Func<bool> condition,string step){
        int limit=Environment.GetEnvironmentVariable("TEST_SIGNAL")=="peerjs"?1100:420;
        for(int i=0;i<limit;i++) {
            if(condition()) { Console.WriteLine("OK "+step);return; }
            await Task.Delay(35);
        }
        throw new Exception("Timeout: "+step);
    }
    static async Task Wire(ClientWebSocket sock, params object[] pairs){
        var bytes=Encoding.UTF8.GetBytes(new Map(pairs).Json());
        await sock.SendAsync(new ArraySegment<byte>(bytes),WebSocketMessageType.Text,true,CancellationToken.None);
    }
    static async Task<Map> Read(ClientWebSocket sock,string type){
        byte[] bytes=new byte[10000];
        var r=await sock.ReceiveAsync(new ArraySegment<byte>(bytes),new CancellationTokenSource(5000).Token);
        var packet=Map.Parse(Encoding.UTF8.GetString(bytes,0,r.Count));
        if(packet.Str("type")!=type) throw new Exception("Unexpected "+packet.Json());
        return packet;
    }
    static async Task Run(){
        var url=Environment.GetEnvironmentVariable("TEST_URL")??Hub.Local;
        bool peer=url=="peer";
        var signal=Environment.GetEnvironmentVariable("TEST_SIGNAL")??"";
        using(var host=new Client())
        using(var guest=new Client())
        using(var bridge=new ClientWebSocket()) {
            if(peer) {
                host.hub.PeerInfo+=(kind,txt)=>{
                    Console.WriteLine("Host "+kind+(kind=="error" || kind=="unavailable"?" "+txt:""));
                };
                guest.hub.PeerInfo+=(kind,txt)=>{
                    Console.WriteLine("Guest "+kind);
                };
                host.hub.CreatePeer("展示电脑","好友甲",signal,3);
            } else host.hub.Create(url,"展示电脑","好友甲",3);
            await Until(()=>host.state.Str("pairCode").Length==10,"room creation and host pairing code");
            url=host.hub.Url;
            string invite=url+" "+host.state.Str("room");
            string shortCode="";
            if(peer) {
                await Until(()=>host.hub.PeerCode.Length==8,"short code published on create");
                shortCode=host.hub.PeerCode;
                if(!shortCode.All(Char.IsDigit)) throw new Exception("code format");
                int idle;
                if(int.TryParse(Environment.GetEnvironmentVariable("TEST_INVITE_IDLE"),out idle) && idle>0) {
                    Console.WriteLine("Testing idle invite for "+idle+" seconds");
                    await Task.Delay(idle*1000);
                    if(shortCode!=host.hub.PeerCode) throw new Exception("unexpected expiry");
                }
                guest.hub.JoinPeer(shortCode,"朋友A",signal);
            } else guest.hub.Join("",invite,"朋友A");
            await Until(()=>guest.state.Int("need")==2,"guest joins with code, no manual reply");
            await Until(()=>guest.state.Int("switchVotes")==3,"guest sees host's fixed switch vote threshold");
            host.hub.Send("set","key","switchVotes","value",0);
            await Until(()=>guest.state.Int("switchVotes")==0,"host restores majority for this room");
            if(peer && Environment.GetEnvironmentVariable("YQS_TEST_NO_UDP")=="1") {
                await Until(()=>host.hub.PeerNetwork.Contains("中继 1 人") && guest.hub.PeerNetwork.Contains("加密中继"),"relay fallback");
                await Until(()=>guest.hub.PeerNetwork.Contains("平均往返"),"measured round trip");
            }
            string me=guest.state.Str("me");
            if(guest.state.Str("pairCode")!="") throw new Exception("pairCode leaked");
            bridge.Options.Proxy=null;
            await bridge.ConnectAsync(new Uri(url),CancellationToken.None);
            await Wire(bridge,"type","pair","code",host.state.Str("pairCode"));
            await Read(bridge,"welcome");
            await Wire(bridge,"type","video","video","","reason","hidden");
            await Until(()=>guest.state.Str("videoReason")=="hidden" && guest.state.Bool("paired"),"hidden player diagnosed");
            await Wire(bridge,"type","video","video","","reason","ambiguous");
            await Until(()=>guest.state.Str("videoReason")=="ambiguous","multiple players diagnosed");
            await Wire(bridge,"type","video","video","video-1");
            await Until(()=>guest.state.Str("video")=="video-1","bridge pairing");
            int round=guest.state.Int("round");
            host.hub.Send("member","id",me,"direct",false);
            await Until(()=>guest.state.List("members").Any(m=>m.Str("id")==me&&!m.Bool("direct")),"per-guest revocation");
            guest.hub.Send("direct","round",round,"direction","down");
            await Until(()=>guest.error.Contains("直切"),"server denies unauthorized direct switch");
            guest.hub.Send("rate","round",round,"rating","good");
            await Until(()=>host.state.Int("good")==1,"positive rating");
            guest.hub.Send("rate","round",round,"rating","bad");
            await Until(()=>host.state.Int("bad")==1&&host.state.Int("good")==0,"changed rating");
            guest.hub.Send("emoji","round",round,"emoji","😂");
            if((await Read(bridge,"emoji")).Str("emoji")!="😂") throw new Exception("emoji");
            foreach (string action in new[]{"like","favorite","share","comment"}) {
                string body=action=="share"?"好友甲":action=="comment"?"未修改的测试评论":"";
                guest.hub.Send("action","round",round,"action",action,"text",body,
                    "intent","create","commentRevision",guest.state.Str("commentRevision"));
                await Until(()=>host.state.List("proposals").Any(m=>m.Str("action")==action && m.Int("count")==1),
                    "guest proposal "+action);
                if(action=="comment") {
                    await Until(()=>guest.state.List("proposals").Any(m=>m.Bool("canEdit")),"author can edit");
                    if(host.state.List("proposals").Any(m=>m.Bool("canEdit"))) throw new Exception("Host can edit guest comment");
                    body="修改后的测试评论";
                    guest.hub.Send("action","round",round,"action",action,"text",body,
                        "intent","edit","commentRevision",guest.state.Str("commentRevision"));
                    await Until(()=>host.state.List("proposals").Any(m=>m.Str("text")==body && m.Int("count")==1),
                        "edit restarts the vote");
                }
                host.hub.Send("action","round",round,"action",action,"text",body,
                    "intent","vote","commentRevision",host.state.Str("commentRevision"));
                var command=await Read(bridge,"execute");
                if(command.Str("action")!=action || command.Str("text")!=body) throw new Exception("Wrong action or text");
                await Wire(bridge,"type","result","id",command.Str("id"),"ok",true,"message",action=="comment"?"评论成功":"操作已完成");
                await Until(()=>guest.state.List("proposals").Any(m=>m.Str("action")==action && m.Str("status")=="done") &&
                    !guest.state.Bool("busy"),"bridge completed "+action);
            }
            guest.hub.Send("vote","round",round,"direction","down");
            await Until(()=>host.state.Int("down")==1&&!host.state.Bool("busy"),"one vote not enough");
            await Wire(bridge,"type","video","video","video-1","reason","ready");
            host.hub.Send("vote","round",round,"direction","down");
            if((await Read(bridge,"execute")).Str("action")!="down") throw new Exception("direction");
            await Wire(bridge,"type","video","video","video-2");
            await Until(()=>guest.state.Int("round")>round&&guest.state.Int("bad")==0,"confirmed page change");
            guest.hub.Leave();
            await Until(()=>host.state.Int("need")==1,"clean leave");
            string logPath=System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"diagnostic-test.txt");
            host.hub.ExportLog(logPath);
            string log=System.IO.File.ReadAllText(logPath);
            if(!log.Contains("展示端 hidden") || !log.Contains("展示端 ambiguous") || !log.Contains("展示端 ready") ||
                log.Contains("朋友A") || log.Contains("展示电脑") || log.Contains("好友甲") || log.Contains("video-1") ||
                log.Contains("测试评论") || !log.Contains("网页 评论成功") ||
                log.Contains(url) || log.Contains(me) || (peer && (log.Contains(shortCode) || !log.Contains("P2P peer_linked"))))
                throw new Exception("Unexpected diagnostic log contents");
            Console.WriteLine("OK diagnostic export and redaction");
            if(peer) guest.hub.JoinPeer(shortCode,"朋友A",signal); else guest.hub.Join("",invite,"朋友A");
            await Until(()=>guest.state.Str("me")==me && guest.state.List("members").Any(m=>m.Str("id")==me&&!m.Bool("direct")),"same identity and permissions on rejoin");
            if(peer) {
                host.hub.Offer();
                await Until(()=>host.hub.PeerCode.Length==8 && host.hub.PeerCode!=shortCode,"revoke old invitation");
                guest.hub.Send("rate","round",guest.state.Int("round"),"rating","good");
                await Until(()=>host.state.Int("good")==1,"rotation preserves existing connections");
            }
            guest.error="";
            host.hub.Leave();
            await Until(()=>guest.error.Contains("解散") || (peer && guest.error.Contains("连接中断")),"host dissolution");
        }
    }
    [STAThread]
    static int Main(){
        var d=Dispatcher.CurrentDispatcher;
        SynchronizationContext.SetSynchronizationContext(new DispatcherSynchronizationContext(d));
        int code=1;
        d.InvokeAsync(new Action(async delegate {
            try { await Run(); code=0; }
            catch(Exception ex){Console.WriteLine(ex);}
            d.InvokeShutdown();
        }));
        Dispatcher.Run();
        return code;
    }
}
