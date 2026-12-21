const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { preflight, administer } = require("./control.cjs");
const fleet = { revision: "a".repeat(64), nodes: ["47", "115", "120"].map(id => ({ id, dns: true })) };

async function check(input, call, route = "/traffic/preview") {
    const body = JSON.stringify(["/traffic/preview", "/traffic/rollout"].includes(route) ?
        { ...input, fleet: fleet.revision } : input);
    const req = Readable.from([body]);
    req.method = "POST";
    req.headers = { "content-type": "application/json", "content-length": String(body.length) };
    const res = {
        writeHead(code) { this.status = code; return this; },
        end(data) { this.data = JSON.parse(data); },
    };
    const run = ["/traffic/limit", "/traffic/wrq-limit", "/traffic/rollout"].includes(route) ? administer : preflight;
    await run(req, res, route, call, fleet);
    return res;
}

test("bounded limit changes reject stale revisions and only project verified results", async () => {
    const request = (v, call = () => assert.fail("invalid write reached host")) => check(v, call, "/traffic/limit");
    for (const v of [{ limit: 25, revision: 3 }, { limit: 7, revision: 3 }, { limit: 10, revision: 0 },
        { limit: 12, revision: 2, host: "other" }, { limit: "12", revision: 2 }]) {
        assert.equal((await request(v)).status, 400);
    }
    const payload = { limit: 16, revision: 3 };
    assert.equal((await request(payload, () => ({ code: 409 }))).status, 409);
    const res = await request(payload, (socket, route, data) => {
        assert.deepEqual([socket, route, data], ["limit", "/limit", payload]);
        return { code: 202, data: { limit: 16, revision: 4, synced: false, private: "omit" } };
    });
    assert.equal(res.status, 202);
    assert.deepEqual(res.data, { limit: 16, revision: 4, synced: false });
});

test("WRQ writes are pinned to their own socket; an outage never redirects them to 115", async () => {
    const calls = [];
    const value = { limit: 18, revision: 5 };
    const result = await check(value, (socket, route, data) => {
        calls.push([socket, route, data]);
        throw new Error("WRQ is offline");
    }, "/traffic/wrq-limit");
    assert.deepEqual(calls, [["limit-wrq", "/limit", value]]);
    assert.equal(result.status, 503);
});

const weights = (b, c) => ({ "47": 100 - b - c, "115": b, "120": c });
const status = { code: 200, data: { enabled: true, nodes: ["47", "115", "120"], fleet: fleet.revision } };
test("DNS writer requires three pinned nodes, complete prior state and a verified readback", async () => {
    const requestId = require("node:crypto").randomUUID();
    const call = (v, rpc) => check({ ...v, requestId }, rpc, "/traffic/rollout");
    const launch = { expected: weights(30, 10), target: weights(30, 20) };
    for (const bad of [{ expected: 30, secondaryPercent: 20 }, { ...launch, expected: launch.target },
        { ...launch, name: "another" }, { ...launch, target: { ...launch.target, "120": 0 } },
        { ...launch, target: { ...launch.target, "121": 0 } }, { ...launch, expected: { "47": 70, "115": 30 } },
        ...[-1, 1.25, 100, "20", null].flatMap(n => [{...launch, target: weights(n, 0)}, {...launch, expected: weights(0, n)}])]) {
        assert.equal((await call(bad, () => assert.fail())).status, 400);
    }
    assert.equal((await call(launch, () => { throw new Error("no writer"); })).status, 423);
    assert.equal((await call(launch, () => ({ code: 200, data: { enabled: true } }))).status, 423);
    for (const target of [weights(30, 0), weights(0, 10), weights(0, 0), weights(50, 49), weights(15, 25)]) {
        const payload = { ...launch, target };
        const res = await call(payload, (socket, path, body) => {
            if (socket === "auto-dns") return { code: 200, data: { enabled: false, fleet: fleet.revision } };
            assert.equal(socket, "rollout");
            if (path === "/status") return status;
            assert.equal(path, "/apply");
            assert.deepEqual(body, { ...payload, requestId, fleet: fleet.revision });
            return { code: 200, data: { weights: target, internal: "omit" } };
        });
        assert.equal(res.status, 200);
        assert.deepEqual(res.data, { weights: target });
    }
    const write = reply => call(launch, (socket, path) => socket === "auto-dns" ?
        { code: 200, data: { enabled: false, fleet: fleet.revision } } : path === "/status" ? status : reply);
    assert.equal((await write({ code: 409 })).status, 409);
    assert.equal((await write({ code: 200, data: { weights: weights(30, 5) } })).status, 503);
    assert.deepEqual((await write({ code: 502, data: { error: "previous_restored" } })).data, { reason: "previous_restored" });
    assert.deepEqual((await write({ code: 503, data: { error: "private" } })).data, { reason: "unavailable" });
});

test("concurrent previews are isolated, locked and only return approved fields", async () => {
    const inspect = async (path, data) => {
        assert.equal(path, "/preview");
        return { code: 200, data: { ...data, locked: true, reason: "acceptance_required", internal: "fixture" } };
    };
    await Promise.all([0, 5, 25, 69].map(async n => {
        const payload = { target: weights(30, n), expected: weights(30, 10) };
        const res = await check(payload, inspect);
        assert.equal(res.status, 200);
        assert.deepEqual(res.data, { locked: true, reason: "acceptance_required", ...payload, fleet: fleet.revision });
    }));
});

test("no downstream calls for apply, stale requests, malformed input or arbitrary targets", async () => {
    let calls = 0;
    const conflict = () => { calls++; return { code: 409 }; };
    const good = { target: weights(20, 20), expected: weights(30, 10) };
    for (const data of [{}, { ...good, domain: "other" }, { ...good, expected: "0" },
        ...[-1, 2.5, 101, null, "10"].map(secondaryPercent => ({ ...good, secondaryPercent }))]) {
        assert.equal((await check(data, conflict)).status, 400);
    }
    assert.equal((await check(good, conflict, "/traffic/apply")).status, 423);
    assert.equal(calls, 0);
    assert.equal((await check(good, conflict)).status, 409);
    assert.equal(calls, 1);
    for (const call of [() => { throw new Error("unavailable"); }, () => ({ code: 200, data: { locked: false } })]) {
        const r = await check(good, call);
        assert.equal(r.status, 503);
        assert.equal(r.data.locked, true);
    }
});
