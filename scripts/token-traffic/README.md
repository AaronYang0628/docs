# RillMesh Traffic

[面板源码与发布手册](https://github.com/AaronYang0628/rillmesh/tree/main/scripts/token-traffic)已迁入 RillMesh。
仅做外观优化时，按 [UI 交接指南](https://github.com/AaronYang0628/rillmesh/blob/main/docs/ui-handoff.md) 离线预览，不需要访问生产集群。
从 `~/Ops/rillmesh` 执行 `./rillmesh status --json` 和 `kubectl -n monitor diff -k scripts/token-traffic/`。
Traffic 的 `manifests/uptimekuma/traffic.yaml` 也在该仓库。共享 Kuma 集成见[安装手册](../../content/Installation/Monitor/UptimeKuma/_index.md)。
