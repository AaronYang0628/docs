# Token Traffic：网关监测与管理

从[线上面板](https://uptime.72602.space/traffic/)查看五个公网入口的流量、并发、异常和跨机调度。登录复用 Uptime Kuma，面板有自己的 Node.js 后端。只改页面或接口时，直接看[部署](#部署)。首次安装 Kuma、Ingress 和主机依赖见[安装手册](../../content/Installation/Monitor/UptimeKuma/_index.md)。

## 从哪里开始

```text
业务请求：token.72602.space → DNS 选择 ECS 入口 → 本机 traffic-slb 按请求选执行节点
          → 本机或私网对端的 Go 压缩网关 → 配对的 minipc 回源服务 → 业务 Ingress

管理请求：uptime.72602.space → 共享 Ingress
          ├─ /          → uptime-kuma:3001（登录、监控项、导航）
          └─ /traffic/  → uptime-traffic:8080（HTML、JS、JSON API）
                           ├─ Kuma loginByToken → 短时会话
                           ├─ /run/uptime-traffic/ → 只读采集快照
                           └─ /run/token-secondary-control/ → 主机 Unix socket
```

| 要查什么 | 先读哪里 | 在哪里运行 |
|---|---|---|
| 页面、矩阵、图表 | `observe.html`、`observe.js`、`dispatch.js`、`load.js`、`panel.css` | 浏览器；`#dispatch` 是页面锚点，数据请求走 `/traffic/dispatch.json` |
| HTTP 路由、认证、数据过滤 | `observer.cjs`、`auth.cjs`、`dispatch.cjs`、`load.cjs`、`fleet.cjs` | `monitor/uptime-traffic` 单副本，监听 8080 |
| DNS、并发、节点管理 | `control.cjs` → 私有仓库 `services/token-secondary/control/`、`services/token-fleet/` | Pod 校验会话、权限和输入，再由 `72602-minipc` 上的服务校验并执行；Pod 没有云密钥 |
| 数据缺失、延迟 | 私有仓库 `services/uptime-traffic/`、`services/token-fleet/slb_observe.py` | `72602-minipc` 的 timer 和 systemd 服务写入快照 |
| 请求转发、跨机选路、压缩 | [Go 网关](../token-gateway/README.md)、[调度器](../token-gateway/cmd/traffic-slb/README.md) | ECS 与 minipc，按私有仓库 `services/token-fleet/README.md` 分机部署 |

面板不代理模型请求。关闭浏览器或重启面板不会停掉网关。`traffic-slb-observe@` 采集面板数据，`traffic-slb-feed@` 给生产调度器推送负载；排查页面时不要停推送。业务入口与执行节点可以不同，响应仍从原入口返回。

`observer.cjs` 每分钟查询两台权威 DNS，保留近一小时内存样本；实际配置来自主机的 AliDNS 快照。应答比例、DNS 权重、L7 请求占比是三个不同指标。`/traffic/lab/` 是浏览器本地模拟，`nav.js` 在 Kuma 导航栏添加入口。

## 多节点管理面

主入口 47（ay）通过 HAProxy 按精确 Token SNI 优先进入调度器。调度不可用时新连接退到本机压缩；本机压缩也不可用时走原 Web 透传。
页面只读实际线路状态，透传时不将该入口计入压缩池比较。「全部切回主入口」仍只调整 DNS。
主入口整机图表继续统计所有站点。

「自动 DNS 分流」显示主机调度器的实际开关、原因、等待恢复的节点和最近十次记录。
开启需要管理员确认、当前清单和版本匹配。开启期间手动发布会被拦截；点「手动接管」
停止后续自动操作，保留当前比例。紧急停止不依赖清单或旧版本号。手动暂停的节点
不会被调度器自动恢复。操作通过 `auto-dns.sock`，页面不持有云凭据。

手动模式下另有只读的后台试算。每轮权威 DNS 采样后读取相同版本的真实配置和负载，
不需要打开浏览器。等待分流比例稳定两个 TTL，且健康、20 分钟 P95 和连续 3 个
一分钟平均出站使用率（均至少 85%）满足条件后，模拟最多移动 5 个百分点。
接收端必须是有余量的活跃压缩入口；不自动恢复已暂停节点。每次模拟后观察 20 分钟，
始终用实际比例重新计算。配置变化、采样中断或进程重启会重新观察。试运行只在内存中
保留最近一次模拟方案，不调用 DNS 写入接口。手动调整仍需确认。

五个公网入口均已启用跨机 L7 请求级分流。主入口使用 HAProxy 精确 SNI，其余四台使用各自的 SNI 路由器。生产配比和入口模式以回读为准。新连接回退到直连时，已有连接仍保持原路径。

私有仓库 `services/token-secondary/control/fleet.json` 是节点清单。主机只读采集器生成 `nodes.json` 和 `status.json`，前者只含清单版本、稳定 ID、地址、服务模式、标称与规划带宽、DNS 登记状态。无记录 ID 的待接入节点只展示监控，不参与配比。清单变更后，旧草稿、确认框和节点写入口失效。47 是共享恢复入口，压缩或透传以开关实际状态为准，10 Mbps 只作应急标称值，规划按 3 Mbps 计算。

「压缩节点负载」仅比较正在接流量的压缩入口。负载取近一分钟平均网卡出站 / 规划带宽、当前双端较高并发 / 同步上限中的最大值。差距按百分点展示；网卡还计入内网流量。缺样或双端限额不一致时不报差距。判断持续偏载请结合下方 20 分钟 P95。

管理员在「管理节点」填写公网 IPv4 和带宽，得到稳定编号。待部署登记可撤销，只有完成独立身份核验并装入正式清单的节点才会开始采集。登记对接主机 `token-fleet-members.socket`，见私有仓库 `services/token-fleet/README.md`。服务不可用时原有监测和调权仍可用。

对已登记的专属节点点「环境预检」。主机需事先核准固定 SSH 别名、指纹、主机名、带宽、清单版本和安装包，浏览器只能传编号和版本。通过后十分钟内可点「一键部署」，确认后由 Minipc 队列安装双回源、证书、网关、采集器并验收。任务运行时面板每三秒回读，不重发安装。结果不明时保留现场，核对后只点「重新验收」。验收通过不代表已接生产；先按私有手册同步监控清单，再独立完成业务验证和 DNS 登记。已绑定且暂停的扩容节点可从 47 预览转入 1%，必须核对并确认才会发布。

「管理节点 → 设置别名」适用于主入口、压缩节点和待部署节点。别名保存在主机上，所有已登录的查看者刷新后都能看到已上线和监控中的节点别名。留空保存恢复编号。使用不重复的名称，最多 16 个字符，不能使用节点编号或 IP。显示名称与 SSH 别名无关，监测、并发和 DNS 请求仍使用原编号；编辑时可核对编号和 IP。

「预览暂停方案」会列出暂停前后的分流比例，保留 47 和其他已暂停节点的份额。仅向近一分钟和 20 分钟都健康、负载低于 80% 的节点分配，按权重线性估算分配后不超过 85%。确认修改前可随时撤销。确认后要等 DNS 缓存过期、已有连接结束，再由运维用 `retire.py` 生成移除清单。

在仓库根目录运行下列命令，直接用浏览器打开生成的 HTML。三节点预设 `10:40:50`，十节点预设均分。使用真实界面和模拟传输，CSP 禁止联网，登记、调权与并发只在页面内存中生效。演练文件不装入生产 ConfigMap。

```sh
node scripts/token-traffic/fleet-demo.cjs 3 > /tmp/opencode/traffic-3.html
node scripts/token-traffic/fleet-demo.cjs 10 > /tmp/opencode/traffic-10.html
node scripts/token-traffic/fleet-demo.cjs 3 --slb > /tmp/opencode/traffic-slb.html
CHROMIUM="$(command -v chromium)" node --test scripts/token-traffic/*.test.cjs
```

`--slb` 在生成时调用[请求级调度器](../token-gateway/cmd/traffic-slb/README.md)的离线计算模式，需要 Go 1.25+。页面的偏流演练展示串行、突发、忙闲不均、单机满载、带宽紧张、排空和总容量不足七种场景。每个新请求先比较并发和出站带宽压力，只有与最低压力相差不超过 10 个百分点的节点才参与权重分配。请求权重只在压缩池内生效，DNS 草稿不会改变演练结果。客户端的响应仍占用第一跳公网出口。

## 请求级负载均衡监测

`/traffic/#dispatch` 为只读监测，选择 5、15、20 或 60 分钟：

- 流量分布使用网关 `encoded` 的区间增量，展示已完成压缩上传的处理份额。它不含健康探针，也不包含小请求、未压缩请求或响应字节。整机出站含私网流量，当前 DNS 权重不是历史请求占比。缺失整个窗口或重启导致增量未知时不计算全池占比。
- 调度矩阵按入口行、执行节点列展示最终分配数和在途量。五行均为生产观测，包含显式经调度器的检查，不含绕过调度器的直连请求。调度器内部独立 `GET /health` 探针不增加分配数。矩阵为零并不表示没有公网流量。
- 排队与异常展示推送年龄、候选就绪数、排队、改派、调度拒绝、后端 503 和传输失败。改派计在原候选，最终分配只计一次。采集刚启动、进程重启或断采后按实际覆盖时长显示。

`GET /traffic/dispatch.json` 需要 Kuma 登录。主机侧 `traffic-slb-observe@<id>` 每十秒写入
`/run/uptime-traffic/slb-<id>.json`，只投影当前版本已登记节点。超过 35 秒、清单不符或内容异常时对应行不可用。
页面使用既有刷新开关，不能操作私网监听器或发布调度配置。

## 实时负载

`/traffic/#live` 按实际时间对齐 CPU、可用内存及网卡出入站速率，支持 5、15、60 分钟。页面默认每 60 秒刷新一次，顶部开关会记住本机偏好。每个入口独立采集，不用其他节点填补缺失值。单机页按需读取异常记录和并发配置。

`/traffic/nodes/<清单版本>/<节点 ID>/{load.json,incidents.json,limit}` 只允许已登记节点。服务端决定快照名和套接字；115、120 沿用原路径，新增 `e04` 等使用 `<id>-load.json`、`<id>-incidents.json` 和 `limit-<id>.sock`。所有 `/limit` 都需要管理员身份。仅 115 可显示原有的 Ingress 候选 ID。

`capacity.js` 取最近 20 分钟的出站、CPU、并发利用率 P95，以规划带宽试算。活跃节点采样缺失、异常、请求不足或上限未同步时不建议调权。单节点压力达到 85% 时，最多分摊 5 个百分点给低于 60% 的活跃压缩入口；不建议提高 47 的权重或恢复已暂停记录。结果不修改草稿，不触发写入。回源总容量、DNS 缓存和实际 HTTP 请求比例仍需独立评估。

- **47**：节点详情使用 `p47-load.json`、`p47-incidents.json`、`limit-p47.sock`。网关请求包含健康检查，切回透传后应以全站数据核对线路。`primary-load.json` 单独提供 HAProxy `web_https` 全站 443 TCP 连接数和默认回程。多个域名共用前端，不能据此计算 Sub2API 请求量或分流比例。
- **115**：接收量统计已获取并发槽的请求，包含健康检查、网页和模型接口，不记录 IP、请求头、内容和用户身份。转发失败为两端代理错误事件之和，不是去重后的请求数。并发拒绝 503、上游 5xx（仅回源侧计一次）、解压校验失败分别统计。回源采样缺失时合计显示未知。压缩节省率仅针对已压缩的上传正文。
- CPU、可用内存、Swap 和 eth0 吞吐量是整机指标。内存状态综合 `MemAvailable`、两个服务相对于其各自 cgroup 限额的占比和 10 秒内存等待（PSI）。占用达到 80% / 90% 或 PSI 达到 1% / 10% 时分别提示关注 / 紧张。提示只在面板显示。
- 网关重启或采样中断时不跨重置计算增量。超过 35 秒没有有效数据会标为不可用。TCP 连接数不等于模型并发数。

## 灰度异常记录

登录后打开 [异常记录](https://uptime.72602.space/traffic/#failures)，或在压缩节点页签顶部展开同名列表。按北京时间显示约 10 秒区间的结束时间，支持筛选两端转发错误、解压校验错误、并发拒绝、上游 5xx 或采样缺口。两端的错误可能对应同一请求，不能相加推算受影响的请求数；同期完成的压缩量也不能证明报错请求经过压缩。网关尚未单独计数入口编码中断、超时或客户端取消。

`GET /traffic/incidents.json` 向已登录会话返回固定数字字段，只有指定的 Kuma 管理员可见附加的 Ingress 候选信息。记录最多保留 24 小时，以实际覆盖时间为准；采集器重启时从 `/run` 恢复，主机重启后重新累计。过期快照标明仅供历史查看。采集缺失不作零次计算，记录不含请求内容、IP、凭据或错误原文。

`token-incident-reader.timer` 按异常区间结束前 10 秒匹配共享 Ingress 的 HTTP/1.1 POST 记录。回源转发失败只匹配 499，上游 5xx 只匹配 5xx，忽略 400。仅在同窗唯一、协议在白名单且 ID 是 32 位小写十六进制时显示「复制 ID」。仅入口异常、记录缺失或存在歧义时不分配 ID。候选不能确认请求走了 115，也不能证明是用户主动取消。暂无可核实的模型信息时标为未确认。

## 网关并发管理

`115 · 压缩` 页签显示请求并发与近一小时峰值（包括采样间的突发），管理员可选择 8–24 后确认。`GET/POST /traffic/limit` 仅接受通过 Kuma 验证且匹配主机管理员标识的会话；POST 额外检查同源和专用请求头。回源端通过 `limit.sock` 核对调用 UID 和配置版本，持久化后返回 202；115 使用已有的独立 mTLS 回程同步并回报实际版本。只有收到同步确认且两端采样相符才显示生效。配置冲突或回程长时间未确认时拒绝覆盖。调低不会断开已建立的请求，回退只需选择上一个值并核对同步结果。

## 鉴权

匿名打开面板会回到 `/dashboard` 登录；未认证的资源与 DNS 数据请求返回 401。导航脚本只向同源 `POST /traffic/session` 发送已有 Kuma 登录凭据。服务端经集群内 Kuma 的 `loginByToken` 校验成功后才签发独立的随机会话，不存储 Kuma 令牌。Cookie 使用 Secure、HttpOnly 和 SameSite=Strict，服务端会话仅驻留单副本内存，5 分钟失效；退出登录时请求撤销。不要给这些路由启用响应缓存、请求头或正文日志。

## 部署

多节点版本需要先配套升级主机清单、快照、预检、发布服务，详见私有仓库 `services/token-fleet/README.md`。清单缺失、版本不符或加载旧版发布服务时无法发布。发布页面本身不修改权重。

### 仅更新面板前端或 Node.js 后端

在 `72602-minipc` 的 `docs` 仓库根目录执行。这里用 `kubectl` 手工发布，推送 Git 或发布 `ops-docs` 不会更新面板。[traffic.yaml](../../manifests/uptimekuma/traffic.yaml) 固定 Pod 在该主机，复用 Kuma 镜像中的 Node.js 和 `socket.io-client`，以 UID `65532` 执行 `node /opt/traffic/observer.cjs`。代码来自只读挂载的同名 ConfigMap，不需要单独构建前端或镜像。新增运行时文件必须在 [kustomization.yaml](kustomization.yaml) 列出。

1. 确认环境、运行测试，核对差异。`kubectl diff` 返回 `1` 表示有差异，超过 `1` 是执行失败。记录与线上内容相符的旧提交以备回退。

```bash
test "$(hostname)" = 72602-minipc && test "$(kubectl config current-context)" = default || exit 1
kubectl -n monitor get deploy,svc uptime-traffic
node --test scripts/token-traffic/*.test.cjs
kubectl -n monitor diff -k scripts/token-traffic/
```

2. 确认只包含预期文件后发布。ConfigMap 名称固定，服务启动时把静态资源读入内存；更新后需要重启该 Deployment。仅在工作负载清单变化时另行核对并应用 `manifests/uptimekuma/traffic.yaml`。只有更改 `nav.js` 才需额外重启 `uptime-kuma` 以更新 `subPath` 挂载。不要重建 Kuma PVC。

```bash
kubectl -n monitor apply -k scripts/token-traffic/
kubectl -n monitor rollout restart deployment/uptime-traffic
kubectl -n monitor rollout status deployment/uptime-traffic --timeout=120s
```

3. 验证匿名访问和登录后功能。Pod 就绪只说明端口可连接；下面两项应依次为 `302` 和 `401`。登录 Kuma 后打开 `#live` 和 `#dispatch`，确认 `dns.json`、`dispatch.json` 返回 `200`、清单版本一致、矩阵数据新鲜。不要为验收页面提交写操作。

```bash
for path in /traffic/ /traffic/dispatch.json; do
  curl -sS --max-time 10 -o /dev/null -w "$path %{http_code}\n" "https://uptime.72602.space$path"
done
```

4. 回退代码时，从已验证旧提交的独立工作区重新生成并应用 ConfigMap，再重启、复验。单独 `rollout undo` 不能恢复同名 ConfigMap。若改了清单或导航，一并恢复对应版本。

### 故障定位

| 症状 | 先核对 |
|---|---|
| 页面仍是旧版 | `kubectl -n monitor diff -k scripts/token-traffic/`、Pod 启动时间、文件是否列入 Kustomize；导航另查 Kuma 的 `subPath` |
| 未登录 401，或登录后管理操作 403 | 前者是数据接口预期行为；后者检查会话、管理员身份和同源校验。重启会清空内存会话 |
| 个别矩阵行未知 | `systemctl status traffic-slb-observe@47.service`（替换为对应 ID），核对 `slb-47.json` 时间与清单版本。缺样不等于零请求 |
| 读数正常但无法管理 | 检查对应主机 socket 和管理员授权。只读目录仍允许连接已有 socket；不要改为可写挂载。遇到 409 重新读取清单与现值 |
| 面板正常而业务失败 | 转查入口 TLS、调度器、执行网关和双回源，按私有手册操作。面板重启不会修复转发链路 |

### 主机数据与管理接口

`uptime-traffic-alidns-snapshot.timer` 每两分钟生成 `/run/uptime-traffic/status.json`。部署前先按私有运维仓库 `services/uptime-traffic/README.md` 启用采集器。Pod 只读挂载专用目录，不要把凭据、日志或控制套接字放入该目录。`configuration.cjs` 仅允许已知字段进入页面；快照缺失、超过 6 分钟、错误或比例不一致时展示未知状态，不会触发任何调权。

配比预检通过 `/run/token-secondary-control/control.sock` 与主机校验器通信。`POST /traffic/preview` 需要有效会话、同源请求和专用请求头，只允许传入 `fleet`（清单版本）、`expected`（当前配比）和 `target`（拟定配比）。每组必须包含所有已登记 DNS 节点的整数权重，合计 100，47 至少为 1。配置冲突返回 409；预检不写入，也不排队。旧 `POST /traffic/apply` 始终返回 423。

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

登录[调整分流](https://uptime.72602.space/traffic/#allocation-control)核对当前云端配置。按已登记节点调整目标，47 取余且至少保留 1%。点击「暂停」只将对应节点的目标设为 0，点击「重置」还原云端值。以云端回读为准，不要套用离线演练的示例比例。

管理员点击「应用配比」会先预检，核对当前值和目标值后确认。`POST /traffic/rollout` 在预检字段外还要提供一次性操作 ID。主机端核对每条记录的身份、47 和拟增权节点的健康状态，逐步回读。只有云端回读与目标相符才显示成功。快照刷新前仍可按新值手动发起回退。部分写入失败时，只有中间状态可归因于本次操作、恢复接收方健康且发布锁允许时才尝试恢复原配比。若配置冲突或响应不明，先检查云端配置，不能盲目重发。

全部回退先确认 47 健康、容量足够且启用，再将其权重恢复到 100、暂停其他入口，核对云端、权威及公共 DNS。面板不可用时可在阿里云控制台按同样顺序执行。不要关闭加权；保留压缩网关服务直至缓存和长连接排空。
