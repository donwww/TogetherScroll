using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
namespace Together
{
    public sealed partial class Hub
    {
        Process rtc;
        string rtcLocal="",rtcRoom="",rtcHost="";
        bool guestPeer,published;
        string signaling="";
        string adapter="",stun="",mapping="",network="",relayHint="";
        bool proxyHint,virtualHint;
        public string PeerNetwork {
            get {
                string text=network;
                if(signaling=="") return text;
                if(adapter!="") text+="\n"+adapter+(proxyHint?" · 检测到代理设置":"")+(virtualHint?" · 有虚拟网卡":"");
                if(stun!="") text+="\n"+stun+(mapping!=""?" · "+mapping:"");
                if(relayHint!="") text+="\n"+relayHint;
                return text.Trim();
            }
        }
        void NetworkStage(string stage) {
            switch(stage) {
                case "proxy_detected": proxyHint=true; break;
                case "virtual_detected": virtualHint=true; break;
                case "physical_preferred": adapter="优先物理网卡"; break;
                case "adapters_auto": adapter="自动选择网卡"; break;
                case "stun_domestic": stun="国内 STUN 可用"; break;
                case "stun_backup": stun="备用 STUN 可用"; break;
                case "stun_custom": stun="自定义 STUN 可用"; break;
                case "stun_unreachable": stun="STUN 未响应"; break;
                case "stun_disabled": stun="STUN 已关闭"; break;
                case "nat_mapping_unknown": mapping="映射情况未知"; break;
                case "nat_mapping_stable": mapping="多节点观测映射一致"; break;
                case "nat_mapping_varies": mapping="多节点观测映射不同"; break;
                case "relay_unavailable": relayHint="对端或服务未启用中继"; break;
                case "relay_start":
                    if(guestPeer && session==null) Status("直连未成功，正在切换到加密中继…");
                    return;
                default: return;
            }
            PeerInfo("network",PeerNetwork);
        }
        void NetworkStats(Map msg) {
            int relayed=msg.Int("relay"),direct=msg.Int("direct"),ms=msg.Int("ms"),total=msg.Int("total");
            network=guestPeer ? (relayed>0?"已连接 · 加密中继":"已连接 · P2P 直连") :
                "直连 "+direct+" 人 · 中继 "+relayed+" 人";
            if(ms>=0 && total>0) network+="\n平均往返 "+ms+" ms · 探测超时 "+msg.Int("miss")+"/"+total;
            PeerInfo("network",PeerNetwork);
        }
        void Publish(bool refresh) {
            if(!IsPeer || guestPeer || session==null || !session.Ready) return;
            published=true;
            if(refresh) PeerCode="";
            PeerInfo("wait","正在获取邀请码…");
            PeerSend(new Map("type","publish","room",session.Room,"signal",signaling,"refresh",refresh));
        }
        void StopPeer() {
            var old=rtc;
            IsPeer=false;
            rtc=null;
            rtcLocal=rtcRoom=rtcHost="";
            PeerCode=signaling="";
            published=false;
            if(old!=null) {
                try { old.StandardInput.Close(); if(!old.HasExited && !old.WaitForExit(180)) old.Kill(); } catch {}
                old.Dispose();
            }
        }
        void PeerFailed(string message) {
            if(session!=null) Finish(session,message);
            else { StopPeer(); Ended(message); }
        }
        void PeerSend(Map command) {
            if(!IsPeer || rtc==null) return;
            try {
                byte[] line=Encoding.UTF8.GetBytes(command.Json()+"\n");
                var stream=rtc.StandardInput.BaseStream;
                stream.Write(line,0,line.Length);
                stream.Flush();
            } catch(Exception) { PeerFailed("P2P 进程已退出，请重新创建房间。"); }
        }
        async Task ReadPeer(Process child,string name,string target,string invite,int switchVotes) {
            try {
                var output=child.StandardOutput;
                while(child==rtc) {
                    string line=await output.ReadLineAsync();
                    if(child!=rtc) return;
                    if(line==null) break;
                    if(!line.StartsWith("{",StringComparison.Ordinal)) continue;
                    var msg=Map.Parse(line);
                    string kind=msg.Str("type");
                    if(kind=="diagnostic") {
                        string stage=msg.Str("event");
                        if(System.Text.RegularExpressions.Regex.IsMatch(stage,@"\A[a-z_]{2,48}\z")) Log("P2P " + stage);
                        if(stage=="join_retry" && guestPeer && session==null) Status("网络波动，正在重新协商直连…");
                        NetworkStage(stage);
                        continue;
                    }
                    if(kind=="ready" || kind=="published" || kind=="unavailable" || kind=="answer" ||
                       kind=="linked" || kind=="lost" || kind=="error") Log("P2P " + kind);
                    switch(kind) {
                        case "network": NetworkStats(msg); break;
                        case "ready":
                            rtcLocal=Normalize(msg.Str("url"));
                            if(rtcLocal==null || !rtcLocal.StartsWith("ws://127.0.0.1:",StringComparison.Ordinal)) throw new IOException();
                            if(!guestPeer) Create(rtcLocal,name,target,switchVotes);
                            else {
                                Status(signaling==""?"正在局域网查找房间…":signaling=="peerjs"?"正在通过 PeerJS 查找房主…":"正在查找直连房间…");
                                PeerSend(new Map("type","join","code",invite,"signal",signaling));
                            }
                            break;
                        case "published":
                            PeerCode=msg.Str("code");
                            PeerInfo(kind,PeerCode);
                            break;
                        case "unavailable":
                            PeerCode="";
                            if(guestPeer) PeerFailed(msg.Str("message")); else PeerInfo(kind,msg.Str("message"));
                            break;
                        case "answer":
                            rtcRoom=msg.Str("room");
                            rtcHost=msg.Str("hostId");
                            Status("正在与房主建立直连…");
                            break;
                        case "linked":
                            PeerInfo(kind,msg.Str("route")=="relay"?"已连接加密中继":"已建立直连");
                            if(guestPeer && session==null) Join(rtcLocal,rtcRoom,name);
                            break;
                        case "lost":
                            if(guestPeer) PeerFailed("与房主的连接中断，可用原邀请码重新加入。");
                            else Notice("有成员离开，可用原邀请码重新加入。");
                            break;
                        case "error":
                            if(guestPeer) PeerFailed(msg.Str("message"));
                            else PeerInfo("error",msg.Str("message"));
                            break;
                    }
                }
            } catch(Exception ex) { if(child==rtc) Log("P2P 进程读取异常 " + ex.GetType().Name); }
            if(child==rtc) PeerFailed("直连服务已退出，请检查是否解压了完整软件包。");
        }
        void StartPeer(string name,string target,string invite,string signal,int switchVotes=0) {
            if(session!=null || rtc!=null) return;
            guestPeer=invite!=null;
            if(guestPeer && !System.Text.RegularExpressions.Regex.IsMatch(invite,"^[0-9]{8}$")) {
                Ended("请输入 8 位数字邀请码。");return;
            }
            signaling=signal=="peerjs" ? "peerjs" : string.IsNullOrWhiteSpace(signal) ? "" : Normalize(signal);
            bool loopbackTest=Environment.GetEnvironmentVariable("YQS_RTC_LOOPBACK")=="1";
            if(signaling==null || (signaling!="" && signaling!="peerjs" && !signaling.StartsWith("wss://",StringComparison.Ordinal) && !loopbackTest)) {
                Ended("异地直连请填写 wss:// 开头的连接服务地址。");return;
            }
            try {
                proxyHint=virtualHint=false;
                adapter=stun=mapping="";
                network=guestPeer?"正在连接…":"等待成员加入";
                relayHint=signaling=="peerjs"?"未配置中继 · 仅尝试直连":"";
                Log((guestPeer ? "P2P 参与者 " : "P2P 房主 ") + (signaling=="" ? "LAN" : signaling=="peerjs" ? "PeerJS" : "WSS"));
                string server=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"server");
                string node=Path.Combine(server,"node.exe");
                if(!File.Exists(Path.Combine(server,"peer.js"))) throw new FileNotFoundException("缺少 server/peer.js，请解压完整软件包。");
                var info=new ProcessStartInfo(File.Exists(node)? node : "node.exe","peer.js "+(guestPeer?"guest":"host")){
                    WorkingDirectory=server,UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,
                    RedirectStandardInput=true,StandardOutputEncoding=new UTF8Encoding(false)
                };
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                info.EnvironmentVariables["YQS_PREFER_DIRECT"]=Get("preferDirect","1");
                info.EnvironmentVariables["YQS_METRICS"]="1";
                PeerAdapters.Configure(info,loopbackTest);
                rtc=Process.Start(info);
                IsPeer=true;
                Status("正在启动 P2P 服务…");
                RunPeer(rtc,name,target,invite,switchVotes);
            } catch(Exception ex) { PeerFailed("无法启动直连 · "+ex.Message); }
        }
        async void RunPeer(Process child,string name,string target,string invite,int switchVotes) {
            await ReadPeer(child,name,target,invite,switchVotes);
        }
    }
}
