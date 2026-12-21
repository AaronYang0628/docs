const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { randomUUID } = require("node:crypto");
const { projectFleet, resources, dnsIds } = require("./fleet.cjs");
const { administer, preflight, installedNames } = require("./control.cjs");
const { project } = require("./configuration.cjs");
const { capacityPlan, relayCapacity, drainDraft } = require("./capacity.js");

const ids = ["47", "115", "120", "e04", "e05", "e06", "e07", "e08", "e09", "e10"];
const revision = "b".repeat(64);
const nodes = ids.map((id, i) => ({ id, address: i ? `192.0.2.${i}` : "47.110.67.161",
    dns: true, mode: i ? "relay" : "passthrough", mbps: i ? 3 : 10, plannedMbps: 3 }));
const fleet = projectFleet({ revision, nodes });
const expected = Object.fromEntries(ids.map(id => [id, 10]));
const target = { ...expected, "47": 15, e04: 0, e10: 15 };

async function send(route, input, rpc, inv = fleet) {
    const raw = typeof input === "string" ? input : JSON.stringify(input);
    const req = Readable.from([raw]);
    req.method = "POST";
    req.headers = { "content-type": "application/json", "content-length": String(Buffer.byteLength(raw)) };
    const res = { writeHead(code) { this.code = code; return this; }, end(data) { this.body = JSON.parse(data); } };
    await (route === "preview" ? preflight : administer)(req, res, "/traffic/" + route, rpc, inv);
    return res;
}

test("fleet projects only permitted fields, excludes staged entries and rejects duplicate identities", () => {
    const change = fields => projectFleet({ revision, nodes: [...nodes.slice(0, -1), { ...nodes.at(-1), ...fields }] });
    assert.deepEqual(change({ recordId: "private", socket: "rollout" }), fleet);
    for (const bad of [{ id: "e04" }, { address: nodes[1].address }, { id: "../" }, { mode: "passthrough" },
        { id: "e01" }, { id: "115" }, { plannedMbps: 10 }, { mbps: 0 }]) assert.equal(change(bad), null);
    assert.deepEqual(dnsIds(change({ dns: false })), ids.slice(0, -1));
    assert.equal(projectFleet({ revision, nodes: [...nodes, { ...nodes[9], id: "e11", address: "192.0.2.11" }] }), null);
    assert.equal(new Set(nodes.map(n => resources(n).prefix)).size, 10);
});

test("allow ten-node snapshots only with complete, consistent shares and the same generation", () => {
    const snapshot = { observedAt: 1000, primary: nodes[0].address, weighted: true, ttl: 600, primaryOnly: false,
        fleet: revision, enabled: Object.fromEntries(ids.map(k => [k, target[k] > 0])), shares: target, weights: target };
    const read = change => project({ ...snapshot, ...change }, 1200, fleet);
    assert.deepEqual(read({}).weights, target);
    for (const diff of [{ fleet: "0".repeat(64) }, { weights: expected }, { shares: { ...target, e05: 0 } },
        { enabled: { ...snapshot.enabled, e04: true } }, { weights: { ...target, e11: 0 } }, { ttl: 60 }]) {
        assert.ok(!read(diff).weights);
    }
    assert.equal(project(snapshot, 400000, fleet).status, "stale");
});

test("bound ten-node drafts to the signed-in operator's current inventory and complete readback", async () => {
    const draft = { expected, target, fleet: revision };
    const result = await send("preview", draft, (path, v) => {
        assert.equal(path, "/preview");
        return { code: 200, data: { ...v, locked: true, reason: "acceptance_required" } };
    });
    assert.equal(result.code, 200);
    const body = { ...draft, requestId: randomUUID() };
    assert.ok(JSON.stringify(body).length > 256);
    const call = (status, weights) => send("rollout", body, (socket, path, v) => {
        if (socket === "auto-dns") return { code: 200, data: { enabled: false, fleet: revision } };
        assert.equal(socket, "rollout");
        if (path === "/status") return { code: 200, data: { enabled: true, nodes: ids, fleet: status } };
        assert.equal(status, revision);
        assert.deepEqual(v, body);
        return { code: 200, data: { weights } };
    });
    assert.equal((await call("c".repeat(64), target)).code, 423);
    assert.equal((await call(revision, expected)).code, 503);
    assert.deepEqual((await call(revision, target)).body, { weights: target });
    assert.equal((await send("rollout", body, (socket, path) => {
        assert.equal(path, "/status");
        return { code: 200, data: { enabled: true, fleet: revision, nodes: ids } };
    })).code, 423);
    const blocked = () => assert.fail("unexpected socket access");
    assert.equal((await send("rollout", { ...body, fleet: "a".repeat(64) }, blocked)).code, 409);
    assert.equal((await send("rollout", JSON.stringify(body).replace('"e10":10', '"e10":1,"e10":10'), blocked)).code, 400);
    assert.equal((await send("rollout", body, blocked, null)).code, 423);
});

