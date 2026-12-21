"use strict";

const http = require("node:http");
const { isIPv4 } = require("node:net");
const { validWeights, sameWeights } = require("./configuration.cjs");
const { dnsIds, nodeRoute, resources } = require("./fleet.cjs");

// The preview socket is independent of the writer. No browser credentials
// or headers are forwarded to either host service.
function rpc(path, data) {
    if (path !== "/preview" && path !== "/status") throw new Error("unsupported preflight");
    return request("control", path, data);
}

function request(socket, path, data) {
    return new Promise((resolve, reject) => {
        const payload = data && JSON.stringify(data);
        const req = http.request({
            socketPath: `/run/token-secondary-control/${socket}.sock`,
            path, method: payload ? "POST" : "GET", agent: false,
            headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {},
            signal: AbortSignal.timeout(socket === "rollout" && data ? 60000 : socket === "primary-mode" ? 20000 :
                socket === "auto-dns" ? (data ? 65000 : 4000) : 3000),
        }, res => {
            let body = "";
            res.setEncoding("utf8");
            res.on("error", reject);
            res.on("data", chunk => {
                body += chunk;
                if (body.length > (socket === "auto-dns" ? 16384 : 4096)) res.destroy(new Error("invalid response"));
            });
            res.on("end", () => {
                try {
                    resolve({ code: res.statusCode, data: JSON.parse(body) });
                } catch (err) {
                    reject(err);
                }
            });
        });
        req.on("error", reject);
        req.end(payload);
    });
}

function respond(res, code, value) {
    res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify({ locked: true, ...value }));
}

async function preflight(req, res, route, call = rpc, fleet = null) {
    if (route === "/traffic/apply") return respond(res, 423, { reason: "acceptance_required" });
    const preview = route === "/traffic/preview";
    if (req.method !== (preview ? "POST" : "GET")) return respond(res, 405, { reason: "method" });
    let payload;
    const nodes = fleet && dnsIds(fleet);
    if (preview) {
        const data = await input(req);
        if (!fleet) return respond(res, 503, { reason: "unavailable" });
        if (data?.fleet !== fleet.revision) return respond(res, 409, { reason: "conflict" });
        if (Object.keys(data).length !== 3 || !validWeights(data.expected, nodes) || !validWeights(data.target, nodes)) {
            return respond(res, 400, { reason: "invalid_request" });
        }
        payload = { fleet: fleet.revision, expected: data.expected, target: data.target };
    }
    try {
        const { code, data } = await call(preview ? "/preview" : "/status", payload);
        if (code === 409) return respond(res, 409, { reason: "conflict" });
        if (code !== 200 || data.locked !== true || data.reason !== "acceptance_required") {
            throw new Error("unverified control mode");
        }
        if (!preview) return respond(res, 200, { reason: data.reason });
        if (data.fleet !== fleet.revision || !sameWeights(data.target, payload.target, nodes) ||
            !sameWeights(data.expected, payload.expected, nodes)) {
            throw new Error("invalid preview");
        }
        return respond(res, 200, { reason: data.reason, ...payload });
    } catch {
        return respond(res, 503, { reason: "unavailable" });
    }
}

function validLimit(n) {
    return Number.isInteger(n) && n >= 8 && n <= 24;
}

function validCandidate(v) {
    return !!v && typeof v.address === "string" && isIPv4(v.address) &&
        Number.isInteger(v.mbps) && v.mbps >= 1 && v.mbps <= 10000;
}

function validAlias(name) {
    return typeof name === "string" && name === name.trim() &&
        /^[A-Za-z0-9\u3400-\u9fff][A-Za-z0-9\u3400-\u9fff _().·-]{0,15}$/u.test(name) &&
        !/^(47|115|120|e\d{2}|[0-9.]+\.[0-9.]+)$/i.test(name);
}

