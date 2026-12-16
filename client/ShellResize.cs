using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Markup;

namespace Together
{
    public partial class Shell
    {
        // Work in device-independent coordinates. Measure every movement from the
        // initial cursor location, never from the thumb that moved with the window.
        sealed class CornerDrag
        {
            public readonly Rect Area;
            readonly Rect bounds;
            readonly Point pointer;
            readonly bool left, top;
            readonly double start, limit, nativeWidth, nativeHeight;
            readonly Matrix fromDevice;

            public CornerDrag(bool left, bool top, Rect area, Rect bounds, Point pointer, Matrix fromDevice, double start)
            {
                Area = area;
                this.bounds = bounds;
                this.pointer = pointer;
                this.fromDevice = fromDevice;
                this.left = left;
                this.top = top;
                this.start = start;
                // The window's 12 DIP shadow gutter on each edge is not scaled.
                nativeWidth = Math.Max(1,(bounds.Width-24)/start);
                nativeHeight = Math.Max(1,(bounds.Height-24)/start);
                double maxW = left ? bounds.Right - area.Left : area.Right - bounds.Left;
                double maxH = top ? bounds.Bottom - area.Top : area.Bottom - bounds.Top;
                limit = Math.Max(start, Math.Min(1.75,Math.Min((maxW-24)/nativeWidth,(maxH-24)/nativeHeight)));
            }
            public double Factor(Point current)
            {
                Vector delta = fromDevice.Transform(current - pointer);
                // Project onto the diagonal. Either axis alone also moves the grip.
                double dx = left ? -delta.X : delta.X;
                double dy = top ? -delta.Y : delta.Y;
                double ds = (dx*nativeWidth + dy*nativeHeight)/(nativeWidth*nativeWidth + nativeHeight*nativeHeight);
                return Clamp(start + ds, Math.Min(start,.75), limit);
            }
            public Point Location(Size size)
            {
                return new Point(left ? bounds.Right-size.Width : bounds.Left, top ? bounds.Bottom-size.Height : bounds.Top);
            }
        }
        CornerDrag resizing;
        static Point ScreenCursor()
        {
            var p = System.Windows.Forms.Control.MousePosition;
            return new Point(p.X,p.Y);
        }
        static readonly ControlTemplate CornerTemplate = (ControlTemplate)XamlReader.Parse(@"
<ControlTemplate xmlns='http://schemas.microsoft.com/winfx/2006/xaml/presentation'
 xmlns:x='http://schemas.microsoft.com/winfx/2006/xaml' TargetType='Thumb'>
 <Grid Background='Transparent'>
  <Path x:Name='grip' Data='M2,11 L11,2 M6,11 L11,6' Stroke='{TemplateBinding Foreground}' StrokeThickness='1.2' Opacity='0.35' />
 </Grid>
 <ControlTemplate.Triggers>
  <Trigger Property='IsMouseOver' Value='True'><Setter TargetName='grip' Property='Opacity' Value='1'/></Trigger>
 </ControlTemplate.Triggers>
</ControlTemplate>");
        Thumb Grip(bool left,bool top)
        {
            var thumb = new Thumb {
                Width = 19, Height = 19, Margin = new Thickness(9),
                VerticalAlignment = top ? VerticalAlignment.Top : VerticalAlignment.Bottom,
                HorizontalAlignment = left ? HorizontalAlignment.Left : HorizontalAlignment.Right,
                RenderTransformOrigin = new Point(.5,.5), RenderTransform = new ScaleTransform(left?-1:1,top?-1:1),
                Foreground = faint, Template = CornerTemplate, ToolTip = "拖动缩放",
                Cursor = left == top ? Cursors.SizeNWSE : Cursors.SizeNESW
            };
            thumb.DragStarted += delegate {
                var src = PresentationSource.FromVisual(this);
                if (src == null || src.CompositionTarget == null) return;
                resizing = new CornerDrag(left,top,WorkArea(),new Rect(Left,Top,ActualWidth,ActualHeight),ScreenCursor(),
                    src.CompositionTarget.TransformFromDevice, ((ScaleTransform)surface.LayoutTransform).ScaleX);
            };
            thumb.DragDelta += delegate {
                if (resizing == null) return;
                zoom = resizing.Factor(ScreenCursor());
                Scale();
            };
            thumb.DragCompleted += delegate {
                if (resizing == null) return;
                UpdateLayout();
                Fit();
                resizing = null;
                RememberPosition();
                Paint(true);
            };
            return thumb;
        }
    }
}
