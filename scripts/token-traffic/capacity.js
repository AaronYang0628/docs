"use strict";

// Read-only planning. No DOM, credentials, timers, RPC, or automatic writes.
// The series schema comes from summarize() in load.cjs. A 20 min window is
// two configured TTLs; it does not imply the allocation was stable that long.
function capacityPlan(fleet, weights, hosts, now = Date.now(), name = id => id) {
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
        let issue = "";
        if (d.memoryState !== "normal") issue = "内存紧张";
        else if (relay) {
            for (const [index, label] of [[3, "入口转发失败"], [12, "回源转发失败"], [11, "入口并发已满"],
                [13, "回源并发已满"], [14, "上游返回 5xx"], [15, "解压校验失败"]]) {
                const count = rows.reduce((sum, r) => sum + r[index], 0);
                if (count > 0) { issue = `${label} ${count} 次`; break; }
            }
            if (!issue && d.latest.limit !== d.totals.originLimit) issue = "入口和回源端的并发上限尚未同步";
            if (!issue && rows.reduce((s, r) => s + r[1], 0) < 20) issue = "收到的请求不足 20 个";
        } else if (d.totals.wgUp !== 1 || d.totals.sshUp !== 1) issue = "回源连接异常";
        stats[id] = { tx, pressure, healthy: !issue, issue };
    }
    const hold = reason => ({ stats, reason, target: null });
    if (!weights || !active.length) return hold("正在读取当前分流比例");
    const missing = active.filter(n => !stats[n.id]).map(n => name(n.id));
    if (missing.length) return hold(`${missing.join("、")} 的负载数据还不完整，收集满 20 分钟后再给出建议`);
    const issues = active.filter(n => !stats[n.id].healthy).map(n => `${name(n.id)} ${stats[n.id].issue}`);
    if (issues.length) return hold(`${issues.join("；")}。暂时不建议调整比例`);
    // 47 is shared with other sites. It can shed traffic but is never a
    // receiver in an automatic recommendation. Never revive paused nodes.
    const sources = active.filter(n => stats[n.id].pressure >= 0.85 && weights[n.id] > 1);
    if (!sources.length) return hold("暂时不需要调整分流比例");
    if (sources.length > 1) return hold("多台节点持续繁忙，请先检查后端服务和可用带宽");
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
    if (target[from] === weights[from]) return hold(`${name(from)} 较忙，其他节点暂时无法分担`);
    return { stats, target, reason: `${name(from)} 较忙，建议将它的比例下调 ${weights[from] - target[from]} 个百分点` };
}

// The relay metrics are whole-interface measurements, including VPC traffic.
// Reserve 47 for explicit recovery. A drain never wakes another paused node.
function relayCapacity(fleet, weights, hosts, now = Date.now(), primaryActive = false) {
    const live = fleet.nodes.filter(n => n.dns && n.mode === "relay" && (n.id !== "47" || primaryActive) && weights?.[n.id] > 0);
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