// Only names for installed nodes are visible to viewers. A missing local
// registry must never block monitoring or change the fleet revision.
async function installedNames(fleet, call = request) {
    if (!fleet) return null;
    try {
        return await members(call, (code, data) => code === 200 ? {
            revision: data.revision,
            aliases: Object.fromEntries(fleet.nodes.filter(n => data.aliases[n.id]).map(n => [n.id, data.aliases[n.id]])),
        } : null, fleet, false);
    } catch {
        return null;
    }
}

async function members(call, reply, fleet, post, v) {
    if (!fleet) return reply(503);
    const slot = /^e(?:0[4-9]|[1-9]\d)$/;
    const tasks = ["preflight", "deploy", "verify"];
    if (post) {
        if (!v || !Number.isSafeInteger(v.revision) || v.revision < 1 ||
            !(v.action === "add" && Object.keys(v).length === 5 && validCandidate(v) ||
              v.action === "rename" && Object.keys(v).length === 5 && typeof v.id === "string" &&
                (slot.test(v.id) || fleet.nodes.some(n => n.id === v.id)) && (v.alias === "" || validAlias(v.alias)) ||
              (v.action === "cancel" || tasks.includes(v.action)) &&
                Object.keys(v).length === 4 && typeof v.id === "string" && slot.test(v.id))) {
            return reply(400);
        }
        if (v.fleet !== fleet.revision) return reply(409);
    }
    const { code, data } = await call("members", "/members", post ? v : null);
    if ([400, 409].includes(code)) return reply(code);
    if (code !== 200 || data.fleet !== fleet.revision || !Number.isSafeInteger(data.revision) ||
        data.revision < 1 || (post && data.revision !== v.revision + 1) || !Array.isArray(data.pending) ||
        fleet.nodes.length + data.pending.length > 10) return reply(503);
    const seen = new Set(fleet.nodes.flatMap(n => [n.id, n.address]));
    const pending = [];
    for (const item of data.pending) {
        if (!validCandidate(item) || typeof item.id !== "string" || !slot.test(item.id) ||
            seen.has(item.id) || seen.has(item.address)) return reply(503);
        seen.add(item.id);
        seen.add(item.address);
        pending.push({ id: item.id, address: item.address, mbps: item.mbps });
    }
    const ids = new Set([...fleet.nodes, ...pending].map(n => n.id));
    const aliases = data.aliases ?? {};
    if (typeof aliases !== "object" || Array.isArray(aliases) ||
        Object.entries(aliases).some(([id, name]) => !ids.has(id) || !validAlias(name)) ||
        new Set(Object.values(aliases).map(name => name.toLowerCase())).size !== Object.keys(aliases).length) return reply(503);
    if (post && (v.action === "add" && !pending.some(n => n.address === v.address && n.mbps === v.mbps) ||
        v.action === "cancel" && pending.some(n => n.id === v.id) ||
        v.action === "rename" && (!ids.has(v.id) || (aliases[v.id] ?? "") !== v.alias))) return reply(503);
    const jobs = {};
    if (data.jobs !== undefined) {
        if (!data.jobs || typeof data.jobs !== "object" || Array.isArray(data.jobs)) return reply(503);
        for (const [id, job] of Object.entries(data.jobs)) {
            if (!pending.some(n => n.id === id) || !tasks.includes(job?.action) ||
                !Number.isSafeInteger(job.at) || job.at < 1 ||
                !["queued", "running", "unbound", "identity", "environment", "expired", "ready",
                    "review", "unverified", "healthy"].includes(job.status)) return reply(503);
            jobs[id] = { action: job.action, status: job.status, at: job.at };
        }
    }
    if (post && tasks.includes(v.action) && (jobs[v.id]?.action !== v.action || jobs[v.id]?.status !== "queued")) {
        return reply(503);
    }
    return reply(200, { fleet: data.fleet, revision: data.revision, pending, aliases, jobs });
}

