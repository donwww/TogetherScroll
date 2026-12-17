# 一起刷 1.7 · 自建公网房间、短码与加密中继

「异地免配置」使用 PeerJS 公共信令，无需部署本包。若需要自动中继，请部署本包，房主和朋友都使用 1.6 或更新的客户端，在「P2P 直连 → 切换 → 直连+中继」各填写一次同一可信服务的 wss:// 根地址。服务器负责短码和协商。直连成功时，投票不经过它。入房时直连受阻约 10 秒后，双方用原码尝试通过该服务转发加密消息，房主仍负责计票。可在同一个房间混合直连和中继成员。无需部署 TURN 或开放 UDP 中继端口。

## 准备服务器

单房间 1～20 人建议使用 1 核 CPU、1 GB 内存、10 GB 磁盘和 10 Mbps 公网上行。与其他应用共用机器时建议至少留出 2 GB 内存。无需显卡和数据库。推荐 Linux、Docker Engine 和 Compose v2，准备一个指向公网服务器的域名。

在开发机上模拟 20 个成员，约每秒 9 次评分更新，共发送 1,200 份状态，房间服务进程驻留内存约 47 MiB，应用层平均下行到所有成员合计约 3.14 Mbps。该结果不含 TLS、系统开销、画面或声音，仅作单房间容量估算。使用其他软件共享视频时，它的带宽另算。

1. 准备一个专用域名，例如 `room.example.com`。给它添加指向你服务器公网 IPv4 的 A 记录。若配置了 AAAA，请确认 IPv6 也能访问这台机器。先满足所在地和云服务商的接入要求。
2. 在云安全组和主机防火墙允许 TCP 80、443，确保没有其他网站占用这两个端口。已有反向代理时不要直接启动本例的 proxy 服务。保留原代理，并将专用域名的根路径转发到仅在本机监听的房间服务，启用 WebSocket。
3. 在 Linux 主机安装 [Docker Engine 和 Compose 插件](https://docs.docker.com/engine/install/)、curl 和 unzip。运行 `docker compose version` 确认命令可用。示例中的 [Caddy](https://caddyserver.com/docs/automatic-https) 会为公网域名申请和续期证书。

## 首次安装

可从 [v1.8.0 发布页](https://github.com/donwww/TogetherScroll/releases/tag/v1.8.0) 下载 RoomServer.zip 和 SHA256SUMS.txt，也可以在主机上运行下列命令。请使用空目录。发布包带有服务代码和运行依赖，直接下载源码时 deploy 子目录并不包含这些文件。

```sh
mkdir together-room && cd together-room
release=https://github.com/donwww/TogetherScroll/releases/download/v1.8.0
curl -fLO "$release/RoomServer.zip" &&
curl -fLO "$release/SHA256SUMS.txt" &&
grep '  RoomServer\.zip$' SHA256SUMS.txt | sha256sum -c - &&
unzip RoomServer.zip
```

确认输出中有 `RoomServer.zip: OK`，并在当前目录看到 compose.yaml。把下列示例域名换成你的域名，只填主机名。配置文件 `.env` 留在自己的服务器上。

```sh
echo 'DOMAIN=room.example.com' > .env
docker compose config -q
docker compose up -d --build
docker compose ps
docker compose logs --tail=30
curl -fsS https://room.example.com/health
```

## 验证和连接

健康检查应显示 `"ok":true`。首次申请证书可能需要一点时间。若检查失败，先核对 DNS、端口和 `docker compose logs --tail=50 proxy room` 的输出。不要关闭证书校验。

将 `wss://room.example.com` 换成自己的地址。所有人选择同一种模式，填相同地址。

| 客户端模式 | 如何验证 |
| --- | --- |
| 公网服务器 | 房主创建房间，朋友输入房间码加入。绑定扩展后可先试试评分，不需要发送真实互动。 |
| P2P 直连 → 切换 → 直连+中继 | 房主创建房间并分享 8 位直连码。在设置里查看直连和中继人数。直连正常时中继人数为零。 |

只把房间邀请发给朋友。浏览器配对信息由房主本人使用。

## 升级和维护

公网房间的固定切换票数需要 RoomServer 1.8.0，转发对象同步需要 RoomServer 1.7.0 或更高版本和 1.5.0 版扩展。等现有房间结束，备份原目录和 `.env`，核对新版发布包的校验值，在原部署目录解压新版并保留 Compose 项目名。运行 `docker compose up -d --build`，再次检查健康状态。无需重新创建 `.env`。在其中另起一行写入 `YQS_RELAY=off` 并重新运行上述命令可禁用中继。

- Caddy 负责 HTTPS 和 WebSocket 转发。不要把 8765 端口直接暴露到公网。
- 保持单个服务实例。「公网服务器」模式重启后要重新开房和配对。P2P 模式已直连的成员可继续使用，中继成员需重新加入，服务恢复后房主程序会尝试使用原码重新登记。
- 仅供可信朋友小范围使用。任何知道地址的人都可以使用服务并消耗流量，请监控带宽。信令服务可见网络地址、短码和协商信息，并参与密钥交换，务必使用可信服务器。中继链路传递加密帧。另选「公网服务器」模式时，服务器直接处理昵称、票数、评论提案和转发目标。
- 人到齐后锁房，防止更换昵称作为新成员加入。停止服务可运行 `docker compose down`。