test("automation is revision-bound, sanitizes history and permits emergency stop with missing inventory", async () => {
    const start = { fleet: revision, enabled: true, revision: 5 };
    const record = { at: 1800000000000, reason: "故障避让", from: expected, to: target };
    const rpc = async (socket, path, body) => {
        assert.deepEqual([socket, path], ["auto-dns", "/mode"]);
        return { code: 200, data: { enabled: body.enabled, fleet: revision, revision: 6,
            history: [{ ...record, untrusted: "drop" }], reason: "已核对", paused: ["e04", "unknown"] } };
    };
    const res = await send("auto-dns", start, rpc);
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.history, [record]);
    assert.deepEqual(res.body.paused, ["e04"]);
    assert.equal((await send("auto-dns", { ...start, fleet: "x" }, assert.fail)).code, 409);
    assert.equal((await send("auto-dns", { ...start, target }, assert.fail)).code, 400);
    assert.equal((await send("auto-dns", { enabled: true }, assert.fail)).code, 400);
    assert.equal((await send("auto-dns", { enabled: false }, rpc, null)).body.enabled, false);
});

test("per-node limits never reach a foreign or unregistered socket", async () => {
    const input = { limit: 14, revision: 4 };
    const seen = [];
    const rpc = socket => {
        seen.push(socket);
        return { code: 202, data: { limit: 14, revision: 5, synced: false } };
    };
    for (const id of ids.slice(1)) {
        assert.equal((await send(`nodes/${revision}/${id}/limit`, input, rpc)).code, 202);
    }
    for (const path of [`nodes/${revision}/47/limit`, `nodes/${revision}/e11/limit`,
        `nodes/${revision}/../limit`, `nodes/${"f".repeat(64)}/e04/limit`]) {
        assert.ok([404, 409].includes((await send(path, input, rpc)).code));
    }
    assert.deepEqual(seen, ["limit", "limit-wrq", ...ids.slice(3).map(id => "limit-" + id)]);
    const primary = projectFleet({ revision, nodes: [{ ...nodes[0], mode: "relay" }, ...nodes.slice(1)] });
    assert.equal((await send(`nodes/${revision}/47/limit`, input, rpc, primary)).code, 202);
    assert.equal(seen.at(-1), "limit-p47");
});

test("emergency primary bypass has no DNS dependency and cannot enable an unaccepted edge", async () => {
    const ticket = "d".repeat(32);
    const off = { mode: "passthrough" };
    const on = { mode: "compressed", ticket };
    const sendMode = (v, call) => send("primary-mode", v, call, null);
    for (const change of [{ mode: "compressed" }, { ...off, id: "120" }, { ...on, target }, { mode: "fallback" }]) {
        assert.equal((await sendMode(change, assert.fail)).code, 400);
    }
    assert.equal((await sendMode(on, async () => ({ code: 423 }))).code, 423);
    assert.equal((await sendMode(off, async () => ({ code: 200, data: { mode: "fallback", ticket: null } }))).code, 503);
    const result = await sendMode(off, async (socket, path, v) => {
        assert.deepEqual([socket, path, v], ["primary-mode", "/mode", off]);
        return { code: 200, data: { ...off, ticket: null, raw: "omit" } };
    });
    assert.deepEqual(result.body, { ...off, ticket: null });
});

test("a pending slot has no DNS identity, no SSH inputs and must match both revisions", async () => {
    const small = projectFleet({ revision, nodes: nodes.slice(0, 3) });
    const req = { action: "add", address: "11.22.33.44", mbps: 3, revision: 1, fleet: revision };
    const pending = [{ id: "e04", address: req.address, mbps: 3 }];
    const reserve = async (socket, path, input) => {
        assert.deepEqual([socket, path, input], ["members", "/members", req]);
        return { code: 200, data: { fleet: revision, revision: 2, pending: [{ ...pending[0], recordId: "123" }] } };
    };
    const ok = await send("members", req, reserve, small);
    assert.equal(ok.code, 200);
    assert.deepEqual(ok.body.pending, pending);
    const invalid = (input, rpc = assert.fail) => send("members", input, rpc, small);
    assert.equal((await invalid({ ...req, alias: "ecs-99" })).code, 400);
    assert.equal((await invalid({ ...req, fleet: "a".repeat(64) })).code, 409);
    assert.equal((await invalid(req, async () => ({ code: 200, data: { fleet: revision, revision: 1, pending } }))).code, 503);
    assert.equal((await invalid({ action: "cancel", id: "120", revision: 2, fleet: revision })).code, 400);
});

test("onboarding uses only pending slots and strips worker-only fields", async () => {
    const small = projectFleet({ revision, nodes: nodes.slice(0, 3) });
    const req = { action: "preflight", id: "e04", fleet: revision, revision: 3 };
    const pending = [{ id: "e04", address: "11.22.33.44", mbps: 3 }];
    const job = { action: req.action, status: "queued", at: Date.now() };
    const rpc = async () => ({ code: 200, data: { fleet: revision, revision: 4, pending,
        jobs: { e04: { ...job, plan: "private", token: "private" } } } });
    for (const extra of [{ alias: "ecs-99" }, { command: "id" }, { id: "47" }, { action: "claim" }]) {
        assert.equal((await send("members", { ...req, ...extra }, assert.fail, small)).code, 400);
    }
    assert.deepEqual((await send("members", req, rpc, small)).body.jobs, { e04: job });
    assert.deepEqual(await installedNames(small, rpc), { revision: 4, aliases: {} });
    assert.equal((await send("members", { ...req, action: "deploy" }, rpc, small)).code, 503);
});

