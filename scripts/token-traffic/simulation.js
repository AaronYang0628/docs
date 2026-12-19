// Offline exercise. One step is one simulated minute, not a wall-clock timer.
"use strict";

const TrafficDemo = (() => {
    const normal = 30; // All weights in this file are the share assigned to 115.
    const states = {
        up: { label: "健康", latency: [32, 45] },
        slow: { label: "高延迟", latency: [1300, 1600] },
        down: { label: "故障", latency: [null, null] },
        unknown: { label: "无数据", latency: [null, null] },
    };
    const names = ["47", "115"];
    const ratio = weight => `${100 - weight} : ${weight}`;

    function note(s, message) {
        s.events.unshift({ minute: s.minute, message });
        s.events.length = Math.min(50, s.events.length);
    }

    function init() {
        const s = {
            minute: -60, mode: "auto", weight: normal, events: [], history: [],
            nodes: names.map(() => ({ status: "up", streak: 5 })),
            clients: Array(100).fill(false),
        };
        // Seed one hour of illustrative observations, including the DNS caches.
        advance(s, 60);
        note(s, `开始演练 · 自动调度 ${ratio(normal)}`);
        return s;
    }

    function setHealth(s, index, status) {
        if (!Object.hasOwn(states, status)) throw new RangeError("未知探测状态");
        if (s.nodes[index].status === status) return;
        s.nodes[index] = { status, streak: 0 };
        note(s, `${names[index]} 入口模拟状态：${states[status].label}`);
    }

    function automatic(s) {
        const [a, b] = s.nodes;
        if (a.status === "unknown" || b.status === "unknown" ||
            (a.status !== "up" && b.status !== "up")) {
            return [s.weight, "没有足够的健康数据，保留当前比例"];
        }
        if (a.status !== "up" || b.status !== "up") {
            const bad = a.status !== "up" ? 0 : 1;
            const node = s.nodes[bad];
            if (node.streak < 3) return [s.weight, `${names[bad]} 等待连续异常确认`];
            if (node.status === "down") return [bad ? 0 : 100, `${names[bad]} 连续故障，暂停解析`];
            // Reducing a slow node's share must never re-enable a paused one.
            return [bad ? Math.min(s.weight, 10) : Math.max(s.weight, 90),
                `${names[bad]} 持续高延迟，限制至最多 10%`];
        }
        if (s.weight === normal) return [normal, "两个入口正常，目标 70 : 30"];
        if (Math.min(a.streak, b.streak) < 5) return [s.weight, "恢复观察中，需连续健康 5 分钟"];
        const delta = s.weight === 0 || s.weight === 100 ? 5 : 10;
        return [s.weight + Math.sign(normal - s.weight) * Math.min(delta, Math.abs(normal - s.weight)),
            "分步恢复至 70 : 30"];
    }

    function manualError(s, weight) {
        if (!Number.isInteger(weight) || weight < 0 || weight > 100) return "比例无效";
        const target = weight > s.weight ? 1 : 0;
        if (weight !== s.weight && s.nodes[target].status !== "up") {
            return `${names[target]} 入口未通过健康检查，不能增加分流`;
        }
        return "";
    }

    function apply(s, mode, weight) {
        let reason;
        if (mode === "manual") {
            const error = manualError(s, weight);
            if (error) throw new Error(error);
            reason = "手动锁定";
        } else if (mode === "auto") {
            [weight, reason] = automatic(s);
        } else {
            throw new Error("模式无效");
        }
        if (s.mode !== mode || s.weight !== weight) {
            const prefix = mode === "auto" ? "自动 · " : "";
            note(s, `${prefix}${reason} · ${ratio(s.weight)} → ${ratio(weight)}`);
            s.mode = mode;
            s.weight = weight;
        }
    }

    function advance(s, minutes) {
        for (let step = 0; step < minutes; step++) {
            s.minute++;
            for (const n of s.nodes) n.streak++;
            if (s.mode === "auto") apply(s, "auto");
            const requests = [0, 0], bytes = [0, 0];
            // Ten DNS cohorts rotate each minute. Some clients keep an existing
            // connection for five extra minutes. These are not live counters.
            for (let i = 0; i < s.clients.length; i++) {
                const period = i % 7 === 0 ? 15 : 10;
                const tick = s.minute + 60;
                if (tick % period === i % period) {
                    const bucket = (i * 37 + Math.floor(tick / period) * 13) % 100;
                    s.clients[i] = bucket < s.weight;
                }
                const id = Number(s.clients[i]);
                const count = 1 + (i * 19 + tick * 11) % 9;
                requests[id] += count;
                if (s.nodes[id].status !== "down") {
                    const body = count * (40 + (i * 83 + tick) % 400) * 1024;
                    bytes[id] += Math.round(body * (id === 1 ? 0.32 : 1));
                }
            }
            s.history.push({ weight: s.weight, requests, bytes });
            if (s.history.length > 60) s.history.shift();
        }
    }

    return { states, ratio, init, setHealth, automatic, manualError, apply, advance };
})();

if (typeof module !== "undefined") module.exports = TrafficDemo;
