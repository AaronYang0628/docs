const { test } = require("node:test");
const assert = require("node:assert/strict");
const sim = require("./simulation.js");

test("锁定 47 在刷新、探测异常、入口恢复后仍有效；缓存请求逐步退出", () => {
    let state = sim.init();
    sim.apply(state, "manual", 0);
    state = JSON.parse(JSON.stringify(state));
    sim.setHealth(state, 0, "down");
    sim.advance(state, 4);
    assert.equal(state.weight, 0);
    assert.ok(state.history.at(-1).requests[1] > 0);
    sim.setHealth(state, 0, "up");
    sim.advance(state, 12);
    assert.equal(state.history.at(-1).requests[1], 0);
    assert.equal(state.mode, "manual");
    sim.apply(state, "auto");
    assert.equal(state.weight, 5);
    sim.advance(state, 3);
    assert.equal(state.weight, 30);
});

test("短暂慢请求不触发调权；持续高延迟降权，故障摘除，恢复先小流量", () => {
    const state = sim.init();
    sim.setHealth(state, 1, "slow");
    sim.advance(state, 2);
    assert.equal(state.weight, 30);
    sim.advance(state, 1);
    assert.equal(state.weight, 10);
    sim.setHealth(state, 1, "down");
    sim.advance(state, 3);
    assert.equal(state.weight, 0);
    sim.setHealth(state, 1, "slow");
    sim.advance(state, 6);
    assert.equal(state.weight, 0);
    sim.setHealth(state, 1, "up");
    sim.advance(state, 4);
    assert.equal(state.weight, 0);
    sim.advance(state, 1);
    assert.equal(state.weight, 5);
});

test("监测缺失或共同故障时不自动切流，禁止手动加权到异常入口", () => {
    const state = sim.init();
    sim.setHealth(state, 0, "unknown");
    sim.setHealth(state, 1, "down");
    sim.advance(state, 10);
    sim.setHealth(state, 0, "down");
    sim.advance(state, 10);
    assert.equal(state.weight, 30);
    for (const invalid of [-1, 0, 100, 101, NaN, "20"]) {
        assert.throws(() => sim.apply(state, "manual", invalid));
    }
    assert.equal(state.mode, "auto");
    assert.equal(state.weight, 30);
});

test("常规入口出错时只给健康入口加权；手动自定义比例始终优先", () => {
    const state = sim.init();
    sim.setHealth(state, 0, "down");
    sim.advance(state, 3);
    assert.equal(state.weight, 100);
    sim.setHealth(state, 0, "up");
    sim.apply(state, "manual", 43);
    sim.advance(state, 60);
    assert.equal(state.weight, 43);
    assert.ok(state.history.at(-1).requests.every(v => v > 0));
});
