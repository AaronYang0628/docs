+++
title = "UptimeKuma"
+++

### Web Page
[<i class="fa-solid fa-link"></i> uptime-kuma (https://uptime.72602.space)](https://uptime.72602.space)

## Token Traffic：架构与接手

Token Traffic 网关、调度、面板、采集和 Traffic ConfigMap 均由私有
[RillMesh 仓库](https://github.com/AaronYang0628/rillmesh)维护。本手册只记录 Kuma
安装和共享集成边界。RillMesh 的本地工作目录为 `~/Ops/rillmesh`；从 docs 仓库根目录操作时，
使用 `$HOME/Ops/rillmesh`。

在 `72602-minipc` 的 docs 根目录查看项目总览、CLI 和各自负责的组件：

- `$HOME/Ops/rillmesh/README.md`：项目入口与维护概览。
- `$HOME/Ops/rillmesh/docs/cli.md`：支持的操作和执行方式。
- `$HOME/Ops/rillmesh/scripts/token-traffic/README.md`：Traffic 面板与 ConfigMap 生成。
- `$HOME/Ops/rillmesh/services/token-fleet/README.md`：Token 网关与调度运维。
- `"$HOME/Ops/rillmesh/rillmesh" status --json`：只读状态检查；退出码 `0` 表示检查完整，`3` 表示部分检查，均不构成服务健康证明。按 CLI 文档解释结果。

Kuma 工作负载、共享 Ingress 和 PVC 仍由 docs 仓库 `manifests/uptimekuma/` 管理。
RillMesh 仓库负责生成 Traffic ConfigMap 及 `traffic.yaml`。Kuma 的 `nav.js` 从该
ConfigMap 挂载，因此更新导航脚本后需按 RillMesh 文档刷新 Kuma；普通面板更新
只重启 Traffic。不要停止主机采集器，生产调度依赖其数据。

RillMesh 面板现通过独立 Ingress 提供
[https://rillmesh.72602.space/](https://rillmesh.72602.space/)。根路径及
`/dispatch.json`、`/release.json` 需要认证；未登录时从旧 Kuma 的同源
`/traffic/` 入口进入登录，完成一次交接后返回独立域名。旧 `/traffic/`
入口与 Kuma `nav.js` 保留。独立 Ingress 清单
`manifests/uptimekuma/rillmesh-ingress.yaml` 和面板服务由私有
[RillMesh 仓库](https://github.com/AaronYang0628/rillmesh)维护。

### 🚀Installation

{{< tabs groupid="environment" title="Environment" >}}
{{< tab title="72602" >}}
{{< tabs groupid="install-method-72602" title="Install By" >}}
{{% tab title="Manifests" %}}
{{% include "/Installation/SNIPPET/_manifests_preliminary.md" %}}

以下命令从 `72602-minipc` 的 docs 仓库根目录执行。集群 context 为 `default`，
Kuma 位于 `monitor` namespace，由人工 `kubectl` 管理。Kuma 使用 `2Gi` `local-path`、
`ReadWriteOnce` PVC 保存 `/app/data`，副本策略为 `Recreate`。部署资源由
`manifests/uptimekuma/` 管理。

<p> <b>1.prepare</b> 集群与 PVC </p>

首次部署才创建 namespace 和 PVC。已有实例或升级时跳过本步骤。

```bash
test "$(kubectl config current-context)" = default
kubectl get nodes
kubectl create namespace monitor --dry-run=client -o yaml | kubectl apply -f -
kubectl apply -f manifests/uptimekuma/pvc.yaml
```

`WaitForFirstConsumer` 存储类可能要等 Pod 调度后 PVC 才会绑定。

<p> <b>2.apply</b> Traffic 集成与 Kuma </p>

首装前先在 `~/Ops/rillmesh` 按 `scripts/token-traffic/README.md` 的「首次安装面板」步骤
安装 Traffic。随后回到 docs 根目录，确认导航配置已存在，再部署 Kuma：

```bash
kubectl -n monitor get configmap uptime-traffic || exit 1
kubectl apply -f manifests/uptimekuma/service.yaml -f manifests/uptimekuma/ingress.yaml
kubectl apply -f manifests/uptimekuma/deploy.yaml
kubectl -n monitor rollout status deployment/uptime-kuma --timeout=300s
kubectl -n monitor get pvc uptime-kuma-pvc
```

PVC 为 `Bound` 后打开 Kuma 页面完成首次账号设置。已有数据库时保留现有账号。

<p> <b>3.upgrade</b> 停机备份后更新 Kuma </p>

升级或更换 Kuma 镜像前，按[停机备份与回滚步骤]({{% relref "/Buckup/uptimekuma" %}})
停止 Kuma 并备份整个 `/app/data`。从 docs 根目录按清单预拉 Kuma 镜像：

```bash
image=$(kubectl -n monitor apply --dry-run=client -f manifests/uptimekuma/deploy.yaml \
  -o jsonpath='{.spec.template.spec.containers[0].image}')
sudo k3s crictl --timeout 450s pull "$image"
```

备份完成且 Kuma 已停止后，只应用 Kuma Deployment 并等待数据库迁移完成：

```bash
kubectl apply -f manifests/uptimekuma/deploy.yaml
kubectl -n monitor rollout status deployment/uptime-kuma --timeout=300s
```

不要在 Kuma 升级中重新应用 RillMesh 的 Traffic 资源，也不要重复 apply PVC。若需更新
Traffic，单独遵循 RillMesh 面板手册；不得因 Kuma 升级停止采集器。若迁移失败，不要
用旧版镜像打开已迁移数据库。回退 v1 前，先从备份页恢复匹配的 v1 数据，再部署旧版镜像。

<p> <b>4.verify</b> Kuma 部署与入口 </p>

```bash
kubectl -n monitor get deployment,svc,endpointslice,ingress,pvc,certificate
kubectl -n monitor exec deployment/uptime-kuma -c uptime-kuma -- node -p 'require("./package.json").version'
curl -sS -o /dev/null -w '%{http_code}\n' https://uptime.72602.space/
```

共享 Ingress 使用 `nginx` 和 `lets-encrypt`；`/` 路由到 `uptime-kuma:3001`，`/traffic`
路由到 `uptime-traffic:8080`。`nav.js` 依赖 Traffic ConfigMap；如更新该文件，
按 RillMesh 文档完成相应 Kuma 导航刷新。

### 单独更新 Token Traffic 面板

面板、Traffic ConfigMap 和 `traffic.yaml` 由 RillMesh 负责。切换到 `~/Ops/rillmesh`，
按 `scripts/token-traffic/README.md` 的面板更新步骤执行。
Kuma 的 Service、Ingress、PVC 和主工作负载仍按 `manifests/uptimekuma/` 管理。Traffic
更新应独立于 Kuma 升级；仅当 `nav.js` 发生变化时，才按项目说明刷新 Kuma 导航。

状态检查入口：

```bash
"$HOME/Ops/rillmesh/rillmesh" status --json
```

该命令只读；退出码 `0` 表示检查完整，`3` 表示部分检查。检查完整不等于网关或面板健康，
具体字段和处理步骤以 `$HOME/Ops/rillmesh/docs/cli.md` 为准。不要停止采集器。

### ZJLAB Tunnel Push Monitors

ZJLAB tunnel 监控在 Kuma UI 中配置为 Push monitor。Push URL 属于凭据，只能保存在获准的
私有配置中，不要放入 docs 仓库或普通日志。具体隧道检查器、配置和回滚由其私有运维资料
维护。Kuma 负责保存监控项并显示心跳；不可从 Kuma Pod 直接探测仅监听 relay loopback
的隧道端口。

### ZJLAB Relay HTTP Monitors

ZJLAB relay 通过业务 HTTP 路径监控，不能从 Kuma 访问其私有 loopback listener。现有监控
按已批准的路径、预期状态码与通知策略在 Kuma UI 中维护；检查器配置和回滚归对应私有
运维资料所有。不要在本页复制凭据或 relay 实现细节。

{{% /tab %}}
{{< /tabs >}}
{{< /tab >}}
{{< /tabs >}}
