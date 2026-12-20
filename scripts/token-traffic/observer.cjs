"use strict";

// Two public, fixed DNS targets. No client-supplied lookup, provider API or
// connection to either application origin. Keep only the last hour in memory.
const { Resolver, resolve4 } = require("node:dns").promises;
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { guard } = require("./auth.cjs");
const { configuration, lastValidation } = require("./configuration.cjs");
const { preflight, administer } = require("./control.cjs");
const { load, incidents } = require("./load.cjs");

const hostname = "token.72602.space";
const authorities = ["dns15.hichina.com", "dns16.hichina.com"];
const history = [];

async function query(name) {
    try {
        const resolver = new Resolver({ timeout: 2000, tries: 2 });
        resolver.setServers((await resolve4(name)).slice(0, 2));
        const start = performance.now();
        const answers = await resolver.resolve4(hostname, { ttl: true });
        return { name, answers, ms: Math.round(performance.now() - start) };
    } catch {
        return { name, answers: [], ms: null };
    }
}

async function sample() {
    const results = await Promise.all(authorities.map(query));
    const at = Date.now();
    history.push({ at, results });
    while (history[0].at <= at - 3600000) history.shift();
    setTimeout(sample, 60000).unref();
}

function assets() {
    const files = new Map();
    for (const [route, filename, type] of [
        ["/traffic/", "observe.html", "text/html"],
        ["/traffic/observe.js", "observe.js", "text/javascript"],
        ["/traffic/load.js", "load.js", "text/javascript"],
        ["/traffic/panel.css", "panel.css", "text/css"],
        ["/traffic/lab/", "index.html", "text/html"],
        ["/traffic/lab/panel.css", "panel.css", "text/css"],
        ["/traffic/lab/simulation.js", "simulation.js", "text/javascript"],
        ["/traffic/lab/panel.js", "panel.js", "text/javascript"],
    ]) {
        files.set(route, { type, body: readFileSync(path.join(__dirname, filename)) });
    }
    return files;
}

function handler(files, authorize = guard()) {
    return async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
        const route = req.url.split("?")[0];
        try {
            if (!await authorize(req, res, route)) return;
        } catch {
            res.writeHead(503).end();
            return;
        }
        if (["/traffic/limit", "/traffic/wrq-limit", "/traffic/rollout"].includes(route)) {
            await administer(req, res, route);
        } else if (["/traffic/control", "/traffic/preview", "/traffic/apply"].includes(route)) {
            await preflight(req, res, route);
        } else if (route === "/traffic" || route === "/traffic/lab") {
            res.writeHead(308, { Location: route + "/" }).end();
        } else if (["/traffic/load.json", "/traffic/primary-load.json", "/traffic/wrq-load.json"].includes(route)) {
            const metrics = await load(route === "/traffic/primary-load.json", route === "/traffic/wrq-load.json");
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(metrics));
        } else if (route === "/traffic/incidents.json" || route === "/traffic/wrq-incidents.json") {
            const history = await incidents(req.trafficAdmin, route === "/traffic/wrq-incidents.json");
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(history));
        } else if (route === "/traffic/dns.json") {
            const [config, validatedAt, wrqValidatedAt] = await Promise.all([configuration(), lastValidation(), lastValidation(true)]);
            res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ hostname, history, config, validatedAt, wrqValidatedAt }));
        } else if (files.has(route)) {
            const { type, body } = files.get(route);
            res.writeHead(200, { "Content-Type": type + "; charset=utf-8" }).end(body);
        } else {
            res.writeHead(404).end();
        }
    };
}

if (require.main === module) {
    createServer(handler(assets())).listen(8080, "0.0.0.0");
    sample();
    process.on("SIGTERM", () => process.exit(0));
}
module.exports = { handler, assets };
