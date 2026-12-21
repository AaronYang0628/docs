const test = require("node:test");
const assert = require("node:assert/strict");
const { DnsTrial } = require("./dns-trial.cjs");

const fleet = { revision: "a".repeat(64), nodes: ["47", "115", "120", "e04"].map((id, i) =>
    ({ id, dns: true, plannedMbps: 3, mode: i ? "relay" : "passthrough", address: `192.0.2.${i + 1}` })) };
const results = fleet.nodes.slice(0, 2).map(n => ({ answers: [{ address: n.address, ttl: 600 }] }));
const weights = { "47": 40, "115": 30, "120": 30, e04: 0 };
function sample(trial, minute, { allocation = weights, dns = results, cool = false, errors = false } = {}) {
    const now = 1800000000000 + minute * 60000;
    const config = { weights: allocation, shares: allocation, fleet: fleet.revision, ttl: 600, weighted: true, observedAt: now };
    const hosts = {};
    for (const { id } of fleet.nodes) {
        hosts[id] = { at: now, latest: { limit: 24 }, totals: { wgUp: 1, sshUp: 1, originLimit: 24 },
            memoryState: "normal", history: Array.from({ length: 121 }, (_, j) => [
                now - j * 10000, 2, 0, errors && id === "120" ? 1 : 0, 1, 1, 20, 1,
                id === "115" && !(cool && j < 6) ? 2.9 : 0.3, 1, 24, 0, 0, 0, 0, 0]).reverse() };
    }
    trial.observe(fleet, config, dns, hosts, now);
    return trial.read(fleet, config, now);
}
test("shadow DNS waits two TTLs, requires sustained TX, leaves paused nodes alone and never compounds drafts", () => {
    const trial = new DnsTrial();
    for (let i = 0; i < 20; i++) assert.equal(sample(trial, i).state, "observing");
    assert.equal(sample(trial, 20, { cool: true }).state, "hold");
    assert.equal(sample(trial, 21, { errors: true }).state, "insufficient");
    const result = sample(trial, 22);
    assert.deepEqual(result.proposal.target, { "47": 40, "115": 25, "120": 35, e04: 0 });
    for (let i = 23; i < 42; i++) assert.equal(sample(trial, i).state, "cooldown");
    assert.deepEqual(sample(trial, 42).proposal.target, result.proposal.target);
    assert.equal(weights["115"], 30);
    assert.equal(sample(trial, 43, { allocation: result.proposal.target }).proposal, null);
});
test("authority mismatch, time gaps or inventory changes invalidate trial decisions", () => {
    const trial = new DnsTrial();
    for (let i = 0; i <= 20; i++) sample(trial, i);
    const result = sample(trial, 21);
    assert.equal(trial.read(fleet, { fleet: fleet.revision, weights }, result.at + 95000), null);
    assert.equal(trial.read({ ...fleet, revision: "x" }, { fleet: fleet.revision, weights }, result.at), null);
    assert.equal(sample(trial, 23).state, "observing");
    assert.equal(sample(trial, 24, { dns: [results[0], { answers: [] }] }), null);
    assert.equal(sample(trial, 25, { dns: [results[0], { answers: [{ address: "192.0.2.4", ttl: 600 }] }] }), null);
    assert.equal(sample(trial, 26).since, 1800000000000 + 26 * 60000);
});
