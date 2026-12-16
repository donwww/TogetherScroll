using System;
using System.IO;
using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;

namespace Together
{
    public partial class Shell
    {
        string mode, signal, route, peerError = "";
        string PeerEndpoint { get { return route=="lan" ? "" : route=="peerjs" ? "peerjs" : signal; } }
        string RouteTitle { get { return route=="lan" ? "同一局域网" : route=="peerjs" ? "异地免配置" : "直连+中继"; } }
        TextBlock networkDetails;
        bool editSignal, installHelp;
        DateTime copyPendingUntil=DateTime.MinValue;

        void SelectMode(string next, bool join)
        {
            if (next != mode) {
                invite = "";
                editSignal = false;
            }
            mode = next;
            joining = join;
            status = notice = peerError = "";
            Paint();
        }
        void PeerEvent(string kind, string value)
        {
            if(kind=="network") {
                if(networkDetails!=null) networkDetails.Text=value;
                return;
            }
            if (mode != "peer" || (state == null && !connecting)) return;
            if (kind == "error" || kind == "unavailable") {
                peerError = value;
                if (state != null) { Toast(value); return; }
            } else if (kind == "published" || (kind=="linked" && !string.IsNullOrEmpty(hub.PeerCode))) {
                peerError = "";
            } else if (kind == "wait") {
                if (state == null) status = value;
                else peerError = value;
            }
            Paint(true);
        }
        void SignalOptions(StackPanel panel)
        {
            var edit = Btn(editSignal ? "收起" : "切换", () => {
                editSignal = !editSignal;
                Paint(true);
            },"",tile,ink,29);
            panel.Children.Add(Space(8));
            panel.Children.Add(Split(Label(RouteTitle,13,ink,true), edit));
            if (editSignal) {
                panel.Children.Add(Space(6));
                panel.Children.Add(Box(Even(
                    Tab("异地免配置",route=="peerjs",()=>ChooseRoute("peerjs")),
                    Tab("同一局域网",route=="lan",()=>ChooseRoute("lan")),
                    Tab("直连+中继",route=="custom",()=>ChooseRoute("custom"))),tile,3));
                if(route!="lan") panel.Children.Add(Toggle("国内直连优先",hub.Get("preferDirect","1")=="1",v=>Local("preferDirect",v)));
            }
            if(route=="custom") {
                panel.Children.Add(Hint("双方填同一可信的 wss:// 地址，保存后只需 8 位码。直连失败时自动中继，需 1.6 以上客户端和服务。"));
                panel.Children.Add(Input("signal",signal,v=>signal=v));
            } else {
                panel.Children.Add(Hint(route=="lan" ? "双方选择同一局域网，使用 8 位直连码加入。" :
                    "PeerJS 协助直连，无中继。双方可见彼此的网络地址，请只和信任的朋友使用。"));
            }
        }
        void ChooseRoute(string selectedRoute)
        {
            route=selectedRoute;
            status=notice=peerError="";
            Paint(true);
        }
        UIElement PeerIdentity()
        {
            if (!Host) return Label("P2P · " + RouteTitle, 14,ink,true);
            string code = hub.PeerCode ?? "";
            var regenerate = Btn("换码", () => {
                if (code == "" || Confirm("生成新的直连码？原直连码将失效。")) hub.Offer();
            },"更换直连码",tile,ink,28);
            if (code == "") return Row(Label("等待直连码",13,faint),Space(6),regenerate);
            var copy = Btn(Row(Label("直连码",12,onAccent), Space(5), Label(code,15,onAccent,true), Space(5), Icon("copy",onAccent,15)),() => Copy(code),"复制 8 位直连码",accent,onAccent);
            return Row(copy,Space(6),regenerate);
        }
        string PeerDescription()
        {
            string where = route=="custom" ? "直连+中继 · " + signal : RouteTitle;
            return Host ? where + "。点击顶部的直连码复制，所有朋友共用同一码。" : where;
        }
        void ExtensionFolder(bool copy)
        {
            string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"extension");
            if (!File.Exists(Path.Combine(path,"manifest.json"))) {
                Toast("未找到 extension 文件夹，请先解压完整软件包。");
                return;
            }
            if (copy) { Copy(path); return; }
            try {
                Process.Start(new ProcessStartInfo(path) { UseShellExecute = true });
            } catch { Toast("无法打开目录，请使用「复制路径」"); }
        }
        void CopyPair()
        {
            if (state==null || !Host || state.Bool("paired") || offline) return;
            var code=state.Str("pairCode");
            if(code=="") {
                if (DateTime.UtcNow<copyPendingUntil) return;
                copyPendingUntil=DateTime.UtcNow.AddSeconds(4);
                hub.Send("pairCode");
                return;
            }
            copyPendingUntil=DateTime.MinValue;
            installHelp=false;
            string recipient=state.Str("target");
            Copy(hub.Url+" "+code+(recipient==""?"":" "+recipient),true);
        }
        void Pair(StackPanel panel)
        {
            bool bound = state.Bool("paired");
            if (!bound) {
                panel.Children.Add(Split(Label("绑定抖音网页",15,ink,true),
                    Btn(installHelp?"已安装，收起":"如何安装扩展？",()=>{installHelp=!installHelp;Paint(true);},"",tile,ink,28)));
                if(installHelp) {
                    panel.Children.Add(Hint("① 复制下方地址到浏览器打开，开启「开发者模式」。"));
                    panel.Children.Add(Even(
                        Btn("复制 Edge 地址", () => Copy("edge://extensions/"),"edge://extensions/",tile),
                        Btn("复制 Chrome 地址", () => Copy("chrome://extensions/"),"chrome://extensions/",tile)));
                    panel.Children.Add(Hint("② 点「加载已解压的扩展程序」，粘贴扩展路径并选择文件夹。"));
                    panel.Children.Add(Even(
                        Btn("复制扩展路径", () => ExtensionFolder(true),"粘贴到选择文件夹对话框",tile),
                        Btn("打开文件夹", () => ExtensionFolder(false),"",tile)));
                    panel.Children.Add(Divider());
                }
                panel.Children.Add(Hint("使用 1.5 版扩展。升级后请重新加载扩展、刷新抖音页，再粘贴并确认绑定。"));
                panel.Children.Add(MainButton("复制配对信息",CopyPair));
                panel.Children.Add(Split(Hint("配对信息只给自己的扩展使用，勿发给朋友。"),
                    Btn("换配对码",()=>hub.Send("pairCode"),"作废旧配对信息",null,faint,26)));
            } else {
                panel.Children.Add(Label("抖音扩展已连接",15,positive,true));
                panel.Children.Add(Space(7));
                panel.Children.Add(Btn("断开扩展并重新配对", () => {
                    if (Confirm("断开当前扩展并生成新的配对码？")) hub.Send("pairCode");
                },"",tile));
            }
            panel.Children.Add(Hint("默认全员可直切，互动过半自动执行。请核对权限，可随时点击右上角暂停。"));
        }
    }
}
