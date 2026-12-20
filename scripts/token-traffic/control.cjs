"use strict";

const http = require("node:http");
const { validWeights, sameWeights, nodes } = require("./configuration.cjs");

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
            signal: AbortSignal.timeout(socket === "rollout" && data ? 60000 : 3000),
        }, res => {
            let body = "";
            res.setEncoding("utf8");
            res.on("error", reject);
            res.on("data", chunk => {
                body += chunk;
                if (body.length > 4096) res.destroy(new Error("invalid response"));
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

async function preflight(req, res, route, call = rpc) {
    if (route === "/traffic/apply") return respond(res, 423, { reason: "acceptance_required" });
    const preview = route === "/traffic/preview";
    if (req.method !== (preview ? "POST" : "GET")) return respond(res, 405, { reason: "method" });
    let payload;
    if (preview) {
        const data = await input(req);
        if (!data || Object.keys(data).length !== 2 || !validWeights(data.expected) || !validWeights(data.target)) {
            return respond(res, 400, { reason: "invalid_request" });
        }
        payload = { expected: data.expected, target: data.target };
    }
    try {
        const { code, data } = await call(preview ? "/preview" : "/status", payload);
        if (code === 409) return respond(res, 409, { reason: "conflict" });
        if (code !== 200 || data.locked !== true || data.reason !== "acceptance_required") {
            throw new Error("unverified control mode");
        }
        if (!preview) return respond(res, 200, { reason: data.reason });
        if (!sameWeights(data.target, payload.target) || !sameWeights(data.expected, payload.expected)) {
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

async function input(req) {
    if (req.headers["content-type"] !== "application/json" ||
        !/^\d{1,3}$/.test(req.headers["content-length"] || "") || req.headers["transfer-encoding"]) return null;
    let body = "";
    try {
        for await (const chunk of req) {
            body += chunk;
            if (body.length > 256) return null;
        }
        const v = JSON.parse(body);
        return v && typeof v === "object" && !Array.isArray(v) ? v : null;
    } catch {
        return null;
    }
}

// Unlike preview, each write has its own socket and a closed schema. The DNS
// socket is absent until the host operator installs the independent writer.
async function administer(req, res, route, call = request) {
    const reply = (code, value = {}) => res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (!["GET", "POST"].includes(req.method)) return reply(405);
    const post = req.method === "POST";
    const v = post ? await input(req) : null;
    try {
        if (route === "/traffic/limit" || route === "/traffic/wrq-limit") {
            if (post && (!v || Object.keys(v).length !== 2 || !validLimit(v.limit) ||
                !Number.isSafeInteger(v.revision) || v.revision < 1)) return reply(400);
            const socket = route === "/traffic/wrq-limit" ? "limit-wrq" : "limit";
            const { code, data } = await call(socket, "/limit", post ? { limit: v.limit, revision: v.revision } : null);
            if (code === 409) return reply(409);
            if (!(code === 200 || (post && code === 202)) || !validLimit(data.limit) ||
                !Number.isSafeInteger(data.revision) || data.revision < 1 || typeof data.synced !== "boolean" ||
                (post && data.limit !== v.limit)) return reply(503);
            return reply(code, { limit: data.limit, revision: data.revision, synced: data.synced });
        }
        if (route !== "/traffic/rollout") return reply(404);
        if (post && (!v || Object.keys(v).length !== 3 ||
            !validWeights(v.expected) || !validWeights(v.target) ||
            sameWeights(v.expected, v.target) || typeof v.requestId !== "string" ||
            !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(v.requestId))) return reply(400);
        let enabled = false;
        try {
            const status = await call("rollout", "/status");
            enabled = status.code === 200 && status.data.enabled === true &&
                JSON.stringify(status.data.nodes) === JSON.stringify(nodes);
        } catch { /* No writer provisioned. */ }
        if (!post) return reply(200, { enabled });
        if (!enabled) return reply(423, { enabled: false });
        const { expected, target, requestId } = v;
        const { code, data } = await call("rollout", "/apply", { expected, target, requestId });
        if ([409, 423, 429, 502, 503].includes(code)) {
            const allowed = ["primary_restored", "health_check_failed", "state_changed", "request_replayed",
                "recovery_unverified", "unchanged", "disabled"];
            return reply(code, { reason: allowed.includes(data?.error) ? data.error : "unavailable" });
        }
        if (code !== 200 || !sameWeights(data.weights, target)) return reply(503);
        return reply(200, { weights: target });
    } catch {
        return reply(503);
    }
}

module.exports = { preflight, administer };
