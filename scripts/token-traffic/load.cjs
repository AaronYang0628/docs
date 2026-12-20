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

async function load(primary = false) {
    try {
        const file = primary ? "primary-load.json" : "secondary-load.json";
        return summarize(JSON.parse(await readFile(`/run/uptime-traffic/${file}`, "utf8")), Date.now(), primary);
    } catch {
        return { status: "unavailable" };
    }
}

module.exports = { load, summarize };