test("operator renames use stable IDs and viewer projection excludes all pending metadata", async () => {
    const small = projectFleet({ revision, nodes: nodes.slice(0, 3) });
    const req = { action: "rename", id: "115", alias: "杭州 A", revision: 2, fleet: revision };
    const data = { fleet: revision, revision: 3, pending: [{ id: "e04", address: "11.22.33.44", mbps: 3 }],
        aliases: { "115": "杭州 A", e04: "备用节点" } };
    const rpc = async (socket, path, input) => {
        assert.deepEqual([socket, path], ["members", "/members"]);
        if (input) assert.deepEqual(input, req);
        return { code: 200, data };
    };
    assert.equal((await send("members", req, rpc, small)).code, 200);
    assert.deepEqual(await installedNames(small, rpc), { revision: 3, aliases: { "115": "杭州 A" } });
    for (const alias of ["120", "E04", "<b>test", "47.1.2.3", "a\nb", "x".repeat(17)]) {
        assert.equal((await send("members", { ...req, alias }, assert.fail, small)).code, 400);
    }
    data.aliases["115"] = "其他";
    assert.equal((await send("members", req, rpc, small)).code, 503);
    data.aliases["115"] = "备用节点";
    assert.equal(await installedNames(small, rpc), null);
    assert.equal(await installedNames(small, async () => { throw Error(); }), null);
});

test("drain keeps 47 and paused nodes fixed and refuses stale, saturated or unhealthy recipients", () => {
    const now = 1800000000000;
    const small = projectFleet({ revision, nodes: nodes.slice(0, 4) });
    const weights = Object.freeze({ "47": 40, "115": 30, "120": 30, e04: 0 });
    const hosts = Object.fromEntries(["115", "120", "e04"].map(id => [id, {
        at: now, memoryState: "normal", latest: { limit: 24, active: 1 }, totals: { originLimit: 24, originActive: 6 },
        history: Array.from({ length: 121 }, (_, i) =>
            [now - 10000 * (120 - i), 2, 1, 0, 1, 1, 20, 1, id === "115" ? 2.7 : 0.5, 2, 24, 0, 0, 0, 0, 0]),
    }]));
    const drain = () => drainDraft("115", small, weights, hosts, now);
    assert.ok(Math.abs(relayCapacity(small, weights, hosts, now).spread - 0.65) < 1e-6);
    assert.deepEqual(drain(), { "47": 40, "115": 0, "120": 60, e04: 0 });
    const receiver = hosts["120"];
    receiver.totals.originActive = 14;
    assert.equal(drain(), null);
    receiver.totals.originActive = 6;
    receiver.history[3][11] = 1;
    assert.equal(drain(), null);
    receiver.history[3][11] = 0;
    receiver.at -= 36000;
    assert.equal(relayCapacity(small, weights, hosts, now).spread, null);
    assert.equal(drain(), null);
});

test("capacity planning uses the long-term 3M budget and only distributes to healthy active relays", () => {
    const now = 1800000000000;
    const hosts = Object.fromEntries(ids.map(id => [id, {
        at: now, memoryState: "normal", latest: { limit: 24 }, totals: { originLimit: 24, wgUp: 1, sshUp: 1 },
        history: Array.from({ length: 121 }, (_, i) =>
            [now - 10000 * (120 - i), 2, 1, 0, 1, 1, 20, 1, id === "47" ? 2.8 : 0.5, 2, 24, 0, 0, 0, 0, 0]),
    }]));
    const weights = Object.freeze({ ...expected, "47": 20, e04: 0 });
    const plan = () => capacityPlan(fleet, weights, hosts, now).target;
    const result = plan();
    assert.equal(result["47"], 15);
    assert.equal(result.e04, 0);
    assert.equal(Object.values(result).reduce((a, b) => a + b), 100);
    assert.equal(Object.values(result).filter(n => n === 11).length, 5);
    for (const row of hosts["47"].history) row[8] = 0.2;
    for (const row of hosts["120"].history) row[9] = 23;
    assert.equal(plan()["47"], 20);
    assert.equal(plan()["120"], 5);
    hosts.e08.history[9][12] = null;
    assert.equal(plan(), null);
    hosts.e08.history[9][12] = 1;
    assert.equal(plan(), null);
    assert.match(capacityPlan(fleet, weights, hosts, now).reason, /e08 回源转发失败 1 次/);
    hosts.e08.history[9][12] = 0;
    hosts.e08.at -= 36000;
    assert.equal(plan(), null);
    hosts.e08.at = now;
    hosts.e08.totals.originLimit = 12;
    assert.equal(plan(), null);
});
