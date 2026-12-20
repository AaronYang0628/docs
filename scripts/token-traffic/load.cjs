"use strict";

const { readFile } = require("node:fs/promises");

// Only pass bounded numeric host counters to the authenticated observer.
function fields(item, keys, optional = []) {
    const result = {};
    for (const key of [...keys, ...optional]) {
        const n = item[key];
        if (n === null && optional.includes(key)) {
            result[key] = null;
        } else if (Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER) {
            result[key] = n;
        } else {
            throw new Error("bad measurement");
        }
    }
    return result;
}

function summarize(data, now = Date.now(), primary = false) {
    if (!Number.isSafeInteger(data.at) || data.at > now + 5000 || now - data.at > 35000) {
        return { status: "stale" };
    }
    if (!Array.isArray(data.history) || !data.history.length || data.history.length > 360 ||
        !Array.isArray(data.load) || data.load.length !== 3) throw new Error("bad sample count");
    const host = fields(data, ["at", "cores", "total", "swap", "swapTotal", "pressure", "tcp"]);
    const limits = ["current", "peak", "max", "killed"];
    const edge = fields(data.edge, limits);
    const direct = primary ? null : fields(data.direct, limits);
    const totals = fields(data.totals, primary ?
        ["connections", "peakConnections", "bytesIn", "bytesOut", "wgUp", "sshUp", "wgCurrent", "sshCurrent"] :
        ["requests", "encoded", "failures", "plain", "wire", "rejected", "peak"],
        primary ? [] : ["originActive", "originLimit", "originFailures", "originRejected", "upstream", "invalid"]);
    const activity = primary ? ["connections", "httpsIn", "httpsOut"] : ["requests", "encoded", "failures"];
    const errors = primary ? [] : ["rejected", "originFailures", "originRejected", "upstream", "invalid"];
    const samples = data.history.map(p => fields(p, ["at", "available", "edge", ...(primary ? [] : ["active", "limit"])],
        [...activity, "cpu", "rx", "tx", ...errors]));
    if (!host.total || (!primary && (!edge.max || !direct.max)) || samples.at(-1).at !== host.at ||
        samples.some((p, i) => p.available > host.total || p.cpu > 100 ||
            p.at < host.at - 3600000 || (i && p.at <= samples[i - 1].at))) throw new Error("invalid time series");
    const latest = samples.at(-1);
    if (!primary && (samples.some(p => !Number.isInteger(p.limit) || p.limit < 8 || p.limit > 24 ||
        !Number.isInteger(p.active) || p.active > 24) || totals.peak < latest.active || totals.peak > 24 ||
        (totals.originLimit !== null && (totals.originLimit < 8 || totals.originLimit > 24)))) {
        throw new Error("invalid concurrency");
    }
    // HAProxy can report memory.max=max (represented by zero, not a zero-byte limit).
    const ratio = Math.max(1 - latest.available / host.total, edge.max ? edge.current / edge.max : 0,
        direct ? direct.current / direct.max : 0);
    const pressure = ratio >= 0.9 || host.pressure >= 10 ? "high" :
        ratio >= 0.8 || host.pressure >= 1 ? "watch" : "normal";
    const recent = samples.filter(p => host.at - p.at < 60000);
    const known = recent.filter(p => p[activity[0]] !== null);
    const interval = known.length ? {
        ...Object.fromEntries(activity.slice(0, primary ? 1 : 2).map(key =>
            [key, known.reduce((n, p) => n + p[key], 0)])),
        complete: known.length === recent.length && host.at - samples[0].at >= 60000,
    } : null;
    // Use compact tuples for the chart. Retain gaps rather than inventing zeros.
    const history = samples.map(p => [p.at, ...activity.map(key => p[key]), p.available, p.edge, p.cpu, p.rx, p.tx,
        ...(primary ? [] : [p.active, p.limit, ...errors.map(key => p[key])])]);
    return { status: "ok", ...host, load: Object.values(fields(data.load, [0, 1, 2])),
        edge, direct, totals, latest, memoryState: pressure, interval, history };
}

async function load(primary = false, wrq = false) {
    if (primary && wrq) throw new Error("mixed entry");
    try {
        const file = primary ? "primary-load.json" : wrq ? "wrq-load.json" : "secondary-load.json";
        return summarize(JSON.parse(await readFile(`/run/uptime-traffic/${file}`, "utf8")), Date.now(), primary);
    } catch (err) {
        if (wrq && err.code === "ENOENT") return { status: "unconfigured" };
        return { status: "unavailable" };
    }
}

// Independent of the 1h chart and of the last 30 normal activity rows.
// [at, accepted, encoded, edgeError, originError, edgeBusy, originBusy, 5xx, invalid]
function projectIncidents(data, now = Date.now()) {
    const { since, at, events } = data;
    if (!Number.isSafeInteger(at) || !Number.isSafeInteger(since) || since <= 0 ||
        at > now + 5000 || since > at || at - since > 86_400_000 ||
        !Array.isArray(events) || events.length > 9000) throw new Error("invalid incident window");
    const cutoff = Math.max(since, now - 86_400_000);
    if (at < cutoff) return { status: "unavailable" };
    let previous = since - 1;
    const rows = [];
    for (const row of events) {
        if (!Array.isArray(row) || row.length !== 9 || !Number.isSafeInteger(row[0]) ||
            row[0] <= previous || row[0] > at ||
            row.some(n => n !== null && (!Number.isSafeInteger(n) || n < 0))) throw new Error("invalid incident");
        previous = row[0];
        if (row[0] >= cutoff && row.slice(3).some(n => n !== 0)) rows.push(row);
    }
    return { status: now - at > 35000 ? "stale" : "ok", since: cutoff, at, events: rows };
}

// Only known routes and a single 32-hex request ID per matching window.
// The shared controller cannot establish which ingress path delivered it.
function candidateMatches(events, evidence) {
    const matches = {};
    for (const [end, , , , origin, , , upstream] of events) {
        if (!origin && !upstream) continue;
        const row = evidence?.matches?.[end];
        if (["multiple", "none", "unconfirmed"].includes(row)) {
            matches[end] = row;
            continue;
        }
        if (!Array.isArray(row) || row.length !== 6) continue;
        const [at, protocol, status, ms, id, hasStatus] = row;
        if (!Number.isSafeInteger(at) || at > end || end - at >= 10000 ||
            !["chat", "responses", "messages", "embeddings", "images", "gemini"].includes(protocol) ||
            !Number.isInteger(status) || !(status === 499 && origin === 1 || status >= 500 && status < 600 && upstream === 1) ||
            !Number.isSafeInteger(ms) || ms < 0 || ms > 99999999 ||
            typeof id !== "string" || !/^[0-9a-f]{32}$/.test(id) || typeof hasStatus !== "boolean") continue;
        matches[end] = { at, protocol, status, ms, id, hasStatus };
    }
    return matches;
}

async function incidents(admin = false, wrq = false) {
    try {
        const file = wrq ? "wrq-incidents.json" : "secondary-incidents.json";
        const result = projectIncidents(JSON.parse(await readFile(`/run/uptime-traffic/${file}`, "utf8")));
        if (!wrq && admin === true && result.events) {
            try {
                const data = JSON.parse(await readFile("/run/uptime-traffic/incident-evidence/candidates.json", "utf8"));
                result.candidates = candidateMatches(result.events, data);
            } catch {
                result.candidates = null; // A reader outage must not hide gateway errors.
            }
        }
        return result;
    } catch {
        return { status: "unavailable" };
    }
}

module.exports = { load, summarize, incidents, projectIncidents, candidateMatches };
