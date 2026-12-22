// Offline, self-contained replica of the production UI. No host data, credentials
// or sockets. CSP also prevents a future unmocked request leaving this page.
"use strict";

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");

function simulate(count) {
    const revision = "f".repeat(64);
    const ids = ["47", "115", "120", ...Array.from({ length: count - 3 }, (_, i) => `e${String(i + 4).padStart(2, "0")}`)];
    const nodes = ids.map((id, i) => ({ id, address: `192.0.2.${i + 1}`, mode: "relay",
        mbps: i ? 3 : 10, plannedMbps: 3, dns: true }));
    let weights = count === 3 ? { "47": 10, "115": 40, "120": 50 } :
        Object.fromEntries(ids.map((id, i) => [id, i ? 10 : 110 - count * 10]));
    const settings = Object.fromEntries(ids.map(id => [id, { limit: 24, revision: 1, synced: true }]));
    const auto = { fleet: revision, revision: 1, enabled: false, history: [], paused: [], reason: "离线演练" };
    let at = Date.now();
    let pending = [], nextSlot = count + 1, version = 1;
    const aliases = {};
    const jobs = {};
    const reply = (data, status = 200) => Response.json(data, { status });
    function metrics(i, web = false) {
        const limit = settings[ids[i]]?.limit;
        const history = Array.from({ length: 121 }, (_, j) => {
            const v = Math.sin((i + 1) * j / 30) * 0.45 + 0.5;
            return [at - (120 - j) * 10000, 5, i === 1 ? 3 : 1, 0, 1200 * 1048576, 32 * 1048576,
                10 + v * 7, 0.3 + v, 0.15 + v + (i === 1 ? 1.9 : 0), 2, limit, 0, 0, 0, 0, 0];
        });
        const last = history.at(-1);
        const edge = { current: last[5], peak: 80 * 1048576, max: 384 * 1048576, killed: 0 };
        return { at, status: "ok", cores: 2, total: 2048 * 1048576, edge, direct: web ? null : edge,
            history, memoryState: "normal", pressure: 0, tcp: 12, swap: 0, load: [0.2, 0.2, 0.3],
            interval: { requests: 30, connections: 30, complete: true },
            latest: { available: last[4], cpu: last[6], rx: last[7], tx: last[8], limit, active: 2,
                requests: 5, encoded: 1, connections: 5 },
            totals: !web ? { requests: 320, encoded: 70, plain: 20000000, wire: 4000000, peak: 7,
                failures: 0, rejected: 0, originFailures: 0, originRejected: 0, upstream: 0, invalid: 0, originActive: 2, originLimit: limit } :
                { connections: 400, peakConnections: 25, wgUp: 1, sshUp: 1, wgCurrent: 12, sshCurrent: 0, bytesIn: 12000000, bytesOut: 50000000 } };
    }
    window.fetch = async (path, options = {}) => {
        const data = options.body && JSON.parse(options.body);
        if (path === "primary-load.json") return reply(metrics(0, true));
        if (path === "dispatch.json") {
            const map = fn => Object.fromEntries(ids.map((id, i) => [id, fn(id, i)]));
            const fronts = map((id, i) => ({
                mode: "direct", feedAt: at - 3000, at,
                nodes: map(k => ({ ready: weights[k] ? 1 : 0, weight: weights[k] ? 1 : 0, inflight: 0 })),
                waiting: 0, windows: Object.fromEntries([5, 15, 20, 60].map(min => [min, {
                    queued: 0, rejected: 0, since: at - min * 60000,
                    nodes: map((k, j) => ({ requests: i === 0 && j === 1 ? min : 0, diverted: 0, failures: 0, backend503: 0 })),
                }])),
            }));
            return reply({ status: "ok", fleet: revision, at, fronts });
        }
        if (path === "auto-dns") {
            if (data) {
                if (data.enabled && (data.fleet !== revision || data.revision !== auto.revision)) return reply({}, 409);
                auto.enabled = data.enabled;
                auto.revision++;
                auto.history.unshift({ at, reason: data.enabled ? "开启自动分流" : "手动接管", from: null, to: null });
            }
            return reply(auto);
        }
        if (path === "dns.json") {
            at = Math.max(at + 1, Date.now());
            const active = nodes.filter(n => weights[n.id]);
            const history = Array.from({ length: 60 }, (_, i) => ({ at: at - (59 - i) * 60000,
                results: [0, 1].map(j => {
                    let k = ((2 * i + j) * 37) % 100;
                    const n = active.find(entry => (k -= weights[entry.id]) < 0);
                    return { name: `ns${j + 1}.example.invalid`, answers: [{ address: n.address, ttl: 600 }], ms: 12 + j };
                }) }));
            return reply({ fleet: { nodes, revision }, history, validations: {}, primary: "compressed",
                names: { revision: version, aliases: Object.fromEntries(ids.filter(k => aliases[k]).map(k => [k, aliases[k]])) },
                config: { status: active.length === 1 ? "primary" : "canary", fleet: revision,
                    weighted: true, ttl: 600, observedAt: at, weights, shares: weights } });
        }
        if (path === "members") {
            if (data) {
                if (data.revision !== version || data.fleet !== revision) return reply({}, 409);
                if (data.action === "add") {
                    if (nodes.length + pending.length >= 10 || [...nodes, ...pending].some(n => n.address === data.address)) {
                        return reply({}, 400);
                    }
                    pending.push({ id: `e${String(nextSlot++).padStart(2, "0")}`, address: data.address, mbps: data.mbps });
                } else if (data.action === "rename") {
                    if (data.alias) aliases[data.id] = data.alias;
                    else delete aliases[data.id];
                } else if (["preflight", "deploy", "verify"].includes(data.action)) {
                    if (!pending.some(n => n.id === data.id) ||
                        (data.action === "deploy" && jobs[data.id]?.status !== "ready")) return reply({}, 409);
                    jobs[data.id] = { action: data.action, status: data.action === "preflight" ? "ready" : "healthy", at };
                } else if (data.action === "cancel") {
                    pending = pending.filter(n => n.id !== data.id);
                    delete aliases[data.id];
                    delete jobs[data.id];
                } else return reply({}, 400);
                version++;
            }
            return reply({ fleet: revision, revision: version, pending, aliases, jobs });
        }
        if (path === "rollout" && !data) return reply({ enabled: true, fleet: revision });
        if (path === "rollout" || path === "preview") {
            if (data.fleet !== revision || !ids.every(k => data.expected[k] === weights[k] &&
                Number.isInteger(data.target[k]) && data.target[k] >= 0) || data.target["47"] < 1 ||
                ids.reduce((s, k) => s + data.target[k], 0) !== 100) return reply({}, 409);
            if (path === "preview") return reply({ ...data, locked: true });
            weights = data.target;
            return reply({ weights });
        }
        const [, rev, id, action] = path.split("/");
        if (rev !== revision || !ids.includes(id)) return reply({}, 404);
        if (action === "load.json") return reply(metrics(ids.indexOf(id)));
        if (action === "incidents.json") return reply({ status: "ok", at, since: at - 3600000, events: [] });
        if (action !== "limit" || !settings[id]) return reply({}, 404);
        if (data) {
            if (data.revision !== settings[id].revision || !Number.isInteger(data.limit) ||
                data.limit < 8 || data.limit > 24) return reply({}, 409);
            settings[id] = { limit: data.limit, revision: data.revision + 1, synced: true };
        }
        return reply(settings[id], data ? 202 : 200);
    };
}

