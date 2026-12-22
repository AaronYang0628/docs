const { test } = require("node:test");
const assert = require("node:assert/strict");
const { front } = require("./dispatch.cjs");
const { distribution } = require("./dispatch.js");

const ids = ["47", "115", "120"];
const fleet = { revision: "f".repeat(64), nodes: ids.map(id => ({ id, dns: true })) };
const now = 1800000000000;
const map = fn => Object.fromEntries(ids.map(id => [id, fn(id)]));
const row = {
    local: "47", fleet: fleet.revision, at: now, feedAt: now - 5000, mode: "direct", waiting: 1,
    nodes: map(() => ({ ready: 1, weight: 1, inflight: 0, private: "omit" })),
    windows: { 5: { since: now - 300000, queued: 3, rejected: 2, nodes: map(id =>
        ({ requests: id === "120" ? 7 : 0, diverted: 0, backend_503: 1, transport_failures: 2, private: "omit" })) } },
};

test("scheduler projection binds the front, fleet and registered worker set", () => {
    const result = front(row, fleet, "47", now);
    assert.equal(result.windows[5].nodes["120"].requests, 7);
    assert.equal(JSON.stringify(result).includes("omit"), false);
    for (const bad of [{ local: "115" }, { fleet: "bad" }, { mode: "unknown-mode" }, { at: now - 35001 },
        { waiting: 33 }, { nodes: { ...row.nodes, e04: row.nodes["115"] } },
        { nodes: { ...row.nodes, "120": { ...row.nodes["120"], inflight: -1 } } },
        { windows: { 5: { ...row.windows[5], nodes: {} } } }]) {
        assert.throws(() => front({ ...row, ...bad }, fleet, "47", now));
    }
});

test("only compressed uploads contribute to shares; gaps and zero volume never fabricate balance", () => {
    const hosts = map(id => ({
        at: now, latest: { active: 1, limit: 24 }, totals: { originActive: 2, originLimit: 24 },
        history: Array.from({ length: 30 }, (_, i) => [now - (29 - i) * 10000, id === "47" ? 200 : 10,
            id === "120" ? 2 : 1, 0, 0, 0, 0, 0, 1, 1, 24, 0, 0, 0, 0, 0]),
    }));
    const result = () => distribution(ids, hosts, 5);
    assert.deepEqual(result().rows.map(r => r.share), [25, 25, 50]);
    assert.equal(result().rows[0].busy, "2/24");
    hosts["47"].history[15][2] = null;
    assert.equal(result().total, null);
    assert(result().rows.every(r => r.share === null));
    for (const host of Object.values(hosts)) for (const point of host.history) point[2] = 0;
    assert.equal(result().total, 0);
    assert(result().rows.every(r => r.share === null));
    hosts["115"].history.splice(10, 3);
    assert.equal(result().total, null);
});
