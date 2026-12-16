using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Markup;

namespace Together
{
    public partial class Shell
    {
        // The three palettes share a single layout. Paths are drawn in a 24 × 24 grid.
        string theme;
        Brush paper, ink, faint, tile, line, accent, onAccent, warn, positive, selected;
        bool Gold { get { return theme == "gold"; } }
        static Brush ColorOf(string value)
        {
            var brush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(value));
            brush.Freeze();
            return brush;
        }
        void Palette()
        {
            bool light = theme == "light";
            paper = ColorOf(Gold ? "#0A1A2A" : light ? "#FFFFFF" : "#212122");
            ink = ColorOf(Gold ? "#F6E8C7" : light ? "#1F2023" : "#F8F8F8");
            faint = ColorOf(Gold ? "#A7BED1" : light ? "#626569" : "#B0B0B5");
            tile = ColorOf(Gold ? "#112C44" : light ? "#F4F4F5" : "#303032");
            line = ColorOf(Gold ? "#77613F" : light ? "#E6E6E8" : "#424244");
            accent = ColorOf(Gold ? "#EAC77C" : light ? "#202124" : "#F8F8F8");
            onAccent = ColorOf(Gold ? "#142032" : light ? "#FFFFFF" : "#202123");
            warn = ColorOf(light ? "#BC4142" : "#FF9890");
            positive = ColorOf(Gold ? "#5EE4D3" : light ? "#087D60" : "#71E3BE");
            selected = ColorOf(Gold ? "#254861" : light ? "#D7F4EA" : "#173F38");
        }

