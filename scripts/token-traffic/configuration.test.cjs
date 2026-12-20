const { test } = require("node:test");
const assert = require("node:assert/strict");
const { project } = require("./configuration.cjs");

const now = 1800000000000;
const single = {
    observedAt: now, primary: "47.110.67.161", primaryOnly: true, secondaryEnabled: false,
    weighted: false, ttl: 600, primaryPercent: 100, secondaryPercent: 0, error: null,
};

test("three-entry config uses all percentages and refuses drift, lost or additional nodes", () => {
    const weights = { "47": 60, "115": 30, "120": 10 };
    const three = { ...single, primaryOnly: false, weighted: true, secondaryEnabled: true, wrqEnabled: true,
        primaryPercent: 60, secondaryPercent: 30, wrqPercent: 10, weights, recordId: "private" };
    const ok = project(three, now);
    assert.deepEqual(ok.weights, weights);
    assert.equal(ok.status, "canary");
    assert.equal(ok.recordId, undefined);
    for (const diff of [{ ttl: 100 }, { wrqEnabled: false }, { weighted: false },
        { weights: { ...weights, "120": 5 } }, { weights: { ...weights, other: 0 } }, { weights: undefined }]) {
        assert.equal(project({ ...three, ...diff }, now).weights, null);
    }
    assert.equal(project({ ...three, wrqPercent: 9 }, now).status, "unknown");
    const paused = project({ ...three, primaryPercent: 90, secondaryPercent: 0, secondaryEnabled: false,
        weights: { "47": 90, "115": 0, "120": 10 } }, now);
    assert.equal(paused.weights["120"], 10);
});

test("display the provider configuration independently of DNS sampling; exclude private fields", () => {
    assert.deepEqual(project({ ...single, recordId: "fixture" }, now), {
        status: "primary", observedAt: now, primaryPercent: 100, secondaryPercent: 0,
        weighted: false, ttl: 600,
    });
    const alternate = { ...single, primaryOnly: false, weighted: true, secondaryEnabled: true,
        primaryPercent: 95, secondaryPercent: 5 };
    assert.equal(project(alternate, now).status, "canary");
    for (const secondaryPercent of [1, 20, 30, 50, 99]) {
        assert.equal(project({ ...alternate, primaryPercent: 100 - secondaryPercent, secondaryPercent }, now).status, "canary");
    }
    for (const secondaryPercent of [0, 3.5, 100]) {
        assert.equal(project({ ...alternate, primaryPercent: 100 - secondaryPercent, secondaryPercent }, now).status, "changed");
    }
    const canary = { ...alternate, primaryPercent: 90, secondaryPercent: 10 };
    assert.equal(project(canary, now).status, "canary");
    assert.equal(project({ ...canary, weighted: false }, now).status, "changed");
    assert.equal(project({ ...canary, ttl: 60 }, now).status, "changed");
});

test("missing, inconsistent or stale provider results cannot assert 47 is exclusive", () => {
    assert.deepEqual(project(null, now), { status: "unknown" });
    for (const bad of [{ observedAt: null }, { error: "failed" }, { primary: "unknown" }, { secondaryEnabled: true },
        { secondaryPercent: 1 }, { primaryPercent: null }, { observedAt: now + 60000 }]) {
        assert.deepEqual(project({ ...single, ...bad }, now), { status: "unknown" });
    }
    assert.deepEqual(project(single, now + 361000), { status: "stale" });
});
