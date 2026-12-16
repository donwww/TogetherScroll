using System;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace Together
{
    public sealed partial class Hub
    {
        const int MaxLogBytes = 512 * 1024;
        readonly string instance = Guid.NewGuid().ToString("N").Substring(0, 5);
        string lastDisplay = "";
        int lastRound = -1;
        public string LogDirectory { get { return Path.Combine(folder,"logs"); } }
        string CurrentLog { get { return Path.Combine(LogDirectory,"client.log"); } }
        string OldLog { get { return Path.Combine(LogDirectory,"previous.log"); } }

        // Only fixed event descriptions and classified values belong here.
        // Never append packets, endpoints, exception messages or user input.
        internal void Log(string description)
        {
            try {
                Directory.CreateDirectory(LogDirectory);
                var file = new FileInfo(CurrentLog);
                if (file.Exists && file.Length >= MaxLogBytes) {
                    if (File.Exists(OldLog)) File.Delete(OldLog);
                    File.Move(CurrentLog,OldLog);
                }
                var line = DateTimeOffset.Now.ToString("yyyy-MM-dd HH:mm:ss.fff zzz") +
                    " [" + instance + "] " + description + Environment.NewLine;
                using (var writer = new StreamWriter(new FileStream(CurrentLog,FileMode.Append,FileAccess.Write,FileShare.ReadWrite),Encoding.UTF8))
                    writer.Write(line);
            } catch (IOException) {} catch (UnauthorizedAccessException) {}
        }
        public void ExportLog(string path)
        {
            var text = new StringBuilder();
            foreach (var file in new[] { OldLog, CurrentLog }) {
                if (String.Equals(Path.GetFullPath(path),file,StringComparison.OrdinalIgnoreCase))
                    throw new IOException();
                if (File.Exists(file)) text.Append(File.ReadAllText(file,Encoding.UTF8));
            }
            if (text.Length == 0) throw new IOException();
            File.WriteAllText(path,text.ToString(),Encoding.UTF8);
        }
        void LogState(Map state)
        {
            string video = state.Str("videoReason");
            if (!state.Bool("paired")) video = "unpaired";
            else if (state.Str("video") != "") video = "ready";
            else if (!Regex.IsMatch(video,@"\A(hidden|missing|loading|ambiguous|source|scan_error|stale)\z")) video = "waiting";
            var display = "展示端 " + video + (state.Bool("paused") ? " 暂停" : "") + (state.Bool("busy") ? " 执行中" : "");
            int round = state.Int("round");
            if (lastDisplay == display && lastRound == round) return;
            Log(display + (lastRound != round ? " 轮次变化" : ""));
            lastDisplay = display;
            lastRound = round;
        }
        void LogResult(string result)
        {
            string category = result=="已点赞" || result=="已收藏" || result=="评论成功" || result=="转发成功" ? result :
                result.Contains("直播小窗") ? "直播遮挡" : result.Contains("遮挡") ? "按钮被遮挡" :
                result.Contains("转发对象") || result.Contains("好友") || result.Contains("重名") ? "转发对象未确认" :
                result.Contains("草稿") || result.Contains("评论框") ? "评论框或草稿异常" :
                result.Contains("未找到") || result.Contains("无法识别") ? "网页控件识别失败" :
                result.Contains("登录") ? "需登录" : result.Contains("结果") ? "操作结果未确认" : "";
            if (category!="") Log("网页 " + category);
        }
        void LogFailure(string reason)
        {
            string category = reason.Contains("已满") ? "房间已满" : reason.Contains("锁") ? "房间锁定" :
                reason.Contains("不存在") ? "房间不存在" : reason.Contains("配对") ? "配对异常" :
                reason.Contains("超时") ? "连接超时" : reason.Contains("暂停") ? "控制暂停" :
                reason.Contains("评论") ? "评论权限或版本冲突" : reason.Contains("视频") ? "视频状态变化" :
                reason.Contains("房主") ? "房主或权限状态变化" : "请求失败";
            Log("房间 " + category);
        }
    }
}