// Use the real scheduler to compute these cases at build time. No SLB
// listener, network traffic or Go toolchain is needed to view the result.
function slbReport() {
    const { execFileSync } = require("node:child_process");
    const rows = JSON.parse(execFileSync("go", ["run", "-mod=readonly", "./cmd/traffic-slb", "-simulate"], {
        cwd: join(__dirname, "../token-gateway"), env: { ...process.env, GOPROXY: "off" }, encoding: "utf8",
    }));
    const titles = {
        serial: "90 个串行请求 · 验证 4:5",
        burst: "36 个并发请求 · 全部连入 115",
        skew: "115 已用 18/24、120 空闲 · 新增 16 个并发请求",
        full: "115 已满 24 并发 · 新增 12 个请求",
        hot: "115 出站占用 95% · 新增 12 个请求",
        drain: "暂停向 120 分流 · 36 个并发请求",
        overload: "60 个并发请求 · 超过两台总上限",
    };
    return `<section id="slb-demo">
        <div class="row"><h2>请求级分流 · 偏流演练</h2><span class="badge">离线计算</span></div>
        <p>所有请求先到 115。仅模拟两台压缩后端，各 24 并发、3 Mbps，独立请求权重为 4:5。47 保留透传。</p>
        <p>压力取并发使用率与出站带宽使用率中的较高值。优先分给压力最低的后端，差距在 10 个百分点内才参考权重。</p>
        <p>以下结果由 Go 调度器生成，与下方 DNS 分流方案无关。并发场景假设流持续超过 200ms 排队上限。</p>
        ${rows.map(r => {
            if (!Object.hasOwn(titles, r.name) ||
                ![r.incoming, r.directBusy, r.assigned115, r.assigned120, r.poolBusy].every(Number.isSafeInteger) ||
                r.incoming !== r.assigned115 + r.assigned120 + r.poolBusy) throw new Error("invalid simulation result");
            return `<details name="skew" ${r.name === "burst" ? "open" : ""}>
                <summary>${titles[r.name]}</summary><div class="load-grid">
                    <div><small>只用 DNS · 拒绝</small><b class="fault">${r.directBusy}</b></div>
                    <div><small>分流后 · 115 接收</small><b class="b">${r.assigned115}</b></div>
                    <div><small>分流后 · 120 接收</small><b class="c">${r.assigned120}</b></div>
                    <div><small>分流后 · 拒绝</small><b class="${r.poolBusy ? "fault" : "a"}">${r.poolBusy}</b></div>
                </div>${r.name === "skew" ? `<p>接入后：115 占用 ${18 + r.assigned115}/24，120 占用 ${r.assigned120}/24。并发占用率差距从 75 个百分点降至 ${(Math.abs(18 + r.assigned115 - r.assigned120) * 100 / 24).toFixed(1)} 个百分点。</p>` : ""}</details>`;
        }).join("")}
        <p>只统计并发槽不足造成的拒绝。转发不会迁移现有连接，也无法增加首次接入节点的公网带宽。</p>
    </section>`;
}

