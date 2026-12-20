const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { preflight } = require("./control.cjs");

async function check(input, call, route = "/traffic/preview") {
    const body = JSON.stringify(input);
    const req = Readable.from([body]);
    req.method = "POST";
    req.headers = { "content-type": "application/json", "content-length": String(body.length) };
    const res = {
        writeHead(code) { this.status = code; return this; },
        end(data) { this.data = JSON.parse(data); },
    };
    await preflight(req, res, route, call);
    return res;
}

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