async function autoDNS(call, reply, fleet, post, v) {
    const off = post && v?.enabled === false && Object.keys(v).length === 1;
    if (post && !off) {
        if (typeof v?.enabled !== "boolean" || Object.keys(v).length !== 3 ||
            !Number.isSafeInteger(v.revision) || v.revision < 1 || typeof v.fleet !== "string") return reply(400);
        if (!fleet || v.fleet !== fleet.revision) return reply(409);
    }
    const { code, data } = await call("auto-dns", post ? "/mode" : "/status", post ? v : null);
    if ([400, 409, 423].includes(code)) return reply(code);
    if (code !== 200 || !Number.isSafeInteger(data.revision) || data.revision < 1 ||
        typeof data.enabled !== "boolean" || (post && data.enabled !== v.enabled) ||
        !/^[a-f0-9]{64}$/.test(data.fleet) || typeof data.reason !== "string" ||
        !Array.isArray(data.history) || !Array.isArray(data.paused)) return reply(503);
    const ids = fleet && data.fleet === fleet.revision ? dnsIds(fleet) : [];
    const history = data.history.slice(0, 10).map(item => {
        if (!Number.isSafeInteger(item.at) || typeof item.reason !== "string") throw Error("invalid event");
        const weights = w => ids.length && validWeights(w, ids) ? w : null;
        return { at: item.at, reason: item.reason.slice(0, 150), from: weights(item.from), to: weights(item.to) };
    });
    return reply(200, { fleet: data.fleet, revision: data.revision, enabled: data.enabled, history,
        reason: data.reason.slice(0, 150), paused: data.paused.filter(k => ids.includes(k)) });
}

// Only the sanitized mode is available to non-operator dashboards.
async function primaryRouting(call = request) {
    try {
        const { code, data } = await call("primary-mode", "/mode");
        if (code === 200 && ["compressed", "passthrough", "fallback", "native"].includes(data.mode)) return data.mode;
    } catch { /* Unknown is excluded from load comparisons. */ }
    return "unknown";
}

async function input(req) {
    if (req.headers["content-type"] !== "application/json" ||
        !/^\d{1,4}$/.test(req.headers["content-length"] || "") || req.headers["transfer-encoding"]) return null;
    let body = "";
    try {
        req.setEncoding("utf8");
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 1024) return null;
        }
        if (Buffer.byteLength(body) !== Number(req.headers["content-length"])) return null;
        const v = JSON.parse(body);
        // All control payloads use ASCII keys without escapes; reject repeated
        // fields before JSON.stringify can silently discard a conflicting key.
        if (body.includes("\\") || (body.match(/:/g) || []).length !==
            Object.keys(v).length + Object.values(v).reduce((n, item) =>
                n + (item && typeof item === "object" ? Object.keys(item).length : 0), 0)) return null;
        return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch {
        return null;
    }
}

// Unlike preview, each write has its own socket and a closed schema. The DNS
// socket is absent until the host operator installs the independent writer.
let changingDNS = false;
async function administer(req, res, route, call = request, fleet = null) {
    const v = req.method === "POST" ? await input(req) : null;
    // Serialize operator mode changes and DNS writes across browser sessions.
    const exclusive = req.method === "POST" && ["/traffic/rollout", "/traffic/auto-dns"].includes(route);
    if (exclusive && changingDNS) return res.writeHead(409, { "Content-Type": "application/json" }).end("{}");
    if (exclusive) changingDNS = true;
    try {
        return await dispatch(req, res, route, call, fleet, v);
    } finally {
        if (exclusive) changingDNS = false;
    }
}

