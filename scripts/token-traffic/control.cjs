"use strict";

const http = require("node:http");

// Only the fixed, credential-free preflight socket is available. Browser
// credentials, headers and request parameters are never forwarded verbatim.
function rpc(path, data) {
    if (path !== "/preview" && path !== "/status") throw new Error("unsupported preflight");
    return new Promise((resolve, reject) => {
        const payload = data && JSON.stringify(data);
        const req = http.request({
            socketPath: "/run/token-secondary-control/control.sock",
            path, method: payload ? "POST" : "GET", agent: false,
            headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {},
            signal: AbortSignal.timeout(3000),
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

function percent(value) {
    return Number.isInteger(value) && value >= 0 && value <= 100;
}

async function preflight(req, res, route, call = rpc) {
    if (route === "/traffic/apply") return respond(res, 423, { reason: "acceptance_required" });
    const preview = route === "/traffic/preview";
    if (req.method !== (preview ? "POST" : "GET")) return respond(res, 405, { reason: "method" });
    let payload;
    if (preview) {
        if (req.headers["content-type"] !== "application/json" || !/^\d{1,3}$/.test(req.headers["content-length"] || "")) {
            return respond(res, 400, { reason: "invalid_request" });
        }
        try {
            let body = "";
            for await (const chunk of req) {
                body += chunk;
                if (body.length > 256) throw new Error("oversized request");
            }
            const input = JSON.parse(body);
            if (!percent(input.secondaryPercent) || !percent(input.expected) || Object.keys(input).length !== 2) {
                throw new Error("invalid allocation");
            }
            payload = { secondaryPercent: input.secondaryPercent, expected: input.expected };
        } catch {
            return respond(res, 400, { reason: "invalid_request" });
        }
    }
    try {
        const { code, data } = await call(preview ? "/preview" : "/status", payload);
        if (code === 409) return respond(res, 409, { reason: "conflict" });
        if (code !== 200 || data.locked !== true || data.reason !== "acceptance_required") {
            throw new Error("unverified control mode");
        }
        if (!preview) return respond(res, 200, { reason: data.reason });
        if (data.secondaryPercent !== payload.secondaryPercent || data.primaryPercent !== 100 - payload.secondaryPercent ||
            data.expected !== payload.expected) throw new Error("invalid preview");
        return respond(res, 200, { reason: data.reason, primaryPercent: data.primaryPercent, ...payload });
    } catch {
        return respond(res, 503, { reason: "unavailable" });
    }
}

module.exports = { preflight };