        static readonly ControlTemplate ButtonLook = (ControlTemplate)XamlReader.Parse(@"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' TargetType='Button'>
 <Grid>
  <Border Background='{TemplateBinding Background}' CornerRadius='9'
          BorderThickness='{TemplateBinding BorderThickness}' BorderBrush='{TemplateBinding BorderBrush}'
          Padding='{TemplateBinding Padding}'>
   <ContentPresenter HorizontalAlignment='Center' VerticalAlignment='Center'/>
  </Border>
  <Border x:Name='hot' CornerRadius='9' Background='{TemplateBinding Foreground}' Opacity='0' IsHitTestVisible='False'/>
 </Grid>
 <ControlTemplate.Triggers>
  <Trigger Property='IsMouseOver' Value='True'><Setter TargetName='hot' Property='Opacity' Value='0.08'/></Trigger>
  <Trigger Property='IsPressed' Value='True'><Setter TargetName='hot' Property='Opacity' Value='0.16'/></Trigger>
  <Trigger Property='IsKeyboardFocused' Value='True'><Setter TargetName='hot' Property='Opacity' Value='0.12'/></Trigger>
  <Trigger Property='IsEnabled' Value='False'><Setter Property='Opacity' Value='0.45'/></Trigger>
 </ControlTemplate.Triggers>
</ControlTemplate>");

        static string ShapeOf(string id)
        {
            switch (id)
            {
                case "mark": return "M5,4 L12,11 L19,4 M5,13 L12,20 L19,13";
                case "up": return "M5,11 L12,4 L19,11 M12,4 V20";
                case "down": return "M5,13 L12,20 L19,13 M12,20 V4";
                case "close": return "M5,5 L19,19 M5,19 L19,5";
                case "minus": return "M4,12 H20";
                case "pause": return "M8,5 V19 M16,5 V19";
                case "resume": return "M6,4 L19,12 L6,20 Z";
                case "check": return "M4,12 L9,17 L20,6";
                case "lock": return "M5,10 H19 V21 H5 Z M8,10 V7 A4,4 0 0 1 16,7 V10 M12,14 V17";
                case "unlock": return "M4,11 H18 V21 H4 Z M11,11 V6 A4,4 0 0 1 19,6 M11,15 V17";
                case "star": return "M12,2 L15,8.5 L22,9.5 L17,14.5 L18,21 L12,18 L6,21 L7,14.5 L2,9.5 L9,8.5 Z";
                case "face": return "M2,12 A10,10 0 1 0 22,12 A10,10 0 1 0 2,12 M8,10 V9 M16,10 V9 M8,15 Q12,19 16,15";
                case "chat": return "M2,11 Q2,2 12,2 Q22,2 22,11 Q22,20 12,20 L9,20 L3,22 L4,17 Q2,15 2,11 Z M8,9 H16 M8,13 H13";
                case "set": return "M3,7 H7 M13,7 H21 M3,17 H12 M18,17 H21 M7,7 A3,3 0 1 0 13,7 A3,3 0 1 0 7,7 M12,17 A3,3 0 1 0 18,17 A3,3 0 1 0 12,17";
                case "bolt": return "M14,2 L4,14 H11 L10,22 L20,10 H13 Z";
                case "copy": return "M9,9 H20 V21 H9 Z M15,5 V3 H4 V15 H5";
                case "moon": return "M10,3 A9,9 0 1 0 21,14 A9,9 0 0 1 10,3 Z";
                case "sun": return "M7,12 A5,5 0 1 0 17,12 A5,5 0 1 0 7,12 M12,1 V3 M12,21 V23 M1,12 H3 M21,12 H23 M4,4 L5.5,5.5 M18.5,18.5 L20,20 M4,20 L5.5,18.5 M18.5,5.5 L20,4";
                default: return "M9,5 V5.1 M15,5 V5.1 M9,12 V12.1 M15,12 V12.1 M9,19 V19.1 M15,19 V19.1";
            }
        }
        new FrameworkElement Icon(string id, Brush brush, double size = 17)
        {
            var canvas = new Canvas { Width = 24, Height = 24 };
            canvas.Children.Add(new Path {
                Data = Geometry.Parse(ShapeOf(id)), Stroke = brush,
                StrokeThickness = id == "mark" || id == "dots" || id == "pause" ? 3.1 : 1.9,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round
            });
            return new Viewbox { Child = canvas, Width = size, Height = size, VerticalAlignment = VerticalAlignment.Center };
        }
        TextBlock Label(string text, double size = 13, Brush brush = null, bool bold = false)
        {
            return new TextBlock { Text = text, FontSize = size, Foreground = brush ?? ink,
                FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal,
                VerticalAlignment = VerticalAlignment.Center, TextTrimming = TextTrimming.CharacterEllipsis };
        }
        TextBlock Hint(string text)
        {
            var t = Label(text, 12, faint);
            t.TextWrapping = TextWrapping.Wrap;
            t.Margin = new Thickness(0, 4, 0, 5);
            return t;
        }
        static Border Space(double value = 8)
        {
            return new Border { Height = value, Width = value };
        }
        static StackPanel Stack(params UIElement[] items)
        {
            var p = new StackPanel();
            foreach (var i in items) if (i != null) p.Children.Add(i);
            return p;
        }
        static StackPanel Row(params UIElement[] items)
        {
            var p = Stack(items);
            p.Orientation = Orientation.Horizontal;
            return p;
        }
        static DockPanel Split(UIElement left, UIElement right)
        {
            var p = new DockPanel();
            DockPanel.SetDock(right, Dock.Right);
            p.Children.Add(right);
            p.Children.Add(left);
            return p;
        }
        static UniformGrid Even(params UIElement[] items)
        {
            var p = new UniformGrid { Rows = 1 };
            foreach (var i in items) p.Children.Add(i);
            return p;
        }
        Border Box(UIElement inside, Brush background, double pad = 0, double corner = 10, bool border = false)
        {
            return new Border { Child = inside, Padding = new Thickness(pad), Background = background,
                CornerRadius = new CornerRadius(Gold ? Math.Min(5, corner) : corner), BorderBrush = line, BorderThickness = new Thickness(border ? 1 : 0) };
        }
        Border Divider()
        {
            return new Border { Background = line, Height = 1, Margin = new Thickness(0,10,0,10) };
        }
        Button Btn(object content, Action click, string tip = "", Brush bg = null, Brush fg = null, double height = 33)
        {
            var b = new Button { Content = content, Padding = new Thickness(9, 0, 9, 0), Height = height,
                Foreground = fg ?? ink, Background = bg ?? Brushes.Transparent, Template = ButtonLook,
                BorderThickness = new Thickness(0), Cursor = System.Windows.Input.Cursors.Hand, FontSize = 13 };
            if (!String.IsNullOrEmpty(tip)) {
                b.ToolTip = tip;
                System.Windows.Automation.AutomationProperties.SetName(b, tip);
            }
            b.Click += delegate { click(); };
            return b;
        }
        Button Tool(string icon, Action click, string tip, Brush color = null, bool active = false)
        {
            var b = Btn(Icon(icon, color ?? ink, 18), click, tip, active ? tile : null, color);
            b.Width = 34;
            b.Padding = new Thickness(0);
            return b;
        }
        Button MainButton(string title, Action click)
        {
            return Btn(Label(title, 14, onAccent, true), click, "", accent, onAccent, 40);
        }
        Button Tab(string title, bool active, Action click)
        {
            var b = Btn(title, click, "", active ? paper : null, active ? Gold ? accent : ink : faint);
            if (active) b.Effect = new DropShadowEffect { BlurRadius = 4, ShadowDepth = 1, Opacity = 0.09 };
            return b;
        }
        UIElement Toggle(string title, bool value, Action<bool> change)
        {
            var dot = Box(null, value ? paper : faint, 0, 10);
            dot.Width = dot.Height = 14;
            dot.HorizontalAlignment = value ? HorizontalAlignment.Right : HorizontalAlignment.Left;
            var track = Box(dot, value ? positive : line, 3, 11);
            track.Width = 36;
            var b = Btn(track, () => change(!value), title + (value ? " · 已开启" : " · 已关闭"));
            b.Padding = new Thickness(2,0,2,0);
            return title == "" ? (UIElement)b : Split(Label(title), b);
        }
    }
}
