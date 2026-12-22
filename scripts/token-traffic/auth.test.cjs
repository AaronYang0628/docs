const { test } = require("node:test");
const assert = require("node:assert/strict");
const { guard } = require("./auth.cjs");
const { assets, handler } = require("./observer.cjs");

const origin = "https://uptime.72602.space";
const login = { origin, "x-traffic-session": "1", authorization: "Bearer unit.test.fixture" };
const files = assets();
const nodeLimit = `/traffic/nodes/${"a".repeat(64)}/e04/limit`;

function app(verify, operator) {
    const serve = handler(files, guard(verify, operator));
    return async (url, method = "GET", headers = {}) => {
        const res = {
            headers: {},
            setHeader(k, v) { this.headers[k] = v; },
            writeHead(status, h) { this.status = status; Object.assign(this.headers, h); return this; },
            end(body) { this.body = body; },
        };
        await serve({ url, method, headers }, res);
        return res;
    };
}

test("anonymous and unrecognized sessions never receive HTML, assets or DNS samples", async () => {
    const request = app(() => assert.fail("no Kuma login for ordinary GET"));
    for (const url of [...files.keys(), "/traffic", "/traffic/lab", "/traffic/dns.json", "/traffic/dispatch.json", "/traffic/load.json", "/traffic/incidents.json", "/traffic/primary-load.json", "/traffic/control", "/traffic/preview", "/traffic/apply", "/traffic/limit", "/traffic/rollout", "/traffic/wrq-load.json", "/traffic/wrq-incidents.json", "/traffic/wrq-limit"]) {
        for (const method of ["GET", "HEAD"]) {
            const res = await request(url + "?test=1", method, { cookie: "__Host-uptime-traffic=unknown" });
            assert.equal(res.status, ["/traffic", "/traffic/", "/traffic/lab", "/traffic/lab/"].includes(url) ? 302 : 401);
            if (res.status === 302) assert.match(res.headers.Location, /^\/dashboard\?traffic=(lab|dns)$/);
            assert.equal(res.body, undefined);
            assert.equal(res.headers["Cache-Control"], "no-store");
        }
    }
});

test("gateway and rollout writes require a verified pinned operator and same-origin control header", async () => {
    for (const admin of [false, true]) {
        const request = app(() => true, () => admin);
        const auth = await request("/traffic/session", "POST", login);
        const cookie = auth.headers["Set-Cookie"].split(";")[0];
        assert.equal((await request("/traffic/primary-mode", "POST", { cookie, origin, "x-traffic-control": "1" })).status, 405);
        assert.equal((await request("/traffic/primary-mode", "GET", { cookie })).status, 404);
        for (const path of ["/traffic/limit", "/traffic/wrq-limit", "/traffic/rollout", "/traffic/members", "/traffic/auto-dns", nodeLimit]) {
            assert.equal((await request(path, "POST")).status, 401);
            assert.equal((await request(path, "POST", { cookie, origin })).status, 403);
            assert.equal((await request(path, "POST", { cookie, origin: "https://example.org", "x-traffic-control": "1" })).status, 403);
            assert.equal((await request(path, "POST", { cookie, origin, "x-traffic-control": "1" })).status,
                admin ? (path === nodeLimit ? 409 : 400) : 403);
        }
    }
});

test("only a verified operator session can request incident identifiers", async () => {
    for (const admin of [false, true]) {
        const authorize = guard(() => true, () => admin);
        let cookie;
        await authorize({ method: "POST", headers: login }, {
            writeHead(code, headers) {
                assert.equal(code, 204);
                cookie = headers["Set-Cookie"].split(";")[0];
                return this;
            },
            end() {},
        }, "/traffic/session");
        const req = { method: "GET", headers: { cookie, "x-traffic-admin": "1" } };
        assert.equal(await authorize(req, {}, "/traffic/incidents.json"), true);
        assert.equal(req.trafficAdmin, admin);
    }
});

test("missing origin, invalid login and Kuma outage fail closed", async () => {
    for (const [verify, status] of [[() => false, 401], [() => null, 503], [() => { throw new Error(); }, 503]]) {
        const request = app(verify);
        const result = await request("/traffic/session", "POST", login);
        assert.equal(result.status, status);
        assert.equal(result.headers["Set-Cookie"], undefined);
        assert.equal((await request("/traffic/session", "POST", { ...login, origin: "" })).status, 403);
        assert.equal((await request("/traffic/session", "POST", { ...login, origin: "https://example.com" })).status, 403);
    }
});

test("verified session covers all routes, expires, and can be explicitly revoked", async t => {
    t.mock.timers.enable({ apis: ["Date"], now: 100000 });
    const request = app(() => true);
    const session = async () => {
        const result = await request("/traffic/session", "POST", login);
        assert.equal(result.status, 204);
        const header = result.headers["Set-Cookie"];
        for (const attribute of ["HttpOnly", "Secure", "SameSite=Strict", "Path=/", "Max-Age=300"]) {
            assert.ok(header.includes(attribute));
        }
        return { cookie: header.split(";")[0] };
    };
    const auth = await session();
    for (const url of ["/traffic/preview", "/traffic/apply"]) {
        assert.equal((await request(url, "POST")).status, 401);
        assert.equal((await request(url, "POST", { ...auth, origin })).status, 403);
        assert.equal((await request(url, "POST", { ...auth, origin: "https://example.org", "x-traffic-control": "1" })).status, 403);
    }
    assert.equal((await request("/traffic/apply", "POST", { ...auth, origin, "x-traffic-control": "1" })).status, 423);
    for (const url of [...files.keys(), "/traffic/dns.json", "/traffic/load.json", "/traffic/incidents.json", "/traffic/primary-load.json"]) {
        assert.equal((await request(url, "GET", auth)).status, 200);
        assert.equal((await request(url, "POST", auth)).status, 405);
    }
    await request("/traffic/session", "POST", { ...auth, origin, "x-traffic-session": "1" });
    assert.equal((await request("/traffic/dns.json", "GET", auth)).status, 401);
    const next = await session();
    t.mock.timers.tick(301000);
    assert.equal((await request("/traffic/lab/", "GET", next)).status, 302);
});
