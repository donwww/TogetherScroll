using System;
using System.Windows;
using System.Reflection;

[assembly: AssemblyTitle("一起刷")]
[assembly: AssemblyProduct("一起刷")]
[assembly: AssemblyDescription("多人投票和短视频悬浮控制条")]
[assembly: AssemblyVersion("1.5.0.0")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]
namespace Together
{
    internal static class Program
    {
        [STAThread]
        static void Main() {
            var app=new Application();
            using(var hub=new Hub()) {
                app.Run(new Shell(hub));
            }
        }
    }
}
