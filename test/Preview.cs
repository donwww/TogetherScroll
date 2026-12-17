using System;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Together
{
    public partial class Shell
    {
        [STAThread]
        static void Main()
        {
            using (var hub = new Hub(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "preview-data"))) {
                new Shell(hub).Capture();
            }
        }

        // Test fixtures only. Render the actual WPF content without connecting or showing a window.
        void Capture()
        {
            VerifyCorners();
            if (DragThresholdReached(new Vector(0,0)) ||
                !DragThresholdReached(new Vector(SystemParameters.MinimumHorizontalDragDistance,0)) ||
                !DragThresholdReached(new Vector(0,-SystemParameters.MinimumVerticalDragDistance)))
                throw new Exception("Unexpected drag threshold");
            VerifyGrips();
            Shot("lobby");
            SelectMode("public",true);
            Shot("server-join");
            SelectMode("peer",false);
            Shot("peer-create");
            newRoomSwitchVotes = 20;
            Shot("peer-fixed");
            SelectMode("peer",true);
            Shot("peer-join");
            editSignal = true;
            Shot("peer-remote");
            ChooseRoute("lan");
            if (PeerEndpoint!="") throw new Exception("LAN needs no public service");
            ChooseRoute("custom");
            Shot("peer-custom");
            ChooseRoute("peerjs");
            if (PeerEndpoint!="peerjs") throw new Exception("Cloud endpoint missing");
            editSignal = false;
            SelectMode("local",false);
            var m = Map.Parse(@"{'me':'a','host':'a','room':'12345678','members':[
                {'id':'a','name':'小明','direct':true,'online':true},
                {'id':'b','name':'小红','direct':false,'online':true},
                {'id':'c','name':'小李','direct':true,'online':true},
                {'id':'d','name':'小陈','direct':false,'online':true}],
                'good':3,'bad':1,'need':3,'switchVotes':0,'up':1,'down':2,'myVote':'down','myRating':'good',
                'direct':true,'defaultDirect':true,'paired':false,'pairCode':'1234567890','commentRevision':'empty',
                'modes':{'like':'auto','favorite':'auto','share':'auto','comment':'auto'},
                'proposals':[{'action':'like','status':'voting','count':2,'mine':true}]}".Replace('\'','"'));
            Receive(m);
            if (newRoomSwitchVotes != 0) throw new Exception("New room must default to majority");
            Shot("pair");
            var peer = typeof(Hub).GetProperty("IsPeer");
            peer.SetValue(hub,true,null);
            mode = "peer";
            typeof(Hub).GetProperty("PeerCode").SetValue(hub,"80452109",null);
            PeerEvent("published","80452109");
            Shot("peer-invite");
            peer.SetValue(hub,false,null);
            mode = "local";
            settings = "pair";
            m["paired"] = true;
            m["video"] = "abc";
            Receive(m);
            page = "";
            locked = false;
            VerifyLockButton(true);
            VerifyGrips();
            Shot("locked");
            VerifyLockButton(false);
            VerifyGrips();
            Shot("toolbar");
            string toolbarView = ViewKey();
            var scores = Map.Parse(m.Json());
            scores["good"] = scores["bad"] = 0;
            scores["myRating"] = "";
            Receive(scores);
            Shot("rating-empty");
            scores["good"] = 1;
            Receive(scores);
            if (ViewKey() != toolbarView) throw new Exception("Vote should not trigger a view transition");
            Shot("rating-good");
            scores["good"] = 0;
            scores["bad"] = 1;
            Receive(scores);
            Shot("rating-bad");
            Receive(m);
            page = "actions";
            Shot("actions");
            VerifyCommentDraft(m);
            page = "emoji";
            Shot("emoji");
            page = "rate";
            if (ViewKey() == toolbarView) throw new Exception("Opening rating should trigger a view transition");
            Shot("rating");
            theme = "gold";
            Shot("gold");
            theme = "dark";
            page = "";
            Shot("rating-dark");
            page = "settings";
            settings = "members";
            Shot("members");
            m["switchVotes"] = 2;
            m["down"] = 0;
            m["up"] = 0;
            m["myVote"] = "";
            Receive(m);
            Shot("members-fixed");
            settings = "style";
            Shot("style");
            m["me"] = "b";
            settings = "members";
            Receive(m);
            if (Host || Direct) throw new Exception("Unexpected guest permission");
            Shot("guest");
        }
        void VerifyCommentDraft(Map fixture)
        {
            draft = "我的草稿";
            var next = Map.Parse(fixture.Json());
            var comment = new Map("action","comment","text","另一位发起的评论","author","b","canEdit",false,
                "status","voting","count",1,"mine",false);
            next["commentRevision"] = "v1";
            next["proposals"] = new[] { comment };
            Receive(next);
            var panel = (StackPanel)Actions();
            foreach (UIElement child in panel.Children)
                if (child is Button && (string)((Button)child).Content == "修改评论")
                    throw new Exception("Host must not edit someone else's comment");
            Receive(fixture);
            if (draft != "我的草稿") throw new Exception("Competing proposal lost the local draft");
            comment["author"] = "a";
            comment["canEdit"] = comment["mine"] = true;
            comment["status"] = "pending";
            Receive(next);
            panel = (StackPanel)Actions();
            foreach (UIElement child in panel.Children)
                if (child is Button && (string)((Button)child).Content == "修改评论")
                    ((Button)child).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            if (!editingComment || draft != comment.Str("text")) throw new Exception("Author cannot edit pending comment");
            draft = "未提交的修改";
            Receive(next);
            if (!editingComment || draft != "未提交的修改") throw new Exception("Update interrupted editing");
            next["commentRevision"] = "v2";
            Receive(next);
            if (editingComment || draft != "") throw new Exception("Stale edit survived a new revision");
            Receive(fixture);
            Console.WriteLine("Comment author permissions and local drafts passed");
        }
        void VerifyLockButton(bool expected)
        {
            Paint();
            var stack = (StackPanel)((Grid)surface.Child).Children[0];
            var bar = (Border)stack.Children[0];
            var controls = Gold ? (Panel)((Panel)bar.Child).Children[0] : (Panel)bar.Child;
            ((Button)controls.Children[0]).RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
            if (locked != expected || hub.Get("locked") != (expected ? "1" : "0"))
                throw new Exception("Toolbar lock did not persist");
            Console.WriteLine("Toolbar lock = " + locked);
        }
        void VerifyGrips()
        {
            Paint();
            int n = 0;
            foreach(UIElement el in ((System.Windows.Controls.Grid)Content).Children) {
                if (el is System.Windows.Controls.Primitives.Thumb) n++;
            }
            if (n != ((state == null || !locked) ? 4 : 0)) throw new Exception("Incorrect number of grips");
        }
        static void VerifyCorners()
        {
            Rect area = new Rect(-1280,0,1280,1024);
            Rect window = new Rect(-900,200,524,424);
            foreach(bool l in new[]{false,true})
            foreach(bool t in new[]{false,true})
            foreach(double dpi in new[]{1,1.25,1.5,2}) {
                var drag = new CornerDrag(l,t,area,window,new Point(0,0),new Matrix(1/dpi,0,0,1/dpi,0,0),1);
                foreach (double change in new[]{.2,-.15,.3,-.25,0}) {
                    double z = drag.Factor(new Point((l?-500:500)*change*dpi,(t?-400:400)*change*dpi));
                    var size = new Size(500*z+24,400*z+24);
                    Point p = drag.Location(size);
                    if (Math.Abs(z-1-change) > 1e-6 || Math.Abs(p.X+(l?size.Width-window.Width:0)-window.Left)>1e-6 ||
                        Math.Abs(p.Y+(t?size.Height-window.Height:0)-window.Top)>1e-6)
                        throw new Exception("Unexpected corner scale or drift");
                }
            }
            Console.WriteLine("All corner anchors and DPI scales passed");
        }
        static T HitAncestor<T>(Visual root, Point point) where T : DependencyObject
        {
            var hit = VisualTreeHelper.HitTest(root, point);
            for (var el = hit == null ? null : hit.VisualHit; el != null; el = VisualTreeHelper.GetParent(el))
                if (el is T) return (T)el;
            return null;
        }
        void VerifyHeader(Grid frame)
        {
            var stack = (StackPanel)((Grid)surface.Child).Children[0];
            var bar = (Border)stack.Children[0];
            if (bar.Cursor != null)
                throw new Exception("Header must inherit the normal pointer");
            foreach (double x in new[] { 24, bar.ActualWidth / 2, bar.ActualWidth - 24 }) {
                var point = bar.TranslatePoint(new Point(x,4),frame);
                if (HitAncestor<Border>(frame,point) != bar) throw new Exception("Missing header drag area");
            }
            foreach (UIElement child in frame.Children) {
                if (!(child is Thumb)) continue;
                var point = child.TranslatePoint(new Point(9,9),frame);
                if (HitAncestor<Thumb>(frame,point) != child) throw new Exception("Corner obscured by header");
            }
            var buttons = state == null ? (Panel)((DockPanel)bar.Child).Children[0] :
                Gold ? (Panel)((Panel)bar.Child).Children[0] : (Panel)bar.Child;
            foreach (UIElement item in buttons.Children) {
                var button = item as Button;
                if (button == null) continue;
                var center = button.TranslatePoint(new Point(button.ActualWidth/2,button.ActualHeight/2),frame);
                if (HitAncestor<Button>(frame,center) != button || button.ClickMode != ClickMode.Release)
                    throw new Exception("Header buttons must remain clickable on release");
            }
        }
        void VerifyRatingBar(Grid frame, RenderTargetBitmap bmp)
        {
            if (state == null) return;
            var body = (StackPanel)((Grid)surface.Child).Children[0];
            int index = page == "" ? body.Children.Count - 1 : 1;
            var bar = body.Children[index] as Border;
            if (bar == null || bar.Height != 3 || bar.ActualWidth < surface.ActualWidth - 36)
                throw new Exception("Missing rating strip below toolbar");
            int good = state.Int("good"), bad = state.Int("bad"), total = good + bad;
            var pixel = new byte[4];
            foreach (double fraction in new[] { .1, .49, .73, .77, .9 }) {
                var p = bar.TranslatePoint(new Point(bar.ActualWidth * fraction, bar.ActualHeight / 2), frame);
                bmp.CopyPixels(new Int32Rect((int)(2*p.X),(int)(2*p.Y),1,1),pixel,4,0);
                int greenMinusRed = pixel[1] - pixel[2];
                bool ok = total == 0 ? Math.Abs(greenMinusRed) < 10 :
                    fraction * total < good ? greenMinusRed > 40 : greenMinusRed < -40;
                if (!ok) throw new Exception("Rating color mismatch at "+fraction+" for "+good+"/"+bad);
            }
        }
        void Shot(string key)
        {
            Paint();
            var c = (FrameworkElement)Content;
            c.Measure(new Size(900, 1200));
            c.Arrange(new Rect(new Point(0,0),c.DesiredSize));
            c.UpdateLayout();
            int width = (int)Math.Ceiling(c.DesiredSize.Width);
            int height = (int)Math.Ceiling(c.DesiredSize.Height);
            if (width < 300 || height < 40) throw new Exception("Unexpected size: " + key);
            var bmp = new RenderTargetBitmap(width*2,height*2,192,192, PixelFormats.Pbgra32);
            bmp.Render(c);
            VerifyHeader((Grid)c);
            VerifyRatingBar((Grid)c,bmp);
            var encoder = new PngBitmapEncoder();
            encoder.Frames.Add(BitmapFrame.Create(bmp));
            string file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory,key+".png");
            using (var output = File.Create(file)) encoder.Save(output);
            Console.WriteLine(file);
        }
    }
}
