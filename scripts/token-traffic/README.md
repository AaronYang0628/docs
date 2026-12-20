# Token 入口监测与分流演练

`https://uptime.72602.space/traffic/` 是需要 Kuma 登录的入口监测页。生产解析配置来自 `72602-minipc` 上的 AliDNS 只读采集器，`observer.cjs` 另行每分钟向两台权威 DNS 查询 `token.72602.space`，保留最近一小时的内存样本。单地址应答比例不代表配置权重或业务请求占比。Pod 没有云凭据，不接受任意 DNS 查询或写入。

`/traffic/lab/` 与离线演练版共用代码。登录后的 Kuma 导航栏通过 `nav.js` 添加「Token 分流」链接。

## 47 / 115 实时负载

登录后打开 `https://uptime.72602.space/traffic/#live`。双机对比按实际时间对齐 CPU、可用内存及网卡出入站速率，支持 5、15、60 分钟。页面默认每 60 秒刷新一次，顶部滑动开关会记住本机偏好。关闭后可点「刷新」手动更新；隐藏页面暂停自动请求，开启时切回页面会立即刷新。

两台主机仍每 10 秒采集一次，来源分别是 `72602-minipc` 上的 `token-primary-metrics.service` 和 `token-secondary-metrics.service`。两路快照和连接独立，故障时不拿另一台的结果补齐。部署方式见私有仓库 `services/token-secondary/metrics/README.md`。`GET /traffic/primary-load.json` 与 `GET /traffic/load.json` 都需要有效的 Kuma 面板会话。

- **47**：HAProxy `web_https` 是全站 443 TCP 前端。`conn_tot` 增量是新连接数，`scur` 是当前连接数；`web_https_backend` 的两个后端只表示默认回程。TLS 在集群终止，多个域名共用前端，不能据此计算 Sub2API 请求量、业务带宽或分流比例。
- **115**：接收量统计已获取并发槽的请求，包含健康检查、网页和模型接口，不记录 IP、请求头、内容和用户身份。转发失败为两端代理错误事件之和，不是去重后的请求数。并发拒绝 503、上游 5xx（仅回源侧计一次）、解压校验失败分别统计。回源采样缺失时合计显示未知。压缩节省率仅针对已压缩的上传正文。
- CPU、可用内存、Swap 和 eth0 吞吐量是整机指标。内存状态综合 `MemAvailable`、两个服务相对于其各自 cgroup 限额的占比和 10 秒内存等待（PSI）。占用达到 80% / 90% 或 PSI 达到 1% / 10% 时分别提示关注 / 紧张。提示只在面板显示。
- 网关重启或采样中断时不跨重置计算增量。采集器重启后历史重新累计；超过 35 秒没有有效数据会标为不可用。TCP 连接数不等于模型并发数。

## 网关并发管理

`115 · 压缩` 页签显示请求并发与近一小时峰值（包括采样间的突发），管理员可选择 8–24 后确认。`GET/POST /traffic/limit` 仅接受通过 Kuma 验证且匹配主机管理员标识的会话；POST 额外检查同源和专用请求头。回源端通过 `limit.sock` 核对调用 UID 和配置版本，持久化后返回 202；115 使用已有的独立 mTLS 回程同步并回报实际版本。只有收到同步确认且两端采样相符才显示生效。配置冲突或回程长时间未确认时拒绝覆盖。调低不会断开已建立的请求，回退只需选择上一个值并核对同步结果。

## 鉴权

匿名打开面板会回到 `/dashboard` 登录；未认证的资源与 DNS 数据请求返回 401。导航脚本只向同源 `POST /traffic/session` 发送已有 Kuma 登录凭据。服务端经集群内 Kuma 的 `loginByToken` 校验成功后才签发独立的随机会话，不存储 Kuma 令牌。Cookie 使用 Secure、HttpOnly 和 SameSite=Strict，服务端会话仅驻留单副本内存，5 分钟失效；退出登录时请求撤销。不要给这些路由启用响应缓存、请求头或正文日志。

