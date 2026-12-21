"use strict";

const { nodeRoute } = require("./fleet.cjs");

const { randomBytes, createHash } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const origin = "https://uptime.72602.space";
const cookie = "__Host-uptime-traffic";
const ttl = 300;
const attributes = "Path=/; Secure; HttpOnly; SameSite=Strict";

// Delegate authentication to the existing Kuma server, which checks the JWT,
// the active user and password changes. Never persist the bearer or log events.
function kumaLogin(token) {
    const { io } = require("/app/node_modules/socket.io-client");
    return new Promise(resolve => {
        const client = io("http://uptime-kuma.monitor.svc.cluster.local:3001", {
            transports: ["websocket"], forceNew: true, reconnection: false, autoConnect: false,
        });
        const finish = allowed => {
            clearTimeout(timer);
            client.removeAllListeners();
            client.disconnect();
            resolve(allowed);
        };
        const timer = setTimeout(() => finish(null), 8000);
        client.once("connect_error", () => finish(null));
        client.once("disconnect", () => finish(null));
        client.once("connect", () => {
            client.emit("loginByToken", token, result => finish(result?.ok === true));
        });
        client.connect();
    });
}

// Use the username claim only after Kuma verifies this exact token. Missing
// operator configuration must never grant writes, even to a valid viewer.
async function isOperator(token) {
    try {
        const { username } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
        if (!username || typeof username !== "string") return false;
        const pin = await readFile("/run/token-secondary-control/operator.sha256", "ascii");
        return createHash("sha256").update(username).digest("hex") === pin.trim();
    } catch {
        return false;
    }
}

function guard(verify = kumaLogin, operator = isOperator) {
    const sessions = new Map();
    let checking = 0;
    let attempts = [];
    return async (req, res, route) => {
        const now = Date.now();
        for (const [key, session] of sessions) if (session.until <= now) sessions.delete(key);
        const pair = (req.headers.cookie || "").split(/;\s*/).find(part => part.startsWith(cookie + "="));
        const id = pair?.slice(cookie.length + 1);
        if (route === "/traffic/session" && req.method === "POST") {
            if (req.headers.origin !== origin || req.headers["x-traffic-session"] !== "1") {
                res.writeHead(403).end();
                return false;
            }
            if (!req.headers.authorization) {
                sessions.delete(id);
                res.writeHead(204, { "Set-Cookie": `${cookie}=; ${attributes}; Max-Age=0` }).end();
                return false;
            }
            const auth = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(req.headers.authorization);
            if (!auth || auth[1].length > 4096) {
                res.writeHead(401).end();
                return false;
            }
            attempts = attempts.filter(time => now - time < 60000);
            if (checking >= 4 || attempts.length >= 30) {
                res.writeHead(429).end();
                return false;
            }
            checking++;
            attempts.push(now);
            let valid;
            try {
                valid = await verify(auth[1]);
            } finally {
                checking--;
            }
            if (valid !== true) {
                res.writeHead(valid === false ? 401 : 503).end();
                return false;
            }
            sessions.delete(id);
            const key = randomBytes(32).toString("hex");
            sessions.set(key, { until: Date.now() + ttl * 1000, admin: await operator(auth[1]) === true });
            res.writeHead(204, { "Set-Cookie": `${cookie}=${key}; ${attributes}; Max-Age=${ttl}` }).end();
            return false;
        }
        const privileged = ["/traffic/limit", "/traffic/wrq-limit", "/traffic/rollout", "/traffic/members", "/traffic/primary-mode", "/traffic/auto-dns"].includes(route) ||
            nodeRoute.exec(route)?.[3] === "limit";
        if (privileged && !sessions.get(id)?.admin) {
            res.writeHead(sessions.has(id) ? 403 : 401).end();
            return false;
        }
        if (req.method === "POST" && (privileged || route === "/traffic/preview" || route === "/traffic/apply")) {
            if (!sessions.has(id)) {
                res.writeHead(401).end();
                return false;
            }
            if (req.headers.origin !== origin || req.headers["x-traffic-control"] !== "1") {
                res.writeHead(403).end();
                return false;
            }
            return true;
        }
        if (req.method !== "GET" && req.method !== "HEAD") {
            res.writeHead(405, { Allow: "GET, HEAD" }).end();
            return false;
        }
        if (sessions.has(id)) {
            req.trafficAdmin = sessions.get(id).admin === true;
            return true;
        }
        if (["/traffic", "/traffic/", "/traffic/lab", "/traffic/lab/"].includes(route)) {
            const goto = route.startsWith("/traffic/lab") ? "lab" : "dns";
            res.writeHead(302, { Location: `/dashboard?traffic=${goto}` }).end();
        } else {
            res.writeHead(401).end();
        }
        return false;
    };
}

module.exports = { guard };
