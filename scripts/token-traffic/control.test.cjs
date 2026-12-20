const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { preflight, administer } = require("./control.cjs");

async function check(input, call, route = "/traffic/preview") {
    const body = JSON.stringify(input);
    const req = Readable.from([body]);
    req.method = "POST";
    req.headers = { "content-type": "application/json", "content-length": String(body.length) };
    const res = {
        writeHead(code) { this.status = code; return this; },
        end(data) { this.data = JSON.parse(data); },
    };
    const run = ["/traffic/limit", "/traffic/wrq-limit", "/traffic/rollout"].includes(route) ? administer : preflight;
    await run(req, res, route, call);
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

test("DNS writer is locked when absent and keeps 47 enabled across manual changes", async () => {
    const requestId = require("node:crypto").randomUUID();
    const call = (v, rpc) => check({ ...v, requestId }, rpc, "/traffic/rollout");
    const launch = { expected: 0, secondaryPercent: 10 };
    for (const bad of [{ ...launch, expected: 10 }, { ...launch, name: "another" },
        ...[-1, 1.25, 100, "20", null].flatMap(n => [{...launch, secondaryPercent: n}, {...launch, expected: n}])]) {
        assert.equal((await call(bad, () => assert.fail())).status, 400);
    }
    assert.equal((await call(launch, () => { throw new Error("no writer"); })).status, 423);
    for (const target of [launch, { expected: 10, secondaryPercent: 20 }, { expected: 20, secondaryPercent: 99 },
        { expected: 99, secondaryPercent: 1 }, { expected: 1, secondaryPercent: 0 }]) {
        const res = await call(target, (socket, path, body) => {
            assert.equal(socket, "rollout");
            if (path === "/status") return { code: 200, data: { enabled: true } };
            assert.equal(path, "/apply");
            assert.deepEqual(body, { ...target, requestId });
            return { code: 200, data: { ...target, primaryPercent: 100 - target.secondaryPercent, internal: "omit" } };
        });
        assert.equal(res.status, 200);
        assert.deepEqual(res.data, { primaryPercent: 100 - target.secondaryPercent, secondaryPercent: target.secondaryPercent });
    }
    const write = reply => call(launch, (_, path) => path === "/status" ? { code: 200, data: { enabled: true } } : reply);
    assert.equal((await write({ code: 409 })).status, 409);
    assert.equal((await write({ code: 200, data: { primaryPercent: 80, secondaryPercent: 20 } })).status, 503);
});

test("concurrent previews are isolated, locked and only return approved fields", async () => {
    const inspect = async (path, data) => {
        assert.equal(path, "/preview");
        return { code: 200, data: { ...data, locked: true, reason: "acceptance_required",
            primaryPercent: 100 - data.secondaryPercent, internal: "fixture" } };
    };
    await Promise.all([0, 5, 25, 100].map(async secondaryPercent => {
        const res = await check({ secondaryPercent, expected: 0 }, inspect);
        assert.equal(res.status, 200);
        assert.deepEqual(res.data, { locked: true, reason: "acceptance_required",
            primaryPercent: 100 - secondaryPercent, secondaryPercent, expected: 0 });
    }));
});

test("no downstream calls for apply, stale requests, malformed input or arbitrary targets", async () => {
    let calls = 0;
    const conflict = () => { calls++; return { code: 409 }; };
    const good = { secondaryPercent: 5, expected: 0 };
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