function page(count, check, withSlb = false) {
    if (!Number.isInteger(count) || count < 3 || count > 10) throw new Error("expected 3–10 nodes");
    const read = file => readFileSync(join(__dirname, file), "utf8");
    const hash = value => `'sha256-${createHash("sha256").update(value).digest("base64")}'`;
    const css = read("panel.css");
    const js = [`(${simulate})(${count});`, read("capacity.js"), read("members.js"), read("dispatch.js"), read("load.js"),
        read("observe.js").replaceAll("云端", "模拟端").replaceAll("生产", "模拟")];
    if (check) js.push(`(${check})(${count});`);
    const policy = `default-src 'none'; connect-src 'none'; base-uri 'none'; form-action 'none'; ` +
        `script-src ${js.map(hash).join(" ")}; style-src ${hash(css)}`;
    return read("observe.html").replace('<link rel="stylesheet" href="panel.css">',
        () => `<meta http-equiv="Content-Security-Policy" content="${policy}"><style>${css}</style>`)
        .replace(/<script src="[^"]+" defer><\/script>/g, "")
        .replace('<section id="live">', () => (withSlb ? slbReport() : "") + '<section id="live">')
        .replace('<a href="/dashboard">Uptime Kuma</a>', "Traffic 离线演练")
        .replace("Token 流量管理</div>", `${count} 节点模拟 · 无网络 · 刷新重置</div>`)
        .replaceAll("生产 · ", "演练 · ")
        .replaceAll("生产解析", "模拟解析").replaceAll("token.72602.space", "token.example.invalid")
        .replace("</body>", () => js.map(code => `<script>${code}</script>`).join("\n") + "</body>");
}

if (require.main === module) process.stdout.write(page(Number(process.argv[2] ?? 10), null, process.argv.includes("--slb")));
module.exports = { page };
