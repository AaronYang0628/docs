+++
title = 'Uptime Kuma'
date = 2026-05-12T15:00:59+08:00
weight = 50
+++

### 停机备份

[Kuma v2 迁移指南](https://github.com/louislam/uptime-kuma/wiki/Migration-From-v1-To-v2)
说明已移除 JSON 导入导出。72602 使用 SQLite，升级前在 `72602-minipc` 上备份整个
`/app/data`，包括数据库、日志文件和上传文件。归档包含敏感配置，只保留在私有目录。

下例用于 `monitor/uptime-kuma` 的现有 `local-path` 卷。停机后若备份失败，
先用原版本恢复副本，再排查备份问题。

```bash
set -eu
test "$(kubectl config current-context)" = default
pv=$(kubectl -n monitor get pvc uptime-kuma-pvc -o jsonpath='{.spec.volumeName}')
src=$(kubectl get pv "$pv" -o jsonpath='{.spec.local.path}')
test "$src" = "/var/lib/rancher/k3s/storage/${pv}_monitor_uptime-kuma-pvc"
sudo test -s "$src/kuma.db"
backup="/var/backups/uptime-kuma/$(date -u +%Y%m%dT%H%M%SZ)"
sudo install -d -m 0700 "$backup"
kubectl -n monitor get deployment uptime-kuma -o jsonpath='{.spec.template.spec.containers[0].image}' |
  sudo tee "$backup/image" >/dev/null
kubectl -n monitor scale deployment/uptime-kuma --current-replicas=1 --replicas=0
kubectl -n monitor wait --for=delete pod -l app.kubernetes.io/name=uptime-kuma --timeout=150s
sudo bash -eu -c '
  umask 077
  cd "$1"
  tar -C "$2" --transform="s,^\.,data," -czf data.tar.gz .
  sha256sum data.tar.gz > SHA256SUMS
  sha256sum -c SHA256SUMS
  mkdir verify
  tar -xzf data.tar.gz -C verify
  test -s verify/data/kuma.db
  python3 -IB -c "import sqlite3; db=sqlite3.connect(\"verify/data/kuma.db\"); assert db.execute(\"pragma integrity_check\").fetchall()==[(\"ok\",)]"
' bash "$backup" "$src"
```

确认归档完整后，按[部署手册]({{% relref "/Installation/Monitor/UptimeKuma" %}})升级；
仅备份时将 `deployment/uptime-kuma` 缩放回 1 个副本。等待迁移结束，不要因等待超时就强制重启。

### 回滚

1. `1.23.17` 升级到 `2.5.13` 前的离线归档位于
   `/var/backups/uptime-kuma/20261219T133604Z-before-2.5.13/`。
   该目录的 `image-v1` 记录升级前镜像摘要。归档已通过解包、文件比对和 SQLite 完整性检查。
2. 确认目标版本和恢复点。停掉 Kuma，确认没有 Pod 写入原 PVC，另存当前数据目录。
3. 对待恢复的备份执行 `sha256sum -c SHA256SUMS`，在空目录解包并检查 `data/kuma.db`；
   将完整 `data/` 内容按原属主和权限恢复到空的卷目录，保留 PVC，不要混入新版本的 WAL 文件。
4. 从版本库恢复匹配的部署清单并指定归档对应的镜像摘要。不要用 v1 打开 v2 数据库。
   验证 PVC Bound、Pod Ready、登录、监控项和通知配置。涉及 Push 监控时同时核对发送端配置。