async function dispatch(req, res, route, call, fleet, v) {
    const reply = (code, value = {}) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (!["GET", "POST"].includes(req.method)) return reply(405);
    const post = req.method === "POST";
    try {
        if (route === "/traffic/auto-dns") return await autoDNS(call, reply, fleet, post, v);
        if (route === "/traffic/primary-mode") {
            const ticket = value => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
            if (post && !(v?.mode === "passthrough" && Object.keys(v).length === 1 ||
                v?.mode === "compressed" && Object.keys(v).length === 2 && ticket(v.ticket))) return reply(400);
            const { code, data } = await call("primary-mode", "/mode", post ? v : null);
            if (code === 409 || code === 423) return reply(code);
            if (code !== 200 || !["native", "passthrough", "fallback", "compressed"].includes(data.mode) ||
                (data.ticket !== null && (post || data.mode !== "passthrough" || !ticket(data.ticket))) ||
                (post && (v.mode === "compressed" ? data.mode !== "compressed" :
                    !["native", "passthrough"].includes(data.mode)))) return reply(503);
            return reply(200, { mode: data.mode, ticket: data.ticket });
        }
        if (route === "/traffic/members") return await members(call, reply, fleet, post, v);
        const match = nodeRoute.exec(route);
        if (route === "/traffic/limit" || route === "/traffic/wrq-limit" || match?.[3] === "limit") {
            let socket = route === "/traffic/wrq-limit" ? "limit-wrq" : "limit";
            if (match) {
                if (!fleet || match[1] !== fleet.revision) return reply(409);
                const node = fleet.nodes.find(n => n.id === match[2]);
                if (node?.mode !== "relay") return reply(404);
                socket = resources(node).socket;
            }
            if (post && (!v || Object.keys(v).length !== 2 || !validLimit(v.limit) ||
                !Number.isSafeInteger(v.revision) || v.revision < 1)) return reply(400);
            const { code, data } = await call(socket, "/limit", post ? { limit: v.limit, revision: v.revision } : null);
            if (code === 409) return reply(409);
            if (!(code === 200 || (post && code === 202)) || !validLimit(data.limit) ||
                !Number.isSafeInteger(data.revision) || data.revision < 1 || typeof data.synced !== "boolean" ||
                (post && data.limit !== v.limit)) return reply(503);
            return reply(code, { limit: data.limit, revision: data.revision, synced: data.synced });
        }
        if (route !== "/traffic/rollout") return reply(404);
        if (post && (!v || Object.keys(v).length !== 4 || typeof v.fleet !== "string")) return reply(400);
        if (!fleet) return reply(post ? 423 : 200, { enabled: false });
        const nodes = dnsIds(fleet);
        if (post && v.fleet !== fleet.revision) return reply(409, { reason: "state_changed" });
        if (post && (!validWeights(v.expected, nodes) || !validWeights(v.target, nodes) ||
            sameWeights(v.expected, v.target, nodes) || typeof v.requestId !== "string" ||
            !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(v.requestId))) return reply(400);
        let enabled = false;
        try {
            const status = await call("rollout", "/status");
            enabled = status.code === 200 && status.data.enabled === true && status.data.fleet === fleet.revision &&
                JSON.stringify(status.data.nodes) === JSON.stringify(nodes);
        } catch { /* No writer provisioned. */ }
        if (!post) return reply(200, { enabled, fleet: fleet.revision });
        if (!enabled) return reply(423, { enabled: false });
        const auto = await call("auto-dns", "/status");
        if (auto.code !== 200 || auto.data?.enabled !== false || auto.data.fleet !== fleet.revision)
            return reply(423, { reason: "manual_required" });
        const { expected, target, requestId } = v;
        const { code, data } = await call("rollout", "/apply", { expected, target, requestId, fleet: fleet.revision });
        if ([409, 423, 429, 502, 503].includes(code)) {
            const allowed = ["previous_restored", "health_check_failed", "state_changed", "request_replayed",
                "recovery_unverified", "unchanged", "disabled"];
            return reply(code, { reason: allowed.includes(data?.error) ? data.error : "unavailable" });
        }
        if (code !== 200 || !sameWeights(data.weights, target, nodes)) return reply(503);
        return reply(200, { weights: target });
    } catch {
        return reply(503);
    }
}

module.exports = { preflight, administer, installedNames, primaryRouting };
