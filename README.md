
### Repo Info
Vists Ay's DEV docs -> https://aaronyang0628.github.io/docs/

### Token 网关与 Traffic 管理面（72602）

- [接手指南：架构、部署、验证和回滚](scripts/token-traffic/README.md) · [线上面板](https://uptime.72602.space/traffic/) · [安装手册](content/Installation/Monitor/UptimeKuma/_index.md)
- `uptime.72602.space/traffic/` 是独立的 Node.js 服务，运行在 k3s `monitor/uptime-traffic`，借用 Kuma 登录。前后端由 Kustomize 打包为 ConfigMap，手动部署。
- `token.72602.space` 是业务入口。[Go 网关](scripts/token-gateway/README.md)与[请求调度器](scripts/token-gateway/cmd/traffic-slb/README.md)通过 systemd 运行。主机安装、回源、监控和回退见私有仓库 `ops-private/services/token-fleet/README.md`。发布 Hugo 手册不会更新这些服务。

### Available Assets
- helm chart
    > helm repo add ay-helm-mirror https://aaronyang0628.github.io/helm-chart-mirror/charts
- containers
    > **[build slurm clutser on k8s]** </br>
    > docker pull ghcr.io/aaronyang0628/slurm-xxxx 
    >
    > **[newser version of cowsay]** </br>
    > docker pull ghcr.io/aaronyang0628/whalesay:v2 
- something related to k8s


### Upda
```shell
git submodule update --init --recursive
```
