using System;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Input;
using System.Windows.Threading;
using System.Windows.Interop;
using System.Globalization;
using Screen = System.Windows.Forms.Screen;

namespace Together
{
    public partial class Shell : Window
    {
        readonly Hub hub;
        Map state;
        int newRoomSwitchVotes;
        string page = "", settings = "members", server, name, invite = "", target = "", draft = "", status = "", notice = "";
        bool joining, connecting, offline, pinned, locked, shortcuts, editingComment;
        string editRevision = "";
        double zoom, opacity;
        Border surface;
        ScrollViewer scroll;
        readonly DispatcherTimer timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(4) };
        bool Host { get { return state.Str("me") == state.Str("host"); } }
        bool Connected { get { return !offline && state.Bool("paired") && !state.Bool("paused") && state.Str("video") != ""; } }
        bool Ready { get { return Connected && !state.Bool("busy"); } }
        bool Direct { get { return state.Bool("direct") && state.List("members").Any(m => m.Str("id") == state.Str("me") && m.Bool("direct")); } }
        int Online { get { return state.List("members").Count(m => m.Bool("online")); } }

        public Shell(Hub hub)
        {
            this.hub = hub;
            theme = hub.Get("theme", "light");
            name = hub.Get("name");
            server = hub.Get("server");
            if (!server.StartsWith("wss://", StringComparison.OrdinalIgnoreCase)) server = "";
            signal = hub.Get("signal");
            installHelp = hub.Get("extensionLinked") != "1";
            if (!signal.StartsWith("wss://",StringComparison.OrdinalIgnoreCase)) signal = "";
            route = hub.Get("peerRoute","peerjs");
            if (route!="lan" && route!="custom") route="peerjs";
            mode = hub.Get("mode","peer");
            if (mode != "local" && mode != "peer" && mode != "public") mode = "local";
            zoom = Clamp(Read("zoom", 1), .75, 1.75);
            opacity = Clamp(Read("opacity", 1), .55, 1);
            pinned = hub.Get("pinned", "1") == "1";
            locked = hub.Get("locked") == "1";
            shortcuts = hub.Get("shortcuts", "1") == "1";
            Title = "一起刷";
            FontFamily = new FontFamily("Microsoft YaHei UI, Microsoft YaHei, Segoe UI");
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.CanMinimize;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            SizeToContent = SizeToContent.WidthAndHeight;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Display);
            UseLayoutRounding = true;
            hub.State += Receive;
            hub.PeerInfo += PeerEvent;
            hub.Notice += Toast;
            hub.Status += message => {
                status = message;
                if (state != null) offline = true;
                Paint(true);
            };
            hub.Ended += message => {
                RememberPosition();
                connecting = offline = editingComment = false;
                state = null;
                page = target = draft = notice = "";
                peerError = "";
                copyPendingUntil=DateTime.MinValue;
                status = message ?? "";
                Paint();
            };
            timer.Tick += delegate { timer.Stop(); notice = ""; Paint(true); };
            PreviewKeyDown += Keys;
            SetupUpdates();
            SizeChanged += delegate { if (IsLoaded) Fit(); };
            Closing += (sender, e) => {
                if (state != null && Host && !Confirm("关闭房间并让所有人退出？")) { e.Cancel = true; return; }
                RememberPosition();
                timer.Stop();
                if (state != null || connecting) hub.Leave();
            };
            Paint();
        }
        void Receive(Map next)
        {
            bool opened = state == null;
            bool linked = !opened && !state.Bool("paired") && next.Bool("paired");
            if (opened || state.Int("round") != next.Int("round")) { draft = ""; editingComment = false; }
            if (opened || state.Str("target") != next.Str("target")) target = next.Str("target");
            var comment = next.List("proposals").Find(p => p.Str("action") == "comment");
            if (editingComment && (comment == null || !comment.Bool("canEdit") ||
                next.Str("commentRevision") != editRevision || comment.Str("author") != next.Str("me")))
                { draft = ""; editingComment = false; }
            // A competing proposal temporarily hides an unsent draft. Never
            // overwrite that proposal or use the draft as the user's vote.
            if (comment != null && !editingComment && comment.Str("author") == next.Str("me")) draft = "";
            state = next;
            status = "";
            connecting = offline = false;
            if (opened) {
                page = Host && !state.Bool("paired") ? "settings" : "";
                settings = Host ? "pair" : "members";
                notice = "";
                if (Host && newRoomSwitchVotes > 0 && !state.ContainsKey("switchVotes"))
                    Toast("旧版房间服务仅支持在线过半，请升级房间服务。");
                newRoomSwitchVotes = 0;
                Left = Read("left", Left);
                Top = Read("top", Top);
            }
            if (Host && state.Bool("paired")) {
                copyPendingUntil=DateTime.MinValue;
                if(linked) { installHelp=false; hub.Save("extensionLinked","1"); }
            }
            if (linked && page == "settings" && settings == "pair") page = "";
            if (Host && !offline && page=="settings" && settings=="pair" && DateTime.UtcNow<copyPendingUntil
                && !state.Bool("paired") && state.Str("pairCode")!="") CopyPair();
            Paint(!opened);
        }
        static double Clamp(double d, double min, double max) { return Math.Min(max, Math.Max(min, d)); }
        double Read(string key, double def)
        {
            double d;
            return Double.TryParse(hub.Get(key), NumberStyles.Float, CultureInfo.InvariantCulture, out d) && !Double.IsNaN(d) && !Double.IsInfinity(d) ? d : def;
        }
        void Store(string key, double d) { hub.Save(key, d.ToString(CultureInfo.InvariantCulture)); }
        void RememberPosition()
        {
            Store("zoom", zoom);
            if (state == null) return;
            Store("left", Left);
            Store("top", Top);
            Store("opacity", opacity);
        }
        bool Confirm(string question)
        {
            return MessageBox.Show(this, question, "一起刷", MessageBoxButton.OKCancel, MessageBoxImage.Question,
                MessageBoxResult.Cancel) == MessageBoxResult.OK;
        }
        void Copy(string text, bool pairing = false)
        {
            try {
                Clipboard.SetText(text);
                if (pairing) hub.Log("配对信息已复制");
                Toast("已复制到剪贴板");
            } catch {
                hub.Log("剪贴板写入失败");
                Toast("剪贴板暂不可用，请重试");
            }
        }
        UIElement LogTools()
        {
            var view = Btn("打开目录", () => {
                try {
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(hub.LogDirectory) { UseShellExecute = true });
                } catch { Toast("日志目录暂不可用"); }
            }, "打开本机日志文件夹", tile, null, 28);
            var export = Btn("导出日志", () => {
                var dialog = new Microsoft.Win32.SaveFileDialog {
                    Title = "导出本机诊断日志", Filter = "文本文件|*.txt",
                    FileName = "一起刷日志-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".txt"
                };
                if (dialog.ShowDialog(this) != true) return;
                try { hub.ExportLog(dialog.FileName); Toast("诊断日志已导出"); }
                catch { Toast("日志导出失败，请检查保存位置和写入权限"); }
            }, "导出近期连接与视频识别记录，不含配对信息和聊天内容", tile, null, 28);
            return Split(Label("本机诊断日志",12,faint),Row(view,Space(6),export));
        }
        void Toast(string text)
        {
            notice = text;
            timer.Stop();
            timer.Start();
            Paint(true);
        }
        void SelectPage(string id) { page = page == id ? "" : id; Paint(); }
        void SwitchTheme(string value) { hub.Save("theme", theme = value); Paint(true); }
        void Keys(object sender, KeyEventArgs e)
        {
            if (e.Key == Key.Escape && page != "") { page = ""; Paint(); e.Handled = true; return; }
            if (e.OriginalSource is TextBox) {
                if (state == null && !connecting && e.Key == Key.Enter) { Connect(); e.Handled = true; }
                return;
            }
            if (!shortcuts || state == null || !Ready || (e.Key != Key.Up && e.Key != Key.Down)) return;
            bool direct = Keyboard.Modifiers == ModifierKeys.Control;
            if (direct ? !Direct : Keyboard.Modifiers != ModifierKeys.None) return;
            if (!e.IsRepeat) Navigate(e.Key == Key.Up ? "up" : "down", direct);
            e.Handled = true;
        }
        static bool DragThresholdReached(Vector delta)
        {
            return Math.Abs(delta.X) >= SystemParameters.MinimumHorizontalDragDistance ||
                   Math.Abs(delta.Y) >= SystemParameters.MinimumVerticalDragDistance;
        }
        void MoveFromHeader(MouseEventArgs e)
        {
            if (Mouse.LeftButton != MouseButtonState.Pressed || WindowState != WindowState.Normal) return;
            e.Handled = true;
            DragMove();
            Fit();
            RememberPosition();
        }
        Border Header(Border bar)
        {
            if (state != null && locked) return bar;
            Point? start = null;
            // Buttons handle the down event and capture the mouse. Let short
            // clicks through, but cancel the press before entering the native move loop.
            bar.PreviewMouseLeftButtonDown += (s, e) => start = e.GetPosition(this);
            bar.PreviewMouseLeftButtonUp += delegate { start = null; };
            bar.LostMouseCapture += delegate { start = null; };
            bar.PreviewMouseMove += (s, e) => {
                if (!start.HasValue || e.LeftButton != MouseButtonState.Pressed ||
                    !bar.IsMouseCaptureWithin || !(Mouse.Captured is ButtonBase) ||
                    !DragThresholdReached(e.GetPosition(this) - start.Value)) return;
                start = null;
                Mouse.Capture(null);
                MoveFromHeader(e);
            };
            // The unhandled down event covers the title, gaps and full-width padding.
            bar.MouseLeftButtonDown += (s, e) => {
                start = null;
                MoveFromHeader(e);
            };
            return bar;
        }
        Rect WorkArea()
        {
            var handle = new WindowInteropHelper(this).Handle;
            var source = PresentationSource.FromVisual(this);
            if (handle == IntPtr.Zero || source == null || source.CompositionTarget == null) return SystemParameters.WorkArea;
            var a = Screen.FromHandle(handle).WorkingArea;
            return Rect.Transform(new Rect(a.X, a.Y, a.Width, a.Height), source.CompositionTarget.TransformFromDevice);
        }
        void Fit()
        {
            if (!IsLoaded || WindowState == WindowState.Minimized) return;
            var a = resizing == null ? WorkArea() : resizing.Area;
            if (resizing != null) {
                Point p = resizing.Location(new Size(ActualWidth, ActualHeight));
                Left = p.X;
                Top = p.Y;
                return;
            }
            Left = Clamp(Left, a.Left, Math.Max(a.Left, a.Right - ActualWidth));
            Top = Clamp(Top, a.Top, Math.Max(a.Top, a.Bottom - ActualHeight));
        }
        void Scale()
        {
            var area = resizing == null ? WorkArea() : resizing.Area;
            var factor = Math.Min(zoom, (area.Width - 26) / surface.Width);
            factor = Math.Max(.5, Math.Min(factor, (area.Height - 26) / 245));
            surface.LayoutTransform = new ScaleTransform(factor, factor);
            // The fixed lobby title now sits outside the scrollable content.
            const double titleHeight = 23 + 33;
            if (scroll != null) scroll.MaxHeight = Math.Min(state == null ? 650 - titleHeight : 490,
                Math.Max(90, (area.Height - 30) / factor - (state == null ? 34 + titleHeight : 154)));
        }

        TextBox restore;
        Border Input(string id, string value, Action<string> edit, int max = 512)
        {
            var field = new TextBox { Tag = id, Text = value ?? "", FontSize = 13, MaxLength = max,
                BorderThickness = new Thickness(0), Padding = new Thickness(1), Foreground = ink,
                CaretBrush = ink, Background = Brushes.Transparent, VerticalContentAlignment = VerticalAlignment.Center };
            var wrap = Box(field, paper, 9, 9, true);
            field.TextChanged += delegate { edit(field.Text); };
            field.GotKeyboardFocus += delegate { wrap.BorderBrush = positive; };
            field.LostKeyboardFocus += delegate { wrap.BorderBrush = line; };
            if (Keyboard.FocusedElement is TextBox && (string)((TextBox)Keyboard.FocusedElement).Tag == id) restore = field;
            return wrap;
        }
        string lastView;
        string ViewKey()
        {
            if (state == null)
                return connecting ? "connecting" : "lobby/" + joining + "/" + mode +
                    (mode == "peer" ? "/" + route + "/" + editSignal : "");
            return "room/" + page + (page == "settings" ? "/" + settings +
                (settings == "pair" ? "/" + installHelp : "") : "");
        }
        void Transition()
        {
            string next = theme + "/" + ViewKey();
            bool animate = lastView != null && lastView != next;
            lastView = next;
            // Paint also runs for every vote, heartbeat and text update.
            // Keep the header stable and animate only newly selected content.
            if (!animate || !IsLoaded || !SystemParameters.ClientAreaAnimation) return;
            var content = (FrameworkElement)scroll ?? surface;
            var duration = TimeSpan.FromMilliseconds(135);
            var ease = new QuadraticEase { EasingMode = EasingMode.EaseOut };
            content.BeginAnimation(OpacityProperty, new DoubleAnimation(scroll == null ? .88 : .62, 1, duration)
                { EasingFunction = ease, FillBehavior = FillBehavior.Stop });
            if (scroll != null) {
                var slide = new TranslateTransform();
                scroll.RenderTransform = slide;
                slide.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(4, 0, duration)
                    { EasingFunction = ease, FillBehavior = FillBehavior.Stop });
            }
        }
        void Paint(bool preserve = false)
        {
            if (resizing != null) return;
            Palette();
            var old = Keyboard.FocusedElement as TextBox;
            int caret = old == null ? 0 : old.SelectionStart, len = old == null ? 0 : old.SelectionLength;
            var offset = preserve && scroll != null ? scroll.VerticalOffset : 0;
            restore = null;
            scroll = null;
            Topmost = state != null && pinned;
            Opacity = state == null ? 1 : opacity;
            var body = new StackPanel();
            var grid = new Grid();
            grid.Children.Add(body);
            surface = Box(grid, paper, 0, 17, true);
            surface.Width = state == null ? 402 : (Host ? 514 : 476) - (Direct ? 0 : 88);
            surface.Margin = new Thickness(12);
            surface.Effect = new DropShadowEffect { BlurRadius = 14, ShadowDepth = 3, Opacity = 0.18 };
            if (state == null) {
                body.Children.Add(Chrome());
                body.Children.Add(Sliding(Lobby()));
            } else {
                body.Children.Add(Header(Toolbar()));
                if (page != "") body.Children.Add(RatingBar());
                if (notice != "") body.Children.Add(Alert(notice));
                string banner = Banner();
                if (banner != "") body.Children.Add(Alert(banner));
                if (page == "") body.Children.Add(RatingBar());
                else {
                    UIElement p = page == "rate" ? Rating() : page == "emoji" ? Emoji() : page == "actions" ? Actions() : Settings();
                    var panel = Box(p, Brushes.Transparent);
                    panel.Padding = new Thickness(15,3,15,15);
                    body.Children.Add(Sliding(panel));
                }
            }
            Scale();
            var frame = new Grid();
            frame.Children.Add(surface);
            if (state == null || !locked) {
                frame.Children.Add(Grip(true,true));
                frame.Children.Add(Grip(false,true));
                frame.Children.Add(Grip(true,false));
                frame.Children.Add(Grip(false,false));
            }
            Content = frame;
            Transition();
            if (scroll != null) scroll.ScrollToVerticalOffset(offset);
            if (restore != null && preserve) {
                restore.Focus();
                restore.Select(Math.Min(caret,restore.Text.Length), len);
            }
            if (IsLoaded) Dispatcher.BeginInvoke(DispatcherPriority.Loaded, new Action(Fit));
        }
        UIElement Sliding(UIElement el)
        {
            scroll = new ScrollViewer { Content = el, VerticalScrollBarVisibility = ScrollBarVisibility.Auto, Focusable = false };
            return scroll;
        }
        UIElement Alert(string message)
        {
            var t = Hint(message);
            t.Foreground = ink;
            t.MaxHeight = 40;
            t.Margin = new Thickness(14,0,14,9);
            t.ToolTip = message;
            return t;
        }
        UIElement Chrome()
        {
            var mark = Box(Icon("mark", onAccent, 19), accent, 6, 10);
            var text = Row(mark, Space(10), Label("一起刷", 18, ink, true));
            var title = Split(text, Row(
                Tool(theme == "light" ? "moon" : "sun", () => SwitchTheme(theme == "light" ? "dark" : "light"), "切换明暗"),
                Tool("minus", () => WindowState = WindowState.Minimized, "最小化"),
                Tool("close", Close, "退出")));
            var bar = Box(title, Brushes.Transparent, 0, 0);
            bar.Padding = new Thickness(23,23,23,0);
            return Header(bar);
        }
        UIElement Lobby()
        {
            var body = Stack();
            if (connecting) {
                body.Children.Add(Hint(status == "" ? "正在连接房间…" : status));
                if (peerError != "") body.Children.Add(Hint(peerError));
                body.Children.Add(Space(14));
                body.Children.Add(MainButton("取消连接", hub.Leave));
            } else {
                body.Children.Add(Box(Even(
                    Tab("创建房间", !joining, () => SelectMode(mode, false)),
                    Tab("加入房间", joining, () => SelectMode(mode, true))), tile, 3));
                body.Children.Add(Space(15));
                body.Children.Add(Label("连接方式", 13, ink, true));
                body.Children.Add(Space(6));
                body.Children.Add(Box(Even(Tab("本机", mode == "local", () => SelectMode("local",joining)),
                    Tab("P2P 直连", mode == "peer", () => SelectMode("peer",joining)),
                    Tab("公网服务器", mode == "public", () => SelectMode("public",joining))),tile,3));
                if(mode=="peer") SignalOptions(body);
                else body.Children.Add(Hint(mode == "local" ? "只在同一台电脑上测试。异地一起刷请选择直连或公网。" :
                    "适合异地多人。请使用可信的房间服务器。"));
                body.Children.Add(Space(8));
                if(mode=="peer" && joining) {
                    body.Children.Add(Stack(Label("8 位直连码",14,ink,true),Space(6),Input("invite",invite,v=>invite=v,16),Space(14)));
                }
                body.Children.Add(Stack(Label(mode=="peer"?"昵称（选填，留空自动生成）":"你的昵称",13,ink,true), Space(6), Input("name", name, v => name = v, 20), Space(14)));
                if (!joining) {
                    body.Children.Add(SwitchVotePicker(newRoomSwitchVotes, v => {
                        newRoomSwitchVotes = v;
                        Paint(true);
                    }));
                    body.Children.Add(Space(12));
                    body.Children.Add(Stack(Label("转发给谁（选填）",13,ink,true), Space(6), Input("target",target,v => target = v,60),
                        Hint("填好友或群聊全名，也可以只在扩展里填。两处都留空时不转发。")));
                } else if(mode!="peer") {
                    body.Children.Add(Stack(Label(mode == "public" ? "完整邀请或 8 位房间码" : "本机房间码",13,ink,true),
                        Space(6), Input("invite", invite, v => invite = v)));
                }
                if (mode == "public") body.Children.Add(Stack(Space(10), Label(joining ? "服务器地址（粘贴完整邀请可留空）" : "服务器地址",13,ink,true),
                    Space(6), Input("url", server, v => server = v), Hint("例：wss://room.example.com")));
                if (status != "" || notice != "") {
                    var error = Hint(notice == "" ? status : notice);
                    error.Foreground = warn;
                    body.Children.Add(error);
                }
                body.Children.Add(Space(14));
                body.Children.Add(MainButton(mode == "peer" ? (joining ? "加入直连房间" : "创建直连房间") : joining ? "加入房间" : "创建房间", Connect));
            }
            body.Children.Add(Space(12));
            body.Children.Add(LogTools());
            body.Children.Add(Space(6));
            body.Children.Add(UpdateTools());
            var panel = Box(body, Brushes.Transparent);
            panel.Padding = new Thickness(23,17,23,23);
            return panel;
        }
        void Connect()
        {
            name = name.Trim();
            if (name.Length==0 && mode=="peer") name="刷友"+Guid.NewGuid().ToString("N").Substring(0,6);
            if (name.Length == 0) { Toast("请先填写昵称"); return; }
            var url = mode == "public" ? server.Trim() : Hub.Local;
            string room = "";
            if (joining && mode == "peer") {
                room = invite.Trim().Replace(" ","").Replace("-","");
                if (room.Length != 8 || room.Any(c => c < '0' || c > '9')) { Toast("请填写房主分享的 8 位直连码"); return; }
            } else if (joining) {
                var words = invite.Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
                if (words.Length == 2 && mode == "public") url = words[0];
                if (words.Length == 2 && mode == "local" && words[0] != Hub.Local) { Toast("请改选「公网服务器」再粘贴异地邀请"); return; }
                room = words.Length > 0 ? words[words.Length - 1] : "";
                if (words.Length > 2 || room.Length != 8 || !room.All(Char.IsDigit)) { Toast("请输入 8 位房间码或完整邀请信息"); return; }
            }
            if (mode == "public") {
                if (!url.StartsWith("wss://", StringComparison.OrdinalIgnoreCase)) { Toast("请填写 wss:// 开头的公网服务地址"); return; }
                server = url;
                hub.Save("server", server);
            } else if (mode == "peer") {
                signal = signal.Trim();
                Uri u;
                if (route=="custom" && (!Uri.TryCreate(signal,UriKind.Absolute,out u) || u.Scheme != "wss" ||
                    u.UserInfo != "" || u.Query != "" || u.Fragment != "" || u.Port <= 0)) {
                    Toast("请填写 wss:// 地址，或切换到「异地免配置」。");
                    return;
                }
                if(route=="custom") hub.Save("signal", signal);
                hub.Save("peerRoute",route);
            }
            hub.Save("mode", mode);
            hub.Save("name", name);
            connecting = true;
            status = notice = peerError = "";
            Paint();
            if (mode == "peer") {
                if (joining) hub.JoinPeer(room, name, PeerEndpoint);
                else hub.CreatePeer(name, target.Trim(), PeerEndpoint, newRoomSwitchVotes);
            }
            else if (joining) hub.Join(url, room, name);
            else hub.Create(url, name, target.Trim(), newRoomSwitchVotes);
        }
    }
}
