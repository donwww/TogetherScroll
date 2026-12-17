# 一起刷 · TogetherScroll

在 Windows 桌面和朋友一起刷抖音。房主通过浏览器扩展授权一个抖音标签页，朋友输入 8 位直连码参与投票。画面和声音由 QQ、腾讯会议、Discord 等工具共享。

**[下载 Windows 安装版](https://github.com/donwww/TogetherScroll/releases/latest/download/TogetherScroll-Setup.exe)** · [免安装版](https://github.com/donwww/TogetherScroll/releases/latest/download/TogetherScroll-Windows-x64.zip) · [全部版本](https://github.com/donwww/TogetherScroll/releases) · [使用说明](使用说明.md) · [自建服务器](deploy/README.md)

![一起刷悬浮控制条](docs/toolbar.png)

## 1.8 新功能

- 房主可以在建房时选择「在线过半」或「固定票数」，每个房间单独设置。比如 4 人房设为 2 票，两位朋友投同一方向就能切换。
- 在「设置 → 成员权限」中随时修改切换票数，修改后只清空切换票。评分和互动投票保持不变。
- 表情雨新增 🐷，在第一排最右侧。
- 使用公网房间时，请将 RoomServer 更新到 1.8.0。P2P 模式由房主端计票。建议所有成员更新客户端，以便看到正确的切换票数。浏览器扩展沿用 1.5.0。

## 1.7 新功能

- 工具栏下方常驻评分条。绿色和红色按好评、差评票数分配宽度，无人评分时为灰色。
- 转发对象只需在房主端或扩展填一次。改名或清空会取消尚未完成的转发投票。请重新加载 1.5.0 版扩展并刷新抖音标签页。
- 顶栏保持普通光标，按住仍可拖动。面板切换带轻微过渡，实时票数更新不会反复触发动画。

## 开始使用

1. 房主和朋友安装 Windows x64 客户端，或完整解压免安装版。运行环境为 Windows 10 或 11 和 .NET Framework 4.8。
2. 房主选择「P2P 直连 → 异地免配置」，创建房间。在 Edge 或 Chrome 开发者模式中加载程序目录的 extension 文件夹，通过「设置 → 配对」授权当前抖音标签页。
3. 朋友选择同一种连接方式并输入房主分享的 8 位直连码。浏览器配对信息仅限房主本人使用。
4. 切换视频默认需要在线人数过半。房主可以在建房时或「设置 → 成员权限 → 切换票数」改为固定 1～20 票。房主还可以逐人关闭直接切换权限。点赞、收藏、转发、评论仍需过半，会使用房主账号，建议先检查「互动设置」中的确认选项。

异地免配置依赖 PeerJS 公共信令，直连双方可以看到对方的网络地址。只邀请信任的朋友。本项目与抖音官方无关联，网页布局变化可能影响识别。

## 自建公网房间或中继

客户端不内置私人房间或中继地址。默认「异地免配置」使用 PeerJS 公共信令，局域网模式可离线使用。需要自己的公网房间、短码或加密中继时，下载 [RoomServer.zip](https://github.com/donwww/TogetherScroll/releases/latest/download/RoomServer.zip)，按[自建服务器教程](deploy/README.md)在自己的 Linux 主机上部署一次即可。

客户端默认优先选择物理网卡和国内 STUN，保留备用节点。实际线路受系统路由和网络环境影响。房间设置显示直连或中继、平均往返延迟、探测超时次数和网络诊断。

部署后，房主和朋友选择同一种模式，填写同一个可信的 `wss://` 地址。「公网服务器」在服务器计票。「P2P 直连 → 切换 → 直连+中继」在房主电脑计票，入房时直连不通会用同一个 8 位码尝试加密中继。

## 自动更新

从 1.5 开始，客户端启动时和每 6 小时检查 GitHub Releases。发现新版后自动下载、验证发布者签名和安装包哈希，回到大厅确认后备份旧版并更新。可在「设置 → 外观」关闭自动检查。房主更新后请重新加载扩展并刷新网页。服务端需单独更新。

## 项目目录

- client 是 WPF 桌面端，使用 .NET Framework 4.8。入口文件为 Program.cs。
- extension 是 Edge 和 Chrome 的 Manifest V3 扩展。仅房主需要加载。
- server/index.js 提供 WebSocket 房间。server/peer.js 在 P2P 模式下启动，使用 rtc 目录的依赖。
- test/dom 是模拟网页测试。test/Network.cs 用真实客户端通信模块和模拟展示端执行联网测试。test/Preview.cs 离屏渲染界面。
- dist 是发布目录，TogetherScroll 文件夹可直接运行。RoomServer 文件夹为 Docker Compose 部署包的内容。

## 编译与检查

使用 Windows x64、PowerShell 7 和 Node 22。初次从干净源码构建，先在 server、rtc 和 test/dom 内分别运行 npm ci --ignore-scripts。发布脚本使用本机 Node 22.19.0 x64，其他版本需同步修改版本检查和许可文件。更新主程序用 build/compile.ps1 App，重新制作分发包用 build/package.ps1。

```powershell
node --test server/tests.js server/peer-tests.js extension/tests/offline.test.cjs test/dom/adapter.test.cjs test/public-signal.test.cjs test/video.test.cjs test/direct.test.cjs test/relay.test.cjs test/relay-broker.test.cjs
node test/load.js
& .\build\compile.ps1 Preview
& .\build\Preview.exe
& .\build\package.ps1
```

验证安装包、局域网发现和 WSS 短码时使用独立临时目录。端到端测试只允许 WebRTC 本机回环，不访问抖音。测试脚本使用仅在子进程中信任的临时本机证书。将 IdleSeconds 设为 305 会等满 5 分钟再用同一码加入。

```powershell
pwsh -NoProfile -File .\test\verify-release.ps1 -IdleSeconds 0
```

如要验证 PeerJS 公共信令，可给验证脚本追加 -PublicSignaling。此选项会将测试连接信息发送到 PeerJS Cloud，WebRTC 数据通道仍限于回环。默认验证不访问公共服务。实际网络的 UDP 直连、服务器证书和抖音网页兼容性需分别实测。

## 发布者操作

1. 同步增加 client/Program.cs 和 build/Setup.cs 中的程序集版本，例如 1.5.1.0。修改安装窗口版本文字并更新说明。只有扩展发生变化时才需要增加扩展版本。
2. 在清洁工作目录中打包并验证。签名脚本需要最初创建发布密钥的 Windows 用户。私钥在本机用户数据目录 TogetherScrollPublisher 内由 DPAPI 保护，请妥善备份该账户和密钥。不要将密钥或登录信息放进仓库。

```powershell
& .\build\package.ps1
pwsh -NoProfile -File .\test\verify-release.ps1
& .\build\sign-release.ps1
& .\test\verify-update.ps1
```

3. 将新版源码提交并推送，在同一提交创建对应的 GitHub Release，如 v1.5.1。先创建草稿，上传 dist 下的 TogetherScroll-Setup.exe、TogetherScroll-Windows-x64.zip、RoomServer.zip、SHA256SUMS.txt 和 update.txt，全部上传后再发布为最新稳定版。用 `& .\test\verify-update.ps1 -Online` 校验实际下载链路。

分支项目如需独立发布，请先更换 client/Updates.cs 里的仓库地址和内置公钥，在独立环境运行签名脚本的 -Initialize 模式建立自己的签名身份。原版客户端不会接受其他密钥签署的更新。
