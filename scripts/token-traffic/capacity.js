"use strict";

// Read-only planning. No DOM, credentials, timers, RPC, or automatic writes.
// The series schema comes from summarize() in load.cjs. A 20 min window is
// two configured TTLs; it does not imply the allocation was stable that long.
function capacityPlan(fleet, weights, hosts, now = Date.now()) {
    const stats = {};
    const active = fleet.nodes.filter(n => n.dns && weights?.[n.id] > 0);
    const p95 = values => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
    for (const { id, mode, plannedMbps } of fleet.nodes) {
        const d = hosts[id];
        if (!d || d.at > now + 5000 || now - d.at > 35000) continue;
        const rows = d.history.filter(r => r[0] >= d.at - 1200000);
        const relay = mode === "relay";
        const required = relay ? [1, 3, 6, 8, 9, 10, 11, 12, 13, 14, 15] : [6, 8];
        if (rows.length < 110 || rows[0][0] > d.at - 1190000 ||
            rows.some((r, i) => (i && r[0] - rows[i - 1][0] > 20000) ||
                required.some(k => !Number.isFinite(r[k])))) continue;
        const tx = p95(rows.map(r => r[8]));
        const cpu = p95(rows.map(r => r[6])) / 100;
        const concurrent = relay ? p95(rows.map(r => r[9] / r[10])) : 0;
        const pressure = Math.max(tx / plannedMbps, cpu, concurrent);
        const errors = relay && rows.some(r => [3, 11, 12, 13, 14, 15].some(k => r[k] > 0));
        const healthy = d.memoryState === "normal" && !errors &&
            (relay ? d.latest.limit === d.totals.originLimit && rows.reduce((s, r) => s + r[1], 0) >= 20 :
                d.totals.wgUp === 1 && d.totals.sshUp === 1);
        stats[id] = { tx, pressure, healthy };
    }
    const hold = reason => ({ stats, reason, target: null });
    if (!weights || !active.length) return hold("没有可核验的配比");
    if (active.some(n => !stats[n.id])) return hold("等待完整的 20 分钟采样");
    if (active.some(n => !stats[n.id].healthy)) return hold("有异常、双端未同步或请求样本不足");
    // 47 is shared with other sites. It can shed traffic but is never a
    // receiver in an automatic recommendation. Never revive paused nodes.
    const sources = active.filter(n => stats[n.id].pressure >= 0.85 && weights[n.id] > 1);
    if (!sources.length) return hold("未发现需要降权的持续压力");
    if (sources.length > 1) return hold("多个入口承压，请先检查回源和集群总容量");
    const from = sources[0].id;
    const target = { ...weights };
    const headroom = active.filter(n => n.id !== "47" && stats[n.id].pressure < 0.6)
        .map(({ id }) => ({ id, pressure: stats[id].pressure }));
    // Move at most five points in total, and no more than 25% of a
    // recipient's current share. Scores are estimates, not request counts.
    for (let step = 0; step < 5 && target[from] > 1; step++) {
        const candidates = headroom.filter(n => target[n.id] < Math.floor(weights[n.id] * 1.25));
        const score = n => n.pressure * (target[n.id] + 1) / weights[n.id];
        candidates.sort((a, b) => score(a) - score(b) || target[a.id] - target[b.id]);
        if (!candidates.length) break;
        target[candidates[0].id]++;
        target[from]--;
    }
    if (target[from] === weights[from]) return hold(`${from} 承压，其他入口余量不足`);
    return { stats, target, reason: `${from} 承压，试算分摊 ${weights[from] - target[from]} 个百分点` };
}

if (typeof module !== "undefined") module.exports = { capacityPlan };
