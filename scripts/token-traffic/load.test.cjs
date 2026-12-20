const { test } = require("node:test");
const assert = require("node:assert/strict");
const { summarize } = require("./load.cjs");

const at = 1800000000000;
function fixture() {
    return {
        at, cores: 2, total: 1800, swap: 0, swapTotal: 4000, pressure: 0, tcp: 2, load: [0.25, 0.2, 0.1],
        edge: { current: 23, peak: 50, max: 384, killed: 0 },
        direct: { current: 5, peak: 8, max: 96, killed: 0 },
        totals: { requests: 1234, failures: 0, plain: 10000, wire: 1250, encoded: 123 },
        history: Array.from({ length: 8 }, (_, i) => ({
            at: at - (7 - i) * 10000, requests: i, encoded: 1, available: 1200, edge: 23,
            failures: 0, cpu: 3.2, rx: 0.3, tx: 0.2,
        })),
    };
}

test("a counter reset creates a partial interval, never a false zero or a negative rate", () => {
    const data = fixture();
    assert.deepEqual(summarize(data, at).interval, { requests: 27, encoded: 6, complete: true });
    Object.assign(data.history.at(-1), { requests: null, encoded: null, failures: null });
    assert.deepEqual(summarize(data, at).interval, { requests: 20, encoded: 5, complete: false });
    data.history = data.history.slice(-1);
    assert.equal(summarize(data, at).interval, null);
});

test("detect host and cgroup pressure separately, suppress stale snapshots and unapproved fields", () => {
    const data = fixture();
    data.extra = data.totals.extra = data.history[0].extra = "not-public";
    const healthy = summarize(data, at);
    assert.equal(healthy.memoryState, "normal");
    assert.ok(!JSON.stringify(healthy).includes("not-public"));
    data.edge.current = 320;
    assert.equal(summarize(data, at).memoryState, "watch");
    data.history.at(-1).available = 100;
    assert.equal(summarize(data, at).memoryState, "high");
    assert.deepEqual(summarize(data, at + 36000), { status: "stale" });
    data.history.at(-1).cpu = "unknown";
    assert.throws(() => summarize(data, at));
});
