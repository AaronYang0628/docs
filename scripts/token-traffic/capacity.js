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

// The relay metrics are whole-interface measurements, including VPC traffic.
// Reserve 47 for explicit recovery. A drain never wakes another paused node.
function relayCapacity(fleet, weights, hosts, now = Date.now()) {
    const live = fleet.nodes.filter(n => n.dns && n.mode === "relay" && n.id !== "47" && weights?.[n.id] > 0);
    const stats = {};
    for (const { id, plannedMbps } of live) {
        const d = hosts[id];
        if (!d || now - d.at > 35000 || d.at > now + 5000 || d.totals.originLimit !== d.latest.limit ||
            !Number.isInteger(d.totals.originActive) || !Number.isInteger(d.latest.active)) continue;
        const rows = d.history.filter(r => d.at - r[0] < 60000);
        if (rows.length < 5 || d.at - rows[0][0] < 40000 ||
            rows.some((r, i) => !Number.isFinite(r[8]) || (i && r[0] - rows[i - 1][0] > 20000))) continue;
        const tx = rows.reduce((s, r) => s + r[8], 0) / rows.length;
        const used = Math.max(d.latest.active, d.totals.originActive);
        const pressure = Math.max(tx / plannedMbps, used / d.latest.limit);
        const healthy = d.memoryState === "normal" && rows.every(r => [3, 11, 12, 13, 14, 15].every(k => r[k] === 0));
        stats[id] = { tx, budget: plannedMbps, used, limit: d.latest.limit, pressure, healthy };
    }
    const sorted = Object.keys(stats).sort((a, b) => stats[b].pressure - stats[a].pressure);
    const spread = sorted.length >= 2 && sorted.length === live.length ?
        stats[sorted[0]].pressure - stats[sorted.at(-1)].pressure : null;
    return { stats, sorted, spread, count: live.length };
}

function drainDraft(id, fleet, weights, hosts, now = Date.now()) {
    if (id === "47" || !weights?.[id] || !fleet.nodes.some(n => n.id === id && n.dns && n.mode === "relay")) return null;
    const { stats } = relayCapacity(fleet, weights, hosts, now);
    const long = capacityPlan(fleet, weights, hosts, now).stats;
    const recipients = Object.keys(stats).filter(k => k !== id && stats[k].healthy && long[k]?.healthy &&
        Math.max(stats[k].pressure, long[k].pressure) < 0.8);
    const target = { ...weights, [id]: 0 };
    const cost = k => Math.max(0.05, stats[k].pressure, long[k].pressure) * (target[k] + 1) / weights[k];
    for (let i = 0; i < weights[id]; i++) {
        const next = recipients.filter(k => cost(k) <= 0.85).sort((a, b) =>
            cost(a) - cost(b) || target[a] - target[b])[0];
        if (!next) return null;
        target[next]++;
    }
    return target;
}

if (typeof module !== "undefined") module.exports = { capacityPlan, relayCapacity, drainDraft };
