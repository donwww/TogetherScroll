using System;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Diagnostics;
using System.Windows.Forms;
[assembly: AssemblyTitle("一起刷 · 安装")]
[assembly: AssemblyVersion("1.5.0.0")]
internal static class Setup {
    static readonly string[] Bundled = {"extension","rtc","server","使用说明.txt","一起刷.exe"};
    static void MoveItem(string src,string dst) {
        if(Directory.Exists(src)) Directory.Move(src,dst);
        else File.Move(src,dst);
    }
    internal static void ReplaceBundle(string root,string staged,string backup) {
        // Portable folders may contain unrelated files. Move only the five
        // distribution entries, keeping the original bundle available on disk.
        foreach(string item in Bundled) {
            var source=Path.Combine(staged,item);
            var target=Path.Combine(root,item);
            if(!Directory.Exists(source) && !File.Exists(source)) throw new IOException("安装包不完整。");
            if((Directory.Exists(target)||File.Exists(target)) &&
                (File.GetAttributes(target)&FileAttributes.ReparsePoint)!=0) throw new IOException("请手动安装到独立文件夹。");
        }
        Directory.CreateDirectory(backup);
        var undo=new System.Collections.Generic.Stack<Action>();
        try {
            foreach(string item in Bundled) {
                var target=Path.Combine(root,item);
                var saved=Path.Combine(backup,item);
                var source=Path.Combine(staged,item);
                if(Directory.Exists(target) || File.Exists(target)) {
                    MoveItem(target,saved);
                    undo.Push(()=>MoveItem(saved,target));
                }
                MoveItem(source,target);
                undo.Push(()=>MoveItem(target,source));
            }
        } catch {
            bool restored=true;
            while(undo.Count>0) try { undo.Pop()(); } catch { restored=false; }
            if(!restored) throw new IOException("未能完整还原。旧文件备份位于 "+backup);
            throw;
        }
    }
    static int Update(string processId,string handshake) {
        bool accepted=false;
        try {
            Guid id;
            if(!handshake.StartsWith("TogetherScroll-",StringComparison.Ordinal) ||
                !Guid.TryParseExact(handshake.Substring("TogetherScroll-".Length),"N",out id)) return 1;
            string exe,root;
            using(var ready=System.Threading.EventWaitHandle.OpenExisting(handshake))
            using(var app=Process.GetProcessById(int.Parse(processId))) {
                exe=app.MainModule.FileName;
                root=Path.GetDirectoryName(exe);
                var previous=AssemblyName.GetAssemblyName(exe);
                if(Path.GetFileName(exe)!="一起刷.exe" || previous.Name!="Together" ||
                    previous.Version>=Assembly.GetExecutingAssembly().GetName().Version ||
                    !File.Exists(Path.Combine(root,"extension","manifest.json")) ||
                    !File.Exists(Path.Combine(root,"server","index.js")) ||
                    !File.Exists(Path.Combine(root,"rtc","package.json"))) return 1;
                ready.Set();
                accepted=true;
                if(!app.WaitForExit(30000)) throw new IOException("请先退出旧版。");
            }
            var staging=Path.Combine(root,".upgrade-"+id.ToString("N"));
            var backup=Path.Combine(root,"TogetherScroll-backup-"+DateTime.Now.ToString("yyyyMMdd-HHmmss")+"-"+id.ToString("N").Substring(0,6));
            if(Directory.Exists(staging)||Directory.Exists(backup)) throw new IOException("升级目录已被占用。");
            var staged=Install(staging);
            ReplaceBundle(root,staged,backup);
            Directory.Delete(staged);
            Directory.Delete(staging);
            MessageBox.Show("更新完成。房主请在浏览器中重新加载扩展，再刷新抖音页面。\n旧版备份位于 "+backup,"一起刷");
            Process.Start(new ProcessStartInfo(exe){WorkingDirectory=root,UseShellExecute=false});
            return 0;
        } catch(Exception ex) {
            if(accepted) MessageBox.Show("更新未完成，请检查程序目录或手动安装。\n"+ex.Message,"一起刷");
            return 1;
        }
    }
    static string Install(string parent, bool upgrade=false) {
        parent=Path.GetFullPath(parent);
        Directory.CreateDirectory(parent);
        string path=Path.Combine(parent,"TogetherScroll");
        if(Directory.Exists(path) && (!upgrade ||
            (File.GetAttributes(path)&FileAttributes.ReparsePoint)!=0 ||
            !File.Exists(Path.Combine(path,"一起刷.exe")) ||
            !File.Exists(Path.Combine(path,"extension","manifest.json")) ||
            !File.Exists(Path.Combine(path,"server","index.js"))))
            throw new IOException("目标目录不是可升级的一起刷安装目录，请选择其他位置。");
        string staging=Path.Combine(parent,"TogetherScroll-"+Guid.NewGuid().ToString("N"));
        using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("portable.zip"))
        using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)) {
            zip.ExtractToDirectory(staging);
        }
        if(upgrade) {
            var backup=Path.Combine(parent,"TogetherScroll-backup-"+DateTime.Now.ToString("yyyyMMdd-HHmmss"));
            Directory.Move(path,backup);
            try { Directory.Move(staging,path); }
            catch {
                if(!Directory.Exists(path)) Directory.Move(backup,path);
                throw;
            }
        } else Directory.Move(staging,path);
        return path;
    }
    [STAThread]
    static int Main(string[] args) {
        if(args.Length==3 && args[0]=="--update") return Update(args[1],args[2]);
        if(args.Length==2 && args[0]=="--extract") { Install(Path.GetFullPath(args[1]));return 0; }
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs");
        var window=new Form { Text="安装一起刷 1.5",ClientSize=new Size(462,255),StartPosition=FormStartPosition.CenterScreen,
            FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false,BackColor=Color.White,
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath),Font=new Font("Microsoft YaHei UI",10)};
        var title=new Label { Text="一起刷",Location=new Point(22,17),AutoSize=true,Font=new Font(window.Font.FontFamily,18,FontStyle.Bold) };
        var hint=new Label {Text="为当前用户安装程序和房主扩展文件。",Location=new Point(23,65),AutoSize=true};
        var path=new TextBox {Text=Path.Combine(root,"TogetherScroll"),Location=new Point(26,99),Width=315,ReadOnly=true};
        var change=new Button {Text="更改位置",Location=new Point(352,97),Size=new Size(86,31)};
        change.Click+=delegate {
            using(var d=new FolderBrowserDialog{Description="请选择安装位置，将在此处创建 TogetherScroll 文件夹"}) {
                if(d.ShowDialog()==DialogResult.OK){root=d.SelectedPath; path.Text=Path.Combine(root,"TogetherScroll");}
            }
        };
        var link=new CheckBox {Text="在桌面创建快捷方式",Checked=true,AutoSize=true,Location=new Point(26,144)};
        var install=new Button {Text="安装",Location=new Point(322,192),Size=new Size(116,40),BackColor=Color.FromArgb(31,33,36),ForeColor=Color.White,FlatStyle=FlatStyle.Flat};
        install.Click+=delegate {
            string result;
            bool upgrade=Directory.Exists(path.Text);
            if(upgrade && MessageBox.Show("请先退出一起刷。继续会将旧目录备份到旁边的 TogetherScroll-backup-时间 文件夹，再安装新版。\n\n"+path.Text+"\n\n确认升级？","一起刷",MessageBoxButtons.OKCancel,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.OK) return;
            try { install.Enabled=false; install.Text="正在安装…"; install.Refresh(); result=Install(root,upgrade); }
            catch(Exception ex){MessageBox.Show(ex.Message,"安装失败");install.Enabled=true;install.Text="安装";return;}
            if(link.Checked) {
                try {
                    var shortcut=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),"一起刷.lnk");
                    if(!File.Exists(shortcut)) {
                        dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
                        dynamic item=shell.CreateShortcut(shortcut);
                        item.TargetPath=Path.Combine(result,"一起刷.exe");item.WorkingDirectory=result;item.Save();
                    }
                } catch(Exception ex){MessageBox.Show(ex.Message,"已安装，未创建快捷方式");}
            }
            MessageBox.Show(upgrade ? "升级完成。请房主在浏览器扩展管理页重新加载「一起刷」，再刷新抖音页。" :
                "安装完成。房主请根据程序配对页的说明安装浏览器扩展。","一起刷");
            Process.Start("explorer.exe","\""+result+"\"");
            window.Close();
        };
        window.Controls.AddRange(new Control[]{title,hint,path,change,link,install});
        window.AcceptButton=install;
        Application.Run(window);
        return 0;
    }
}
