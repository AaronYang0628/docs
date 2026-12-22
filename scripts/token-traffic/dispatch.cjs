"use strict";

const { readFile } = require("node:fs/promises");
const { dnsIds } = require("./fleet.cjs");

function count(value, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw Error("invalid counter");
    return value;
}

// Project only registered peers and bounded numbers. A missing row is not
// equivalent to a healthy idle scheduler, nor a disconnected peer to zero load.
function front(data, fleet, id, now) {
    if (data.local !== id || data.fleet !== fleet.revision || data.unavailable ||
        !["direct", "slb", "unknown"].includes(data.mode)) throw Error("unverified front");
    const at = count(data.at, now + 2000);
    if (now - at > 35000) throw Error("stale front");
    const feedAt = count(data.feedAt, at + 2000);
    const ids = Object.keys(data.nodes);
    if (!ids.includes(id) || ids.some(k => !dnsIds(fleet).includes(k))) throw Error("unknown peer");
    const map = fn => Object.fromEntries(ids.map(k => [k, fn(k)]));
    const nodes = map(k => {
        const n = data.nodes[k];
        return { ready: count(n.ready, 1), weight: count(n.weight, 100), inflight: count(n.inflight, 24) };
    });
    const windows = {};
    for (const min of [5, 15, 20, 60]) {
        const v = data.windows[min];
        if (!v) continue;
        const since = count(v.since, at - 1);
        if (at - since > min * 60000 || Object.keys(v.nodes).length !== ids.length) throw Error("invalid interval");
        const deltas = map(k => {
            const t = v.nodes[k];
            return { requests: count(t.requests), diverted: count(t.diverted),
                backend503: count(t.backend_503), failures: count(t.transport_failures) };
        });
        windows[min] = { since, queued: count(v.queued), rejected: count(v.rejected), nodes: deltas };
    }
    return { mode: data.mode, at, feedAt, waiting: count(data.waiting, 32), nodes, windows };
}

async function dispatch(fleet) {
    if (!fleet) return { status: "unavailable" };
    const now = Date.now();
    const rows = await Promise.all(dnsIds(fleet).map(async id => {
        try {
            const raw = await readFile(`/run/uptime-traffic/slb-${id}.json`);
            if (raw.length > 16384) throw Error("oversize");
            return [id, front(JSON.parse(raw), fleet, id, now)];
        } catch {
            return [id, null];
        }
    }));
    return { status: "ok", at: now, fleet: fleet.revision, fronts: Object.fromEntries(rows) };
}

module.exports = { dispatch, front };
