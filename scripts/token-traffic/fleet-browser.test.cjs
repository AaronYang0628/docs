"use strict";

// Opt in with CHROMIUM=/path/to/chromium. Only the self-contained fixture
// is served, on an ephemeral loopback port. No access to production routes.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { createServer } = require("node:http");
const { page } = require("./fleet-demo.cjs");

async function exercise(count) {
    const el = id => document.getElementById(id);
    const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
    const tick = () => new Promise(resolve => setTimeout(resolve, 50));
    window.confirm = () => true;
    try {
        for (let i = 0; i < 10 && el("open-members").hidden; i++) await tick();
        assert(document.querySelectorAll(".compare-card").length === count, "cards");
        assert(document.querySelectorAll("#compare-plots path").length === count * 4, "charts");
        assert(document.querySelectorAll("#sliders input").length === count - 1, "sliders");
        assert(el("capacity-plan").textContent.includes("115 较忙"), "capacity plan");
        assert(el("pool-pressure").textContent.includes("最高 · 115"), "recent pressure");
        assert(el("dispatch-mode").textContent.includes("公网直连"), "real routing mode");
        assert(el("dispatch-summary").textContent.includes("115 最高"), "probe-free imbalance");
        assert(el("dispatch-ready").textContent.includes(`${count*(count-1)}/${count*(count-1)}`), "ready links");
        const dispatch = name => document.querySelector(`[data-dispatch="${name}"]`).click();
        dispatch("matrix");
        assert(el("dispatch-summary").textContent.includes("跨机 20 次"), "worker attribution");
        el("dispatch-window").value = "5";
        el("dispatch-window").dispatchEvent(new Event("change"));
        assert(el("dispatch-summary").textContent.includes("跨机 5 次"), "matrix window");
        assert(document.documentElement.scrollWidth <= innerWidth, "matrix overflow");
        dispatch("errors");
        assert(el("dispatch-table").textContent.includes("3 秒"), "feed age");
        dispatch("volume");
        assert(!el("open-members").hidden, "operator access");
        el("open-members").click();
        await tick();
        assert(el("register-member").disabled === (count === 10), "slot limit");
        assert(document.documentElement.scrollWidth <= innerWidth, "members overflow");
        const rename = async (id, name) => {
            document.querySelector(`[data-rename="${id}"]`).click();
            assert(el("alias-editor").open, "edit alias");
            el("alias-input").value = name;
            el("alias-save").click();
            await tick();
            assert(!el("alias-editor").open, "saved alias");
        };
        const alias = "杭州西湖节点-ABCDEFGHI";
        await rename("115", alias);
        for (const key of ["member-list", "host-115", "host-legend", "pool-pressure", "capacity-plan", "sliders",
            "current-shares", "sample-shares", "validations", "draft", "compare-plots", "dispatch-table"]) {
            assert(el(key).textContent.includes(alias), "missing alias: " + key);
        }
        assert(document.documentElement.scrollWidth <= innerWidth, "alias overflow");
        el("pause-115").click();
        await rename("47", "主站");
        assert(el("primary-only").textContent.includes("主站") && el("slider-115").value === "0", "keep draft");
        assert(!el("primary-mode") && !el("primary-enable") && !el("primary-bypass"), "read-only routing");
        assert(el("pressure-period").textContent.includes(`${count}/${count}`), "primary in comparison");
        el("rollout-apply").click();
        await tick();
        assert(el("confirm-rollout").open && el("confirm-to").textContent.includes(`${alias} · 0%`) &&
            el("confirm-note").textContent.includes(alias), "alias in confirmation");
        el("rollout-cancel").click();
        el("reset-draft").click();
        await rename("115", "");
        await rename("47", "");
        assert(el("host-115").textContent.includes("115 · 压缩") && !el("current-shares").textContent.includes(alias), "restore IDs");
        if (count === 3) {
            el("member-ip").value = "192.0.2.4";
            el("register-member").click();
            await tick();
            assert(el("member-list").textContent.includes("e04") && !el("slider-e04"), "registration only");
            await rename("e04", "备用节点");
            assert(el("member-list").textContent.includes("备用节点") && !el("slider-e04"), "pending alias");
            document.querySelector('[data-task="preflight"]').click();
            await tick();
            assert(el("member-list").textContent.includes("预检通过"), "preflight result");
            document.querySelector('#member-list [data-slot="e04"]').click();
            await tick();
            assert(!document.querySelector('[data-rename="e04"]'), "cancel reservation");
            el("member-ip").value = "192.0.2.5";
            el("register-member").click();
            await tick();
            document.querySelector('[data-task="preflight"]').click();
            await tick();
            document.querySelector('[data-task="deploy"]').click();
            await tick();
            assert(el("member-list").textContent.includes("健康验收通过") && !el("slider-e05") &&
                !document.querySelector('[data-slot="e05"]'), "healthy, locked, no DNS");
            assert(document.documentElement.scrollWidth <= innerWidth, "commissioning overflow");
            document.querySelector('#member-list [data-slot="115"]').click();
            assert(el("slider-115").value === "0" && el("slider-120").value === "90", "drain draft");
            assert(el("preview-result").textContent.includes("115：40% → 0%，120：50% → 90%"), "pause details");
            assert(el("current-shares").textContent.includes("115 · 40%") && !el("confirm-rollout").open, "no publish");
            el("reset-draft").click();
            assert(!el("preview-result").textContent && el("slider-115").value === "40", "discard pause preview");
            assert(document.querySelectorAll("#slb-demo details").length === 7, "SLB cases");
            const split = [...document.querySelectorAll("#slb-demo details[open] b")].map(n => n.textContent);
            assert(split.join(",") === "12,17,19,0", "SLB skew");
            const skew = [...document.querySelectorAll("#slb-demo details")].find(d => d.textContent.includes("18/24"));
            skew.querySelector("summary").click();
            assert(skew.open && skew.textContent.includes("120 占用 16/24") && skew.textContent.includes("8.3 个百分点"), "pressure gap");
        }
        assert(document.documentElement.scrollWidth <= innerWidth, "overflow");
        const id = count === 3 ? "120" : `e${String(count).padStart(2, "0")}`;
        assert(el("slider-" + id).valueAsNumber === (count === 3 ? 50 : 10), "initial");
        el("pause-" + id).click();
        el("preview").click();
        await tick();
        assert(el("preview-result").textContent.includes("仅预览"), "preview");
        assert(el("current-shares").textContent.includes(`${id} · ${count === 3 ? 50 : 10}%`), "draft only");
        el("rollout-apply").click();
        await tick();
        assert(el("confirm-rollout").open && el("confirm-to").textContent.includes(`${id} · 0%`), "dialog");
        el("rollout-confirm").click();
        await tick();
        assert(el("current-shares").textContent.includes(`${id} · 0%`), "readback");
        const tab = async k => { document.querySelector(`[data-view="${k}"]`).click(); await tick(); };
        await tab(id);
        el("limit-select").value = "12";
        el("limit-select").dispatchEvent(new Event("change"));
        el("limit-apply").click();
        await tick();
        assert(el("limit-result").textContent.includes("已生效"), "limit sync");
        await tab("115");
        assert(el("limit-select").value === "24" && el("incident-host").textContent === "115", "isolated");
        await tab(id);
        assert(el("limit-select").value === "12" && el("incident-host").textContent === id, "paired");
        await tab("47");
        assert(!el("limit-panel").hidden && !el("web-counters").hidden && !el("relay-counters").hidden, "shared entry");
        assert(el("incident-host").textContent === "47" && el("limit-select").value === "24", "primary isolated");
        el("auto-enable").click();
        await tick();
        assert(el("primary-only").disabled && el("slider-115").disabled && !el("auto-disable").disabled, "automatic lock");
        el("auto-disable").click();
        await tick();
        assert(!el("primary-only").disabled && el("automation-history").children.length === 2, "manual takeover");
        el("primary-only").click();
        await tick();
        el("rollout-confirm").click();
        await tick();
        assert(el("provider").textContent === "仅 47", "rollback");
        document.body.textContent = "FLEET_OK";
    } catch (err) {
        document.body.textContent = `FLEET_ERROR: ${err.message}`;
    }
}

for (const [count, width] of [[3, 1366], [4, 375], [5, 1366], [5, 375], [10, 1366], [10, 375]]) {
    test(`isolated Traffic UI: ${count} entries at ${width}px`, { skip: !process.env.CHROMIUM }, async t => {
        const html = page(count, exercise, count === 3);
        const server = createServer((req, res) => {
            if (req.url !== "/") return res.writeHead(404).end();
            res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        t.after(() => server.close());
        const { stdout } = await promisify(execFile)(process.env.CHROMIUM, [
            "--headless", "--disable-background-networking", "--disable-gpu", "--no-first-run",
            `--window-size=${width},900`, "--virtual-time-budget=4000", "--dump-dom",
            `http://127.0.0.1:${server.address().port}/`,
        ], { timeout: 20000, maxBuffer: 4000000 });
        assert.equal(stdout.match(/<body>([^<]{1,160})<\/body>/)?.[1], "FLEET_OK");
    });
}
