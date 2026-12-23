
### Repo Info
Vists Ay's DEV docs -> https://aaronyang0628.github.io/docs/

### RillMesh · Token 网关与 Traffic 管理面

业务网关、隔离实验和管理面统一维护在私有仓库 [RillMesh](https://github.com/AaronYang0628/rillmesh)。在 `72602-minipc` 用 `~/Ops/rillmesh/rillmesh status --json` 读取集群快照。发布此手册不会更新网关。

[页面视觉优化交接](https://github.com/AaronYang0628/rillmesh/blob/main/docs/ui-handoff.md) · [CLI 说明](https://github.com/AaronYang0628/rillmesh/blob/main/docs/cli.md) · [线上面板](https://rillmesh.72602.space/) · [Kuma 集成](content/Installation/Monitor/UptimeKuma/_index.md)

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
