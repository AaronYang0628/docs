const { test } = require("node:test");
const assert = require("node:assert/strict");
const { summarize, projectIncidents, candidateMatches } = require("./load.cjs");

const at = 1800000000000;
test("candidate IDs require a matching interval, status and protocol; never show HTTP 400", () => {
    const events = [[at, 3, 2, 1, 1, 0, 0, 0, 0]];
    const id = "0123456789abcdef".repeat(2);
    const row = [at - 2500, "chat", 499, 1700, id, false];
    const project = evidence => candidateMatches(events, { matches: { [at]: evidence, [at - 1]: row } });
    assert.deepEqual(project(row), { [at]: {
        at: at - 2500, protocol: "chat", status: 499, ms: 1700, id, hasStatus: false,
    } });
    assert.deepEqual(project("multiple"), { [at]: "multiple" });
    for (const [index, value] of [[0, at - 10000], [0, at + 1], [1, "arbitrary"], [2, 400],
        [2, 503], [3, -1], [4, "not-an-id"], [5, "private"], [6, "private"]]) {
        const changed = row.slice();
        changed[index] = value;
        assert.deepEqual(project(changed), {});
    }
    events[0][4] = 0;
    assert.deepEqual(project(row), {});
});
test("incident retention separates two hop errors, missing samples and expiry; reject extra fields", () => {
    const old = [at - 86400000, 1, 1, 1, 0, 0, 0, 0, 0];
    const pair = [at - 7200000, 3, 1, 1, 1, 0, 0, 0, 0];
    const gap = [at, 0, 0, 0, null, 0, null, null, null];
    const snapshot = { since: old[0], at, events: [old, pair, gap], extra: "private" };
    assert.deepEqual(projectIncidents(snapshot, at + 40000), {
        status: "stale", since: old[0] + 40000, at, events: [pair, gap],
    });
    for (const events of [[pair, pair], [gap, pair], [[...pair, "raw"]], [[at, 1, 0, -1, 0, 0, 0, 0, 0]]]) {
        assert.throws(() => projectIncidents({ ...snapshot, events }, at));
    }
    assert.equal(projectIncidents(snapshot, at + 86400001).status, "unavailable");
});
function fixture() {
    return {
        at, cores: 2, total: 1800, swap: 0, swapTotal: 4000, pressure: 0, tcp: 2, load: [0.25, 0.2, 0.1],
        edge: { current: 23, peak: 50, max: 384, killed: 0 },
        direct: { current: 5, peak: 8, max: 96, killed: 0 },
        totals: { requests: 1234, failures: 0, plain: 10000, wire: 1250, encoded: 123, peak: 15,
            originActive: 1, originLimit: 12, originFailures: 0, originRejected: 2, upstream: 3, invalid: 0, rejected: 2 },
        history: Array.from({ length: 8 }, (_, i) => ({
            at: at - (7 - i) * 10000, requests: i, encoded: 1, available: 1200, edge: 23,
            failures: 0, cpu: 3.2, rx: 0.3, tx: 0.2, active: 2, limit: 12,
            originFailures: 0, rejected: 0, originRejected: 0, upstream: 0, invalid: 0,
        })),
    };
}

test("keep in-flight streams during a limit reduction and preserve missing origin samples", () => {
    const data = fixture();
    Object.assign(data.history.at(-1), { active: 15, rejected: 2, originFailures: null, originRejected: null, upstream: null, invalid: null });
    Object.assign(data.totals, { originActive: null, originLimit: null, originFailures: null, originRejected: null, upstream: null, invalid: null });
    const projected = summarize(data, at);
    assert.deepEqual(projected.history.at(-1).slice(9), [15, 12, 2, null, null, null, null]);
    assert.equal(projected.totals.originFailures, null);
    data.history.at(-1).limit = 0;
    assert.throws(() => summarize(data, at));
});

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

test("47 uses HAProxy connection counts and unbounded memory, not HTTP or compression counters", () => {
    const data = fixture();
    delete data.direct;
    data.edge.max = 0;
    data.totals = { connections: 321, peakConnections: 43, bytesIn: 800, bytesOut: 600,
        wgUp: 1, sshUp: 1, wgCurrent: 2, sshCurrent: 0, requests: 999 };
    for (const point of data.history) Object.assign(point, { connections: 3, httpsIn: 100, httpsOut: 50 });
    const result = summarize(data, at, true);
    assert.equal(result.memoryState, "normal");
    assert.deepEqual(result.interval, { connections: 18, complete: true });
    assert.equal(result.latest.requests, undefined);
    assert.equal(result.totals.requests, undefined);
    assert.deepEqual(result.history.at(-1), [at, 3, 100, 50, 1200, 23, 3.2, 0.3, 0.2]);
    assert.throws(() => summarize(data, at, false));
    assert.throws(() => summarize(fixture(), at, true));
});
