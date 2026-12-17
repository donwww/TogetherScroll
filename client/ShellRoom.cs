using System;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Input;

namespace Together
{
    public partial class Shell
    {
        static readonly string[] actionIds = { "like", "favorite", "share", "comment" };
        static readonly string[] actionNames = { "点赞", "收藏", "转发", "评论" };
        string Banner()
        {
            if (offline) return status;
            if (state.Bool("paused")) return "控制已暂停" + (Host ? "，点击播放按钮恢复" : "，等待房主恢复");
            if (!state.Bool("paired")) return Host ? "未连接扩展 · 请在设置的「配对」页绑定抖音" : "等待房主连接抖音页面";
            if (state.Str("video") == "") {
                string who = Host ? "请" : "请房主";
                switch (state.Str("videoReason")) {
                    case "hidden": return "抖音页已隐藏，" + who + "切回绑定的标签页并保持可见";
                    case "loading": return "播放器正在加载，" + who + "检查视频能否播放";
                    case "ambiguous": return "检测到多个视频，" + who + "回到单列推荐流或打开单个视频";
                    case "missing": return "没有找到可见的视频，" + who + "在绑定页播放一条短视频";
                    case "source": return "视频来源未就绪，" + who + "在抖音页面手动切换一条视频";
                    case "scan_error": return "视频识别异常，" + who + "刷新抖音页并重新绑定";
                    case "stale": return "扩展未收到页面响应，" + who + "切回原页面，必要时刷新并重新绑定";
                    default: return "扩展已连接，" + who + "在绑定页播放单个视频并保持页面可见";
                }
            }
            if (state.Bool("busy")) return "正在执行，请稍候…";
            if (page != "actions" && state.List("proposals").Any(p => p.Str("status") == "pending"))
                return Host ? "有投票待确认，打开「互动」处理" : "等待房主确认互动";
            return "";
        }
        string Percent()
        {
            int n = state.Int("good") + state.Int("bad");
            return n == 0 ? "评分" : Math.Round(state.Int("good") * 100.0 / n) + "%";
        }
        void Navigate(string dir, bool direct)
        {
            if (!Ready || (direct && !Direct)) return;
            if (direct) hub.Send("direct", "round", state.Int("round"), "direction", dir);
            else hub.Send("vote", "round", state.Int("round"), "direction", dir, "switchVotes", state.Int("switchVotes"));
        }
        void Set(string key, object value) { hub.Send("set","key",key,"value",value); }
        Button Direction(string dir, bool direct)
        {
            bool mine = !direct && state.Str("myVote") == dir;
            var color = mine ? positive : ink;
            var content = Row();
            if (direct) content.Children.Add(Icon("bolt", Gold ? accent : faint, 14));
            content.Children.Add(Icon(dir, color, 17));
            if (!direct) {
                content.Children.Add(Space(4));
                int need = state.Int("switchVotes") > 0 ? state.Int("switchVotes") : state.Int("need");
                content.Children.Add(Label(state.Int(dir) + "/" + need, 12, color, true));
            }
            string tip = (direct ? "直接切换" : mine ? "撤销投票" : "投票") + " · " + (dir == "up" ? "上一条" : "下一条");
            var b = Btn(content, () => Navigate(dir, direct), tip, direct ? null : mine ? selected : tile);
            b.Padding = new Thickness(2,0,2,0);
            b.Width = direct ? 39 : 69;
            b.IsEnabled = Ready;
            return b;
        }
        Border Toolbar()
        {
            var position = Tool(locked ? "lock" : "unlock", () => Local("locked", locked = !locked),
                locked ? "解锁窗口位置" : "锁定窗口位置 · 拖动顶部可移动窗口", locked ? positive : faint, locked);
            position.Width = 26;
            var controls = Row(position, Space(4), Direction("up",false),Space(4),Direction("down",false));
            if (Direct) {
                controls.Children.Add(Space(6));
                controls.Children.Add(Direction("up",true));
                controls.Children.Add(Direction("down",true));
            }
            controls.Children.Add(new Border { Height = 21, Width = 1, Background = line, Margin = new Thickness(7,0,7,0) });
            var rating = Btn(Row(Icon("star", Gold ? accent : ink), Space(4), Label(Percent(),12)), () => SelectPage("rate"), "评分", page == "rate" ? tile : null);
            rating.Padding = new Thickness(2);
            rating.Width = 72;
            controls.Children.Add(rating);
            controls.Children.Add(Tool("face", () => SelectPage("emoji"), "表情雨", null, page == "emoji"));
            bool votes = state.List("proposals").Any(p => p.Str("status") == "voting" || p.Str("status") == "pending");
            controls.Children.Add(Tool("chat", () => SelectPage("actions"), "互动投票", votes ? positive : null, page == "actions" || votes));
            controls.Children.Add(Tool("set", () => SelectPage("settings"), "设置与成员权限", null, page == "settings"));
            if (Host) {
                bool paused = state.Bool("paused");
                controls.Children.Add(Space(4));
                controls.Children.Add(Tool(paused ? "resume" : "pause", () => Set("paused", !paused), paused ? "恢复控制" : "暂停控制", paused ? positive : warn, true));
            }
            controls.HorizontalAlignment = HorizontalAlignment.Center;
            if (!Gold) return Box(controls, Brushes.Transparent, 9);
            var cells = new UniformGrid { Rows = 1, Margin = new Thickness(24,5,5,0) };
            for(int i=0; i<Online; i++)
                cells.Children.Add(new Border { Background = i < state.Int("up") ? positive : i >= Online - state.Int("down") ? accent : tile,
                    Height = 4, Margin = new Thickness(1,0,1,0) });
            cells.ToolTip = "上滑票为青色，下滑票为金色";
            return Box(Stack(controls,cells), Brushes.Transparent, 9);
        }
        Border RatingBar()
        {
            int good = state.Int("good"), bad = state.Int("bad"), total = good + bad;
            bool light = theme == "light";
            Brush fill;
            if (total == 0) {
                fill = ColorOf(light ? "#D4D4D8" : "#626269");
            } else {
                var green = light ? Color.FromRgb(22,163,96) : Color.FromRgb(74,211,137);
                var red = light ? Color.FromRgb(226,76,77) : Color.FromRgb(255,112,112);
                // Coincident stops keep a single crisp join at the exact vote ratio.
                double split = (double)good / total;
                var colors = new LinearGradientBrush { StartPoint = new Point(0,0), EndPoint = new Point(1,0) };
                colors.GradientStops.Add(new GradientStop(green, split));
                colors.GradientStops.Add(new GradientStop(red, split));
                colors.Freeze();
                fill = colors;
            }
            var bar = Box(null, fill, 0, 1.5);
            bar.Height = 3;
            bar.Margin = new Thickness(15,-2,15,page == "" ? 6 : 9);
            bar.ToolTip = total == 0 ? "暂无评分" : "好看 " + good + " · 不好看 " + bad + " · 好评率 " + Percent();
            return bar;
        }
        UIElement Rating()
        {
            int all = state.Int("good") + state.Int("bad");
            var votes = Even();
            foreach (var id in new[] {"good","bad"}) {
                bool mine = state.Str("myRating") == id;
                var b = Btn((mine ? "✓  " : "") + (id == "good" ? "好看  " : "不好看  ") + state.Int(id),
                    () => hub.Send("rate","round", state.Int("round"), "rating",id), "", mine ? selected : tile, mine ? positive : ink, 38);
                b.Margin = new Thickness(2,0,2,0);
                b.IsEnabled = Connected;
                votes.Children.Add(b);
            }
            return Stack(Split(Label(all == 0 ? "暂无评分" : "好评率   " + Percent(), 15, ink, true), Label(all + " 人评分 · 随时可改", 12, faint)), Space(9), votes);
        }
        UIElement Emoji()
        {
            var p = new UniformGrid { Columns = 9 };
            foreach (var face in "😂 😍 🤣 🤡 😭 🤔 😎 🥺 🐷 🔥 👏 💯 👍 👎 ❤️ 🙏 💀 😱 😅 😳 😴 🎉 👀 🤯 🥳".Split(' ')) {
                var t = Label(face, 23);
                t.FontFamily = new FontFamily("Segoe UI Emoji");
                var b = Btn(t, () => hub.Send("emoji","round",state.Int("round"),"emoji",face), face, null, ink, 39);
                b.Padding = new Thickness(0);
                b.IsEnabled = Connected;
                p.Children.Add(b);
            }
            return Stack(p, Hint("点击即可在房主的抖音页面发送表情雨。"));
        }
        UIElement Actions()
        {
            int round = state.Int("round");
            string revision = state.Str("commentRevision");
            var panel = Stack(Split(Label("互动投票",15,ink,true), Label(state.Int("need")+" 票通过", 12, faint)),
                Hint("通过后使用房主的抖音账号操作。再次点击可以撤票。"));
            for (int i = 0; i < actionIds.Length; i++) {
                string id = actionIds[i], mode = state.Obj("modes").Str(id);
                var prop = state.List("proposals").Find(p => p.Str("action") == id);
                string phase = prop == null ? "" : prop.Str("status");
                string text = prop == null ? (id == "share" ? state.Str("target") : "") : prop.Str("text");
                bool mine = prop != null && prop.Bool("mine");
                bool missing = id == "share" && text == "";
                bool legacy = id == "comment" && revision == "";
                bool editing = id == "comment" && editingComment;
                string score = (prop == null ? 0 : prop.Int("count")) + "/" + state.Int("need");
                string caption = legacy ? "需更新" : editing ? "修改中" : mode == "off" ? "已停用" : missing ? "未设对象" : phase == "done" ? "已完成" : phase == "busy" ? "执行中" :
                    phase == "pending" ? "待房主确认" : (mine ? "撤票  " : "投票  ") + score;
                bool comment = id == "comment" && prop == null;
                var vote = Btn(caption, () => {
                    var body = comment ? draft.Trim() : text;
                    if (comment && body == "") { Toast("请先输入评论内容"); return; }
                    if (id == "comment")
                        hub.Send("action","round",round,"action",id,"text",body,
                            "intent",comment ? "create" : mine ? "withdraw" : "vote","commentRevision",revision);
                    else hub.Send("action","round",round,"action",id,"text",body);
                }, "", mine ? selected : tile, mine ? positive : ink);
                vote.IsEnabled = Ready && !legacy && !editing && !missing && mode != "off" && (phase == "" || phase == "voting");
                panel.Children.Add(Space(8));
                var heading = Row(Label(actionNames[i],14,ink,true), Space(), Label(mode == "auto" ? "自动" : mode == "confirm" ? "需确认" : "", 12, faint));
                panel.Children.Add(Split(heading, vote));
                if (legacy) {
                    panel.Children.Add(Hint("评论投票需要房主更新桌面端或自建房间服务。"));
                    continue;
                }
                if (id == "comment" && prop != null) {
                    var author = state.List("members").Find(m => m.Str("id") == prop.Str("author"));
                    string who = prop.Str("author") == state.Str("me") ? "我" : author == null ? "已离开成员" : author.Str("name");
                    panel.Children.Add(Hint("发起人 · " + who + (phase == "voting" || phase == "pending" ? "　仅发起人可在执行前修改" : "")));
                    if (!editing && draft != "" && phase != "done") panel.Children.Add(Hint("你的未提交草稿已保留，当前投票仅针对下方内容。"));
                }
                if (text != "") {
                    var full = Label((id == "share" ? "发给  " : "评论  ") + text);
                    full.TextWrapping = TextWrapping.Wrap;
                    panel.Children.Add(Box(full, tile, 8));
                }
                if (id == "comment" && prop != null && prop.Bool("canEdit") && prop.Str("author") == state.Str("me")) {
                    if (editingComment) {
                        panel.Children.Add(Hint("修改后将重新计票，你将投出第一票。"));
                        panel.Children.Add(Input("revision",draft,v => draft = v,200));
                        panel.Children.Add(Space(5));
                        var edit = Btn("重新发起投票", () => {
                                if (draft.Trim() == "" || draft.Trim() == text) { Toast("请填写不同的评论"); return; }
                                hub.Send("action","round",round,"action","comment","text",draft.Trim(),"intent","edit","commentRevision",revision);
                            }, "", accent,onAccent);
                        edit.IsEnabled = Ready;
                        panel.Children.Add(Even(Btn("取消修改", () => { editingComment = false; draft = ""; Paint(true); }, "", tile), edit));
                    } else {
                        panel.Children.Add(Btn("修改评论",() => { editingComment = true; editRevision = revision; draft = text; Paint(true); }));
                    }
                }
                if (comment && mode != "off") {
                    panel.Children.Add(Hint("输入评论（最多 200 字），点击上方投票发起。"));
                    panel.Children.Add(Input("draft", draft, v => draft = v, 200));
                }
                if (phase == "pending" && Host && !editing) {
                    Action<bool> decide = yes => hub.Send("decide","round",round,"action",id,"text",text,"accept",yes,"commentRevision",revision);
                    panel.Children.Add(Space(5));
                    panel.Children.Add(Even(Btn("拒绝", () => decide(false),"",tile,warn),Btn("确认执行", () => decide(true),"",accent,onAccent)));
                }
            }
            return panel;
        }
        void Leave()
        {
            if (!Host || Confirm("关闭房间并让所有人退出？")) hub.Leave();
        }
        UIElement Settings()
        {
            var room = state.Str("room");
            var top = Row();
            if (hub.IsPeer) {
                top.Children.Add(PeerIdentity());
                top.Children.Add(Space(10));
            } else {
                top.Children.Add(Label(room,17,ink,true));
                top.Children.Add(Tool("copy", () => Copy(hub.Url == Hub.Local ? room : hub.Url + " " + room), "复制房间邀请"));
            }
            top.Children.Add(Label(Online + " 人在线",12,positive));
            var tab = Even();
            foreach (var key in Host ? new[] {"members","actions","pair","style"} : new[] {"members","style"}) {
                string title = key == "members" ? "成员权限" : key == "actions" ? "互动设置" : key == "pair" ? "配对" : "外观";
                tab.Children.Add(Tab(title, settings == key, () => { settings = key; Paint(); }));
            }
            var panel = Stack(Split(top, Row(Tool("minus", () => WindowState = WindowState.Minimized, "最小化"),
                Btn(Host ? "关闭房间" : "退出房间", Leave, "", null, warn))), Space(7), Box(tab,tile,3), Space(11));
            if (hub.IsPeer && peerError != "") panel.Children.Add(Hint(peerError));
            if (hub.IsPeer) {
                networkDetails=Label(hub.PeerNetwork,12,faint);
                networkDetails.TextWrapping=TextWrapping.Wrap;
                panel.Children.Add(networkDetails);
                panel.Children.Add(Space(7));
            }
            if (settings == "pair") Pair(panel);
            else if (settings == "style") StylePage(panel);
            else if (settings == "actions") Modes(panel);
            else Members(panel);
            panel.Children.Add(Divider());
            panel.Children.Add(LogTools());
            panel.Children.Add(Hint(hub.IsPeer ? PeerDescription() :
                hub.Url.StartsWith("ws://", StringComparison.Ordinal) ? "本机测试 · 异地使用请在开房时选择直连或公网服务器。" : hub.Url));
            return panel;
        }
        UIElement SwitchVotePicker(int value, Action<int> change)
        {
            bool auto = value == 0;
            var modes = Box(Row(
                Tab("在线过半", auto, () => { if (!auto) change(0); }),
                Tab("固定票数", !auto, () => { if (auto) change(2); })), tile, 3);
            var controls = Row(modes);
            if (!auto) {
                var minus = Btn("−", () => change(value - 1), "减少切换票数", tile, ink, 30);
                var plus = Btn("＋", () => change(value + 1), "增加切换票数", tile, ink, 30);
                minus.IsEnabled = value > 1;
                plus.IsEnabled = value < 20;
                var count = Label(value + " 票", 13, ink, true);
                count.Width = 49;
                count.TextAlignment = TextAlignment.Center;
                controls.Children.Add(Row(Space(6), minus, count, plus));
            }
            return Split(Label("切换票数",13,ink,true), controls);
        }
        void Members(StackPanel panel)
        {
            int value = state.Int("switchVotes");
            if (Host && state.ContainsKey("switchVotes")) {
                panel.Children.Add(SwitchVotePicker(value, v => Set("switchVotes", v)));
                panel.Children.Add(Hint("上一条和下一条共用此门槛。修改后清空切换票，互动仍需过半。"));
            } else {
                panel.Children.Add(Label("切换票数   " + (value > 0 ? "固定 " + value + " 票" : "在线过半"),13,ink,true));
                if (Host) panel.Children.Add(Hint("升级房间服务后可设置固定票数。"));
            }
            if (value > Online)
                panel.Children.Add(Hint("当前在线 " + Online + " 人，未满 " + value + " 人，暂时无法投票切换。"));
            panel.Children.Add(Divider());
            if (Host) {
                panel.Children.Add(Toggle("允许直接切换 · 总开关", state.Bool("direct"), b => Set("direct", b)));
                panel.Children.Add(Toggle("新成员默认允许直切", state.Bool("defaultDirect"), b => Set("defaultDirect", b)));
                panel.Children.Add(Toggle("锁定房间，禁止新人加入", state.Bool("locked"), b => Set("locked", b)));
                panel.Children.Add(Divider());
            }
            panel.Children.Add(Hint(state.Bool("direct") ? "允许直切的成员可跳过投票。所有人都能投票。" : "全房直切已暂停，个人开关设置保留。"));
            foreach (var m in state.List("members")) {
                string id = m.Str("id");
                bool owner = id == state.Str("host");
                var user = Label((owner ? "房主 · " : "") + m.Str("name") + (id == state.Str("me") ? "（我）" : "") + (!m.Bool("online") ? " · 离线" : ""),
                    13, m.Bool("online") ? ink : faint);
                user.ToolTip = m.Str("name");
                var controls = Row();
                if (Host) {
                    controls.Children.Add(Row(Label("直切",12,faint), Space(6), Toggle("",m.Bool("direct"), b => hub.Send("member","id",id,"direct",b))));
                    controls.Children.Add(owner ? (UIElement)Space(34) : Tool("close", () => {
                        if (Confirm("确认移除「" + m.Str("name") + "」？")) hub.Send("kick","id",id);
                    }, "移除成员", faint));
                } else controls.Children.Add(Label(m.Bool("direct") && state.Bool("direct") ? "可直切" : "仅投票",12,faint));
                var row = Split(user, controls);
                row.MinHeight = 32;
                panel.Children.Add(row);
            }
        }
        void Modes(StackPanel panel)
        {
            for (int i=0; i<actionIds.Length; i++) {
                var k = actionIds[i];
                var p = Even();
                foreach (var mode in new[] {"auto","confirm","off"})
                    p.Children.Add(Tab(mode == "auto" ? "自动" : mode == "confirm" ? "确认" : "停用",
                        state.Obj("modes").Str(k) == mode, () => Set(k, mode)));
                p.Width = 220;
                panel.Children.Add(Split(Label(actionNames[i],13,ink,true), Box(p,tile,2)));
                panel.Children.Add(Space(5));
            }
            panel.Children.Add(Hint("自动模式下，过半后立即使用你的账号执行。确认模式下，先在互动面板核对并批准。"));
            panel.Children.Add(Label("转发对象",13,ink,true));
            panel.Children.Add(Space(5));
            panel.Children.Add(Split(Input("target",target,v => target = v,60),Row(Space(7), Btn("保存", () =>
                hub.Send("set","key","target","value",target.Trim(),"expectedTarget",state.Str("target")),"",tile))));
            panel.Children.Add(Hint(state.Bool("syncTarget") ?
                "填完整名称，在这里或扩展里保存一次即可。清空后停止转发。" :
                "旧版房间服务或扩展不支持自动同步。保存后请重新复制配对信息并绑定。"));
        }
        void Local(string key,bool b) { hub.Save(key,b?"1":"0"); Paint(true); }
        UIElement Adjust(string name, double current, double min, double max, double step, Action<double> change)
        {
            Action<double> adjust = delta => { change(Clamp(current + delta,min,max)); Paint(true); };
            return Split(Label(name+"   "+Math.Round(current*100)+"%"),Row(Btn("−", () => adjust(-step),"减小",tile), Space(4), Btn("＋", () => adjust(step),"增大",tile)));
        }
        void StylePage(StackPanel panel)
        {
            panel.Children.Add(Box(Even(Tab("浅色",theme=="light",()=>SwitchTheme("light")),
                Tab("深色",theme=="dark",()=>SwitchTheme("dark")),Tab("峡谷投票", Gold,()=>SwitchTheme("gold"))),tile,3));
            panel.Children.Add(Space());
            panel.Children.Add(Toggle("始终置顶", pinned, v => Local("pinned", pinned = v)));
            panel.Children.Add(Toggle("锁定窗口位置", locked, v => Local("locked", locked = v)));
            panel.Children.Add(Toggle("窗口内快捷键", shortcuts, v => Local("shortcuts", shortcuts = v)));
            panel.Children.Add(Toggle("自动检查并下载新版", AutoUpdate, v => Local("autoUpdate",v)));
            panel.Children.Add(UpdateTools());
            panel.Children.Add(Hint("聚焦悬浮窗时按 ↑ / ↓ 投票，按住 Ctrl 再按方向键直切。Esc 折叠面板。"));
            panel.Children.Add(Adjust("缩放",zoom,.75,1.75,.1,v => { zoom = v; Store("zoom",zoom); }));
            panel.Children.Add(Space(4));
            panel.Children.Add(Adjust("不透明度",opacity,.55,1,.05,v => opacity = v));
            panel.Children.Add(Space(9));
            panel.Children.Add(Btn("恢复默认大小和位置",() => {
                zoom = opacity = 1;
                Rect area = WorkArea();
                Left = area.Left + (area.Width - surface.Width)/2;
                Top = area.Top + 32;
                Paint(true);
            },"",tile));
        }
    }
}

