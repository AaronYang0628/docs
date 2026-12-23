+++
title = "UptimeKuma"
+++

### Web Page
[<i class="fa-solid fa-link"></i> uptime-kuma (https://uptime.72602.space)](https://uptime.72602.space)

## Token Traffic：架构与接手

Token Traffic 网关、调度、面板、采集和 Traffic ConfigMap 均由私有
[RillMesh 仓库](https://github.com/AaronYang0628/rillmesh)维护。本页记录 Kuma
安装与共享集成边界；Token Traffic 操作请从该仓库的 `scripts/token-traffic/` 查找入口。
只调整外观时，按 [UI 交接指南](https://github.com/AaronYang0628/rillmesh/blob/main/docs/ui-handoff.md)
在 RillMesh 的 `scripts/token-traffic/` 中离线预览，保留现有功能。

Kuma 工作负载、共享 Ingress 和 PVC 仍由 docs 仓库 `manifests/uptimekuma/` 管理。
RillMesh 负责 Token Traffic 相关逻辑及其集成资源。

RillMesh 面板通过独立入口
[https://rillmesh.72602.space/](https://rillmesh.72602.space/) 提供。Kuma 中保留
`/traffic/` 作为登录交接入口；未登录访问独立面板时会跳转至 Kuma 完成登录，再返回独立域名。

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

首装前按私有 RillMesh 仓库 `scripts/token-traffic/` 中的面板安装说明准备 Traffic。
随后确认导航配置已存在，再部署 Kuma：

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
保留为指向 `uptime-traffic:8080` 的登录交接入口。`nav.js` 通过 `subPath` 挂载，只有它变更时才需要额外重启 Kuma。

### 单独更新 Token Traffic 面板

面板与其集成由私有 RillMesh 仓库负责，更新时按 `scripts/token-traffic/` 中的说明操作。
Kuma 的 Service、Ingress、PVC 和主工作负载仍按 `manifests/uptimekuma/` 管理。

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