## 部署

在 `72602-minipc` 仓库根目录先执行 `kubectl -n monitor apply -k scripts/token-traffic/` 生成 `uptime-traffic` ConfigMap，再按 `content/Installation/Monitor/UptimeKuma/_index.md` 应用工作负载。静态文件更新后重启 `deployment/uptime-traffic` 以刷新内存资源。仅更新面板不操作 Kuma PVC。

`uptime-traffic-alidns-snapshot.timer` 每两分钟生成 `/run/uptime-traffic/status.json`。部署前先按私有运维仓库 `services/uptime-traffic/README.md` 启用采集器。Pod 只读挂载专用目录，不要把凭据、日志或控制套接字放入该目录。`configuration.cjs` 仅允许已知字段进入页面；快照缺失、超过 6 分钟、错误或比例不一致时展示未知状态，不会触发任何调权。

配比预检通过另一个目录下的 `/run/token-secondary-control/control.sock` 与主机校验器通信。`POST /traffic/preview` 需要有效会话、同源请求和专用请求头，只允许传入 `expected`（当前 115 占比）和 `secondaryPercent`（拟定占比）两个整数。服务端固定目标，拒绝透传自定义域名、记录 ID 或身份头。配置冲突返回 409，预检不可用返回 503。`POST /traffic/apply` 验收锁返回 423，不会向主机发送写入指令，不建立待执行任务。

## 离线演练

直接在本地浏览器打开 `index.html`，无需安装依赖或启动服务。也可把样式和脚本打成单个 HTML，复制到自己的电脑后打开：

```sh
node scripts/token-traffic/standalone.cjs > /tmp/opencode/token-traffic-preview.html
```

演练仅在 `file:` 或上述 HTTPS 演练路径下启用，CSP 禁止演练脚本发起网络连接。操作记录和手动锁定仅保存在当前浏览器的本地存储中；文件移位、隐私模式或清除存储可能导致重置。页面不会在后台推进时钟。

## 试用

1. 点击“模拟全部切到 47”，确认后模拟 DNS 目标变为 `100 : 0`。刷新页面，确认手动锁定仍在。
2. 推进 1 分钟，115 仍会有缓存请求。推进至第 15 分钟，115 的模拟请求归零。
3. 点击“恢复自动调度”。正常时先分给 115 少量流量，再逐步回到 `70 : 30`。
4. 在入口状态中切换 115 至“高延迟”或“故障”。推进 3 分钟，查看降权或暂停。切回“健康”，观察连续 5 分钟后的恢复。两个入口都异常或缺少探测数据时保持原比例。

示例用 100 个模拟客户端分批更新解析，TTL 10 分钟，部分连接模拟复用 15 分钟。图中请求量包含失败尝试；隧道上行按合成请求体计算，115 的压缩后大小假设为原始大小的 32%。这些数字不是实际监控值或生产切流时限。

## 检查

```sh
node --test scripts/token-traffic/*.test.cjs
```

## 调整生产 DNS 权重

2026-12-20 业务方在阿里云控制台首次发布 90:10（TTL 600）。登录 [调整分流](https://uptime.72602.space/traffic/#allocation-control) 核对当前云端配置。115 目标比例可设为 0–99 的整数，47 始终保留；快捷按钮和滑块只修改草稿。预检不会排队执行。

管理员启用带独立最小权限身份的主机写服务后，点击「应用配比」并确认当前值和目标值，或点击「回退到 47 · 100%」并确认。`POST /traffic/rollout` 只传当前比例、目标比例和一次性操作 ID。只有云端回读与目标相符才显示成功。快照刷新前仍可按新值发起回退。若配置冲突或响应不明，先检查云端配置，不能盲目重发。缺少 `rollout.sock` 或有效授权时保持发布锁定。

回退先确认 47 健康且启用，再暂停 115 记录，核对云端、权威及公共 DNS。面板不可用时可在阿里云控制台按同样顺序执行。不能在两条记录启用时关闭加权；保留 115 服务直至缓存和长连接排空。
