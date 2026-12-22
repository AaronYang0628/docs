+++
title = "UptimeKuma"
+++

### Web Page
[<i class="fa-solid fa-link"></i> uptime-kuma (https://uptime.72602.space)](https://uptime.72602.space)


## Token Traffic：架构与接手

**业务请求**发往 `token.72602.space`。DNS 先选一个公网入口，再由该入口的 Go 调度器按请求选择本机或私网对端的压缩网关，经配对的回源服务访问业务 Ingress。响应仍从原入口返回。关闭面板不会中断调度。

**管理页面**有独立的 Node.js 后端。`uptime.72602.space` 的 Ingress 将 `/` 转到 `uptime-kuma:3001`，将 `/traffic` 转到 `uptime-traffic:8080`。后者是 `monitor` 中的单副本 Deployment，固定运行在 `72602-minipc`，复用 Kuma 镜像中的 Node.js 和 `socket.io-client`，实际启动命令为 `node /opt/traffic/observer.cjs`。它向 Kuma 验证登录，不挂载 Kuma 数据卷。

| 要维护的部分 | 仓库与入口 |
|---|---|
| 面板、认证和 API | `docs/scripts/token-traffic/README.md`；`observe.html` 是生产页面，`observer.cjs` 提供静态资源和 API，`auth.cjs` 校验会话，`control.cjs` 调用主机服务 |
| k3s 部署 | `docs/scripts/token-traffic/kustomization.yaml` 生成同名 ConfigMap；`docs/manifests/uptimekuma/` 中的 `traffic.yaml` 定义 Deployment 和 Service，`ingress.yaml` 定义路径 |
| 业务网关与调度器 | `docs/scripts/token-gateway/README.md` 说明 Go 组件；`ops-private/services/token-fleet/README.md` 记录 systemd 部署、回源与分机回退。47 使用共享 HAProxy，115 保持实验域名隔离 |
| 采集与管理 | `ops-private/services/uptime-traffic/` 负责 AliDNS 快照；`services/token-fleet/` 和 `services/token-secondary/control/` 负责节点、调度观测和受限控制 |

Pod 只读挂载两个主机目录：从 `/run/uptime-traffic/` 读取快照，通过 `/run/token-secondary-control/` 下的 Unix socket 请求主机执行已授权操作。Pod 不持有云凭据。矩阵缺数据先查 `traffic-slb-observe@`，不要停止给生产调度器推送负载的 `traffic-slb-feed@`。

只改面板请直接看[单独更新 Token Traffic 面板](#单独更新-token-traffic-面板)。推送 Git 和发布 Hugo 站点都不会自动更新面板。

[Token 入口监测（需通过 Kuma 鉴权）](https://uptime.72602.space/traffic/) · [浏览器本地模拟（需通过 Kuma 鉴权）](https://uptime.72602.space/traffic/lab/)

### 🚀Installation

{{< tabs groupid="environment" title="Environment" >}}
{{< tab title="72602" >}}
{{< tabs groupid="install-method-72602" title="Install By" >}}
{{% tab title="Manifests" %}}
{{% include "/Installation/SNIPPET/_manifests_preliminary.md" %}}

在 `72602-minipc` 的仓库根目录执行。集群 context 为 `default`，资源位于
`monitor` namespace，由人工 `kubectl` 管理，不经过 Argo CD。Kuma 使用
`2Gi` `local-path`、`ReadWriteOnce` PVC 保存 `/app/data`，副本策略为
`Recreate`，避免 SQLite 同时有多个写入者。当前清单固定使用
`2.5.13` 镜像 digest。

<p> <b>1.prepare</b> 集群和仓库 </p>

```bash
test "$(kubectl config current-context)" = default
kubectl get nodes
```

首次部署才创建 namespace 和 PVC。`local-path` 使用
`WaitForFirstConsumer` 时，PVC 要等到有 Pod 调度后才会绑定；部署应用后再检查
`Bound`。已有实例（包括升级）跳过本步骤，绝不可重新创建或替换 PVC。

```bash
kubectl create namespace monitor --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f manifests/uptimekuma/pvc.yaml
```

创建 `uptime-traffic` Pod 前，先在 `72602-minipc` 按私有运维说明
`/home/aaron/Ops/ops-private/services/uptime-traffic/README.md` 链接并启用主机快照 timer。
首次配置或新主机部署时，链接私有仓库中的 unit 并启用 timer：

```bash
base=/home/aaron/Ops/ops-private/services/uptime-traffic
sudo systemd-analyze verify "$base/uptime-traffic-alidns-snapshot.service" \
  "$base/uptime-traffic-alidns-snapshot.timer"
sudo systemctl link "$base/uptime-traffic-alidns-snapshot.service"
sudo systemctl link "$base/uptime-traffic-alidns-snapshot.timer"
sudo systemctl daemon-reload
sudo systemctl start uptime-traffic-alidns-snapshot.service
sudo systemctl enable --now uptime-traffic-alidns-snapshot.timer
```

每次部署 Pod 前确认 timer 正在运行且快照文件已生成，再应用 `traffic.yaml`：

```bash
sudo systemctl is-active uptime-traffic-alidns-snapshot.timer
test -s /run/uptime-traffic/status.json
sudo systemctl list-timers uptime-traffic-alidns-snapshot.timer
sudo systemctl show uptime-traffic-alidns-snapshot.service -p Result -p ExecMainStatus
cat /run/uptime-traffic/status.json
```

快照只读挂载 `/run/uptime-traffic` 专用目录，必须使用 `Directory` hostPath 并以只读方式挂载整个目录；
不能将 `status.json` 用 `subPath` 单独挂入。Pod 不接收 AliDNS 凭据，目录中不得放入凭据、
日志或套接字。

配比预检使用独立的主机 Unix socket。应用 `traffic.yaml` 前，在 `72602-minipc`
以 root 所有权安装并启用 socket unit；observer Pod 只读挂载专用目录。先验证 unit，
再安装、启用，最后检查 socket 的 ACL：

```bash
base=/home/aaron/Ops/ops-private/services/token-secondary/control
sudo systemd-analyze verify "$base/token-secondary-control.socket" \
  "$base/token-secondary-control.service"
sudo install -o root -g root -m 0644 \
  "$base/token-secondary-control.socket" \
  "$base/token-secondary-control.service" /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now token-secondary-control.socket
systemctl is-active token-secondary-control.socket
getfacl -n /run/token-secondary-control/control.sock
```

Socket 位于 `/run/token-secondary-control/control.sock`，由 root 持有，ACL 仅授予
UID `65532` 读写；服务端还以 `SO_PEERCRED` 再次限制为 UID `65532`。目录和 socket
不得与 DNS 快照目录混用。确认 `traffic.yaml` 将该目录以只读方式挂载到 observer 后，
再部署工作负载；验证 Pod 内 `/run/token-secondary-control` 为只读挂载，并通过受限接口检查
预检。撤回时先恢复不挂载控制 socket 的观察服务并确认正常，再禁用 socket、停止 service，
删除两个 unit 并执行 `daemon-reload`。

<p> <b>2.apply</b> 配置与工作负载</p>

先生成供观察服务和 Kuma 导航栏共同使用的 ConfigMap，再创建引用它的工作负载；
首次部署按以下顺序执行。`traffic.yaml` 同时创建观察服务的 Deployment 和 Service。

```bash
kubectl -n monitor apply -k scripts/token-traffic/
kubectl apply -f manifests/uptimekuma/traffic.yaml
kubectl apply -f manifests/uptimekuma/service.yaml -f manifests/uptimekuma/ingress.yaml
kubectl apply -f manifests/uptimekuma/deploy.yaml
kubectl -n monitor rollout status deployment/uptime-traffic --timeout=120s
kubectl -n monitor rollout status deployment/uptime-kuma --timeout=300s
kubectl -n monitor get pvc uptime-kuma-pvc
```

PVC 状态为 `Bound` 后，打开 Kuma 页面完成首次账号设置。已有数据库则保留现有账号；
本次从 `1.23.17` 升级到 `2.5.13` 后，原 PVC 和已启用的一个账号均保留。

<p> <b>3.upgrade</b> 先预拉镜像并停机备份 </p>

升级或更换 Kuma 镜像前，先在 `72602-minipc` 预拉清单所固定的镜像，再按
[停机备份与回滚步骤]({{% relref "/Buckup/uptimekuma" %}})停止 Kuma 并备份整个
`/app/data`。备份验证完成后再应用清单；不要在升级期间重复 apply PVC。

```bash
image=$(kubectl -n monitor apply --dry-run=client -f manifests/uptimekuma/deploy.yaml \
  -o jsonpath='{.spec.template.spec.containers[0].image}')
sudo k3s crictl --timeout 450s pull "$image"
```

备份完成且 Kuma 已停止后，依次更新配置、观察服务、入口资源和 Kuma。等待迁移完成；
若 rollout 超时，不要强行重启或用旧版镜像打开已迁移的数据库。回退到 v1 时，必须先
按备份页将匹配的 v1 备份恢复到 PVC，再部署对应的旧版镜像。

```bash
kubectl -n monitor apply -k scripts/token-traffic/
kubectl apply -f manifests/uptimekuma/traffic.yaml
kubectl apply -f manifests/uptimekuma/service.yaml -f manifests/uptimekuma/ingress.yaml
kubectl apply -f manifests/uptimekuma/deploy.yaml
kubectl -n monitor rollout status deployment/uptime-traffic --timeout=120s
kubectl -n monitor rollout status deployment/uptime-kuma --timeout=300s
```

<p> <b>4.verify</b> 部署和入口 </p>

```bash
kubectl -n monitor get deployment,svc,endpointslice,ingress,pvc,certificate
kubectl -n monitor exec deployment/uptime-kuma -c uptime-kuma -- node -p 'require("./package.json").version'
for path in /traffic/ /traffic/lab/ /traffic/observe.js /traffic/dns.json; do
  curl -sS -o /dev/null -w "$path %{http_code}\n" "https://uptime.72602.space$path"
done
```

Ingress 使用 `nginx`，由 `lets-encrypt` 签发 TLS：`/` 路由到 `uptime-kuma:3001`，`/traffic`
路由到 `uptime-traffic:8080`。观察服务没有挂载 Kuma 数据卷。首次部署先在 Kuma 完成账号设置。
上面的匿名请求应依次返回 `302`、`302`、`401`、`401`：页面引导至 `/dashboard` 登录，
脚本、样式与 `dns.json` 在未认证时均不返回内容。导航脚本调用同源 `POST /traffic/session`；
服务端通过 Kuma `loginByToken` 验证现有登录，成功后签发 5 分钟的独立会话。
会话仅保存在观察服务内存，重启后需要重新验证。不要记录请求头、会话 Cookie 或令牌。
随后在已登录 Kuma 的浏览器中检查 `/traffic/` 和 `/traffic/lab/` 均可正常使用。
主机 timer 每两分钟只读采集 AliDNS 配置；Node.js 后端另每分钟查询两台权威 DNS 并保留一小时样本。
快照缺失、报错或超过 6 分钟时显示未知。DNS 样本与配置都不是实际请求量。
当前 Traffic 管理面已在 72602 生产使用。节点列表由节点注册表投影动态生成，
可显示 3–10 个节点；没有 DNS 身份、尚待接入的节点只显示监控，不进入调权发布。
DNS 配置及权重以 AliDNS 云端回读为准，缓存可能延迟反映变更。
`/traffic/lab/` 是浏览器本地模拟，不写 DNS，也不对公网入口执行隔离演练。

`/traffic/#live` 展示注册表中节点的入口状态和分流信息。`47.110.67.161`、
`115.29.224.174`、`120.55.74.105`、e04（`101.37.21.9`）与 e05
（`121.41.120.210`）五台压缩入口均已纳入管理并已有默认线路 A 记录。当前 DNS
权重各为 `20`、TTL 为 `600`，自动 DNS 分流关闭；实际云端状态以 AliDNS 回读为准。
各入口分别管理并发限制和监控；节点已存在，勿重复新建。47 是独立网关，
回源并发上限为 `24`。L7 相对权重当前均为 `1`，不表示全部业务请求会均分。
面板分别展示各网关的代理错误、并发拒绝 `503`、上游 HTTP `5xx` 和解压校验错误；
重启后重计，回源样本缺失显示未知。

Traffic 页面同时提供 47 独立网关监控、异常查看与并发管理；全站 HAProxy 统计在 47 节点详情内单独分组展示。
47 通过共享 HAProxy 的精确 Token SNI 规则将新连接交给调度器，HAProxy 重载后仍然生效。
调度不健康时先退回本机压缩路径，只有 47 还可由原 Web 透传路径兜底；
恢复健康后重新启用调度。面板只读线路状态，透传时不把 47 计入压缩池负载比较。
页面的 20 分钟容量试算是只读参考，不会自动调度。

自动 DNS 分流开关默认关闭；仅当主机侧 `auto-dns.sock` 就绪后才可启用。
操作前先手动接管，再手动调整权重；试运行只验证流程，不执行 DNS 改权。
主机调度器仅恢复被自动暂停的节点，不执行其他权重调整。
DNS 配置及权重以 AliDNS 云端回读为准，缓存可能延迟反映变更。

五台公网入口均已启用请求级调度，每个入口都可把请求交给本机或其他四台节点处理。
入口在新建公网 TLS 连接时选择线路，已有连接沿用原路径。调度器须具备有效公信 TLS、就绪且已启用，否则新连接退回本机压缩路径。
已提交的请求不会因切换重放。DNS 与请求级调度分别管理，不能根据 DNS 权重推断请求接管比例。

杭州 VPC 十组节点对均直连，二十个方向各有独立 `/32` 路由。私网 TCP `23445` 使用 TLS 1.3 mTLS，拒绝无证书连接。
五台入口均已完成公网定向跨机、新连接直连回退及重新启用验证。上线前的隔离验收包括 `e05`
定向到 `115` 的真实模型 SSE、WebSocket `101` 和 Ping/Pong；这些结果不代表所有模型或业务流量。
不得对公网入口做隔离演练或主动中断推送。

请求级负载只读面板位于 `/traffic/#dispatch`，管理员和已登录查看者均可查看；只读数据接口为 `/traffic/dispatch.json`。
面板按 `5`、`15`、`20`、`60` 分钟窗口展示流量分布，比例仅按已完成的压缩上传统计，不含健康探针，不代表全部用户请求，也不表示所有业务量均分。
矩阵按入口为行、执行节点为列，显示分配次数和在途请求；所有行均为生产观测，包括显式请求。矩阵比例不代表全部用户请求，DNS 权重也不代表业务分配比例。
「排队与异常」单独统计排队、改派、拒绝和失败。`72602-minipc` 上的 `traffic-slb-observe@<节点>.service`
每 `10` 秒写入数字快照，快照 `35` 秒后过期；缺失数据显示为未知，不按零处理。重启后按实际覆盖时长计数。

手动调权入口位于 `/traffic/#allocation-control`。47 自动取余且至少保留 `1%`；其他节点目标权重
设为 `0%` 表示暂停该入口。预检与草稿绑定节点清单版本；节点注册表清单版本变化时，旧草稿和
预检结果立即失效，必须按当前清单重新准备和预检。发布由管理员手动确认，并完整匹配固定的
AliDNS 身份及当前权重；执行后逐步回读云端结果核验，不能用页面缓存判断完成。
若手动调权前预期值与 AliDNS 当前值冲突，先重新回读确认后再准备和预检。
若发布部分失败，仅当失败可归因、恢复接收流量的节点健康且门禁允许时，才尝试恢复原配比。
全退到 47 属于人工应急操作，不作为自动恢复路径。
旧 `/traffic/apply` 保持锁定并返回 `423`，不能用于写入。

若需在 AliDNS 控制台人工应急全退到 47，先确认 47 健康、记录已启用且具备承接流量的足够容量，
再按需暂停其他入口，并保持服务运行以排空连接。不要关闭加权。

`/traffic/rollout` 仅供经 Kuma 登录并匹配本地 operator pin 的管理员使用，主机写入由
`token-secondary-rollout.socket` 控制；界面状态依据控制服务实时回读。管理员可运行
`sudo /usr/local/sbin/token-dns-setup --verify` 只读检查，或用 `--lock` 锁定发布而不改变 DNS。
自动 DNS 分流开关保持关闭，只有确认 `auto-dns.sock` 就绪后才可启用。`/traffic/preview`
仅预检；试运行和浏览器模拟器均不写 DNS。启用管理前先手动接管，再由管理员手动调整权重；
主机调度器只恢复自动暂停节点。
升级时 Kuma 数据库中的监控项和通知配置原为 0，需在 UI 中按需配置。

### 单独更新 Token Traffic 面板

在 `72602-minipc` 的 `docs` 仓库根目录执行。仅更新前端或 Node.js 代码时，先核对差异并保存旧版 ConfigMap 的数据。`diff` 返回 `1` 表示有差异，超过 `1` 时先排查错误。

```bash
test "$(hostname)" = 72602-minipc && test "$(kubectl config current-context)" = default || exit 1
node --test scripts/token-traffic/*.test.cjs
kubectl -n monitor diff -k scripts/token-traffic/
```

确认变更后在同一终端保留回退文件路径。固定名称的 ConfigMap 更新后需要重启观察服务，因为页面和后端代码在启动时加载。

```bash
backup=$(mktemp /tmp/opencode/uptime-traffic.XXXXXXXX.json)
kubectl -n monitor get configmap uptime-traffic -o json |
  python3 -c 'import json,sys; d=json.load(sys.stdin); print(json.dumps(dict(apiVersion="v1",kind="ConfigMap",metadata=dict(name="uptime-traffic"),data=d["data"])))' > "$backup"
test -s "$backup" || exit 1
echo "$backup"
kubectl -n monitor apply -k scripts/token-traffic/
kubectl -n monitor rollout restart deployment/uptime-traffic
kubectl -n monitor rollout status deployment/uptime-traffic --timeout=120s
```

验证观察服务已就绪，并检查匿名面板与数据接口仍受保护：

```bash
kubectl -n monitor get deployment/uptime-traffic service/uptime-traffic
for path in /traffic/ /traffic/dispatch.json; do
  curl -sS -o /dev/null -w "$path %{http_code}\n" "https://uptime.72602.space$path"
done
```

未登录时 `/traffic/` 应返回 `302`，`/traffic/dispatch.json` 应返回 `401`。登录后打开 `/traffic/#dispatch`，确认 `dispatch.json` 返回 `200`、五行数据新鲜。若接口意外匿名返回数据，先将观察服务缩容为零以关闭 Traffic 路由后端，Kuma 主站仍可用：

```bash
kubectl -n monitor scale deployment/uptime-traffic --replicas=0
```

修复后恢复单副本并重做匿名与登录验证。若更新后面板异常，将保存的 ConfigMap 恢复并重启观察服务：

```bash
kubectl -n monitor apply -f "$backup"
kubectl -n monitor scale deployment/uptime-traffic --replicas=1
kubectl -n monitor rollout restart deployment/uptime-traffic
kubectl -n monitor rollout status deployment/uptime-traffic --timeout=120s
```

`nav.js` 通过 `subPath` 挂载到 Kuma；只有该导航脚本有变更时，再单独重启 `uptime-kuma` 使导航更新生效。

```bash
kubectl -n monitor rollout restart deployment/uptime-kuma
kubectl -n monitor rollout status deployment/uptime-kuma --timeout=300s
```

撤除面板时，先恢复只含 Kuma `/` 路由的 Ingress，并从 Kuma Deployment 移除导航挂载及 `dashboard-link` init container，再删除观察服务、Service 和 ConfigMap。保留主机采集器：生产调度推送也依赖 AliDNS 快照，快照失效会使执行节点被撤出。

{{% /tab %}}
{{< /tabs >}}
{{< /tab >}}
{{< /tabs >}}

### ZJLAB Tunnel Push Monitors

The database had zero monitors at the v2 upgrade. Create these monitors and
replace their generated Push URLs in the private ECS check configuration
before expecting tunnel heartbeats. Do not reuse or publish previous Push URLs.

ZJLAB's `primary` and `backup` tunnel listeners are loopback-only on the
relay. Uptime Kuma cannot reach them directly from the Kubernetes Pod, so do
not create TCP monitors that target those private listeners. Use one Push
monitor per tunnel instead.

Create these monitors in the Uptime Kuma UI:

| Field | `ZJLAB primary` | `ZJLAB backup` |
| --- | --- | --- |
| Monitor type | `Push` | `Push` |
| Heartbeat interval | Match the ECS check-only monitor interval | Match the ECS check-only monitor interval |
| Monitor timeout | Longer than one normal check interval and its network timeout | Longer than one normal check interval and its network timeout |
| Notifications | Configure the approved policy in this instance | Configure the approved policy in this instance |

Save each monitor and keep its generated Push URL secret. Store the URLs only
in the private SOPS inventory used by the ECS check-only monitor. The monitor
must send `status=up` after a successful tunnel check and `status=down` with a
fixed reason after a failed check. Do not put Push URLs in this repository,
tunnel unit files, public pages, or ordinary logs.

After the Push monitors are created:

1. Pause the old TCP monitors for the private ZJLAB listeners. They cannot
   reach relay loopback addresses from the Kuma Pod and will remain in timeout.
2. Add the two Push URLs to the ECS monitor's secret-backed configuration.
3. Send one controlled heartbeat for each label and confirm both monitors show
   `Up` with a recent heartbeat.
4. Confirm a failed check changes only the matching monitor to `Down`, then
   restore the heartbeat and confirm it returns to `Up`.

The private inventory owns the exact check interval, Push URLs, monitor unit,
and rollback procedure. The public runbook intentionally omits those values.

### ZJLAB Relay HTTP Monitors

The two important ZJLAB `dev` relay Deployments are monitored through their
public business paths. Do not target their ECS loopback listeners from Kuma;
those listeners are intentionally private.

Create these monitors in the Uptime Kuma UI and configure the approved
notification policy in this instance:

| Name | Type | URL | Accepted status code |
|---|---|---|---|
| `ZJLAB MaaS Relay` | HTTP(s) | `https://llm.72602.space/` | `404` |
| `ZJLAB NewAPI Relay` | HTTP(s) | `https://newapi.zjlab.72602.space/v1/models` | `401` |

Use a 60-second interval, 15-second timeout, and three retries. The NewAPI
probe is deliberately unauthenticated, so `401` is the expected healthy
response. Accept only the exact status listed for each monitor; `502`, timeout,
TLS failure, or another status must remain a failure.

The completed ECS integration maps listener `10023` to the ZJLAB `primary`
check and listener `10024` to `backup`. These are independent of the 72602
public tunnel listeners `10021` and `10022`. The ECS checker sends `up` after a
healthy check and `down` with a fixed reason after a failed check. Push request
failures are best-effort and do not alter checker judgment, DingTalk debounce,
or tunnel lifecycle. Existing query parameters are preserved without adding a
second `?`.

Verification recorded healthy dry-run and service results for both labels over
more than two complete 60-second cycles. Monitoring rollback restores the
root-only ECS backup and encrypted private inventory backup, then restarts only
the ZJLAB healthcheck service.
