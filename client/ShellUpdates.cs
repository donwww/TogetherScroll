using System;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;

namespace Together
{
    public partial class Shell
    {
        readonly CancellationTokenSource updateStop=new CancellationTokenSource();
        readonly DispatcherTimer updateTimer=new DispatcherTimer { Interval=TimeSpan.FromHours(6) };
        readonly Version current=typeof(Shell).Assembly.GetName().Version;
        bool checking, installing;
        Updates available;
        string updatePath, updateStatus="";
        bool AutoUpdate { get { return hub.Get("autoUpdate","1")=="1"; } }
        void SetupUpdates() {
            Loaded+=delegate { if(AutoUpdate) CheckUpdates(false); updateTimer.Start(); };
            updateTimer.Tick+=delegate { if(AutoUpdate) CheckUpdates(false); };
            Closed+=delegate { updateTimer.Stop(); updateStop.Cancel(); };
        }
        async void CheckUpdates(bool manual) {
            if(checking || installing || updateStop.IsCancellationRequested) return;
            checking=true;
            var token=updateStop.Token;
            bool refresh=manual;
            if(manual) { updateStatus="正在检查更新…"; Paint(true); }
            try {
                var info=await Task.Run(()=>Updates.Check(token));
                if(token.IsCancellationRequested || (!manual && !AutoUpdate)) return;
                if(info.Version<=current) {
                    if(manual) updateStatus="已是最新版本";
                    return;
                }
                refresh=true;
                updateStatus="正在下载 "+info.Version.ToString(3)+"…";
                if(state==null || (page=="settings" && settings=="style")) Paint(true);
                var cache=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"TogetherScroll","updates");
                var path=await Task.Run(()=>info.Download(cache,token));
                if(token.IsCancellationRequested) return;
                available=info;
                updatePath=path;
                hub.Log("更新包验签成功 "+info.Version);
                updateStatus="";
            } catch(Exception ex) {
                if(token.IsCancellationRequested) return;
                hub.Log("更新检查失败 "+ex.GetType().Name);
                updateStatus=manual ? "更新失败，请重试或从 GitHub 下载" : "";
            } finally {
                checking=false;
                if(!token.IsCancellationRequested && refresh &&
                   (state==null || (page=="settings" && settings=="style"))) Paint(true);
            }
        }
        void InstallUpdate() {
            if(UpdateBlocked() || available==null) return;
            if(!Confirm("安装一起刷 "+available.Version.ToString(3)+" 并重启？旧版将备份在原目录内。更新后请重新加载房主扩展。")) return;
            if(UpdateBlocked()) return;
            installing=true;
            try {
                available.Launch(updatePath);
                Close();
            } catch(Exception ex) {
                hub.Log("启动更新失败 "+ex.GetType().Name);
                installing=false;
                available=null;
                Toast("无法启动更新。请重新检查或从 GitHub 下载。");
            }
        }
        bool UpdateBlocked() { return installing || checking || connecting || state!=null; }
        UIElement UpdateTools() {
            var row=Stack();
            var button=Btn(available==null ? "检查更新" : "更新并重启",available==null ? (Action)(()=>CheckUpdates(true)) : InstallUpdate,
                "更新来源 · github.com/donwww/TogetherScroll",available==null?tile:accent,available==null?ink:onAccent,28);
            button.IsEnabled=!checking && !installing && (available==null || !UpdateBlocked());
            row.Children.Add(Split(Label("一起刷  "+current.ToString(3),12,faint),button));
            if(available!=null) row.Children.Add(Hint("新版 "+available.Version.ToString(3)+" 已就绪"+(state!=null || connecting ? "，请回到大厅更新。" : "，已通过签名校验。")));
            else if(updateStatus!="") row.Children.Add(Hint(updateStatus));
            return row;
        }
    }
}
