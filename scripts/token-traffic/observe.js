"use strict";

const byId = id => document.getElementById(id);
const time = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
const summary = answers => answers.map(a => a.address).join("、") || "未收到应答";
let expected = null;
let previewing = false;
let publishing = false, unlocked = false, lastWrite = null, confirmation = null;
let writableConfig = false, viewerOnly = false, lastObservation = 0;
let fleetRevision = null, nodes = [], addressesByNode = {}, sliders = {}, all47 = {}, colors = {};
const dialog = byId("confirm-rollout");
const ratio = weights => nodes.map(id => `${id} · ${weights[id]}%`).join(" / ");
const currentWeights = () => lastWrite?.weights ?? expected;
const same = (a, b) => a === b || !!a && !!b && Object.keys(a).length === nodes.length &&
    Object.keys(b).length === nodes.length && nodes.every(id => a[id] === b[id]);

function setFleet(fleet) {
    if (fleet?.revision === fleetRevision) return;
    if (dialog.open) dialog.close();
    if (fleetRevision) byId("rollout-result").textContent = "节点清单已变化，已清除旧草稿。";
    expected = lastWrite = confirmation = null;
    writableConfig = false;
    fleetRevision = fleet?.revision ?? null;
    const entries = fleet?.nodes ?? [];
    colors = Object.fromEntries(entries.map((n, i) => [n.id, "abcdefghij"[i]]));
    nodes = entries.filter(n => n.dns).map(n => n.id);
    addressesByNode = Object.fromEntries(entries.map(n => [n.id, n.address]));
    all47 = Object.fromEntries(nodes.map(id => [id, id === "47" ? 100 : 0]));
    sliders = {};
    byId("sliders").replaceChildren();
    for (const id of nodes.filter(k => k !== "47")) {
        const row = text("div", "");
        row.className = "weight-edit " + colors[id];
        const label = text("label", id), slider = document.createElement("input");
        slider.id = label.htmlFor = "slider-" + id;
        Object.assign(slider, { type: "range", min: 0, max: 99, step: 1, value: 0, disabled: true, oninput: draft });
        const value = text("output", "—"), pause = text("button", "暂停");
        value.id = "draft-" + id;
        value.setAttribute("for", slider.id);
        pause.id = "pause-" + id;
        pause.setAttribute("aria-label", `暂停 ${id}`);
        pause.onclick = () => { slider.value = "0"; draft(); };
        sliders[id] = slider;
        row.append(label, slider, value, pause);
        byId("sliders").append(row);
    }
    for (const key of ["allocation", "split"]) {
        byId(key).querySelector("svg").replaceChildren(...nodes.map(id => {
            const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
            rect.setAttribute("class", colors[id]);
            rect.setAttribute("height", "1");
            return rect;
        }));
    }
    resetDraft();
}

function labels(container, tag, renderLabel) {
    byId(container).replaceChildren(...nodes.map((id, i) => {
        const label = text(tag, renderLabel(id, i));
        label.className = colors[id];
        label.title = addressesByNode[id];
        return label;
    }));
}

function targetWeights() {
    const target = { "47": 100 };
    for (const [id, slider] of Object.entries(sliders)) {
        target[id] = slider.valueAsNumber;
        target["47"] -= target[id];
    }
    return target;
}

function showShares(id, values) {
    const bar = byId(id);
    bar.hidden = !values;
    if (!values) return;
    let start = 0;
    bar.querySelectorAll("rect").forEach((r, i) => {
        r.setAttribute("x", String(start));
        r.setAttribute("width", String(values[i]));
        start += values[i];
    });
}

function setDraft(current) {
    for (const [id, slider] of Object.entries(sliders)) {
        slider.max = "99";
        slider.value = String(current?.[id] ?? 0);
    }
    draft();
}

function resetDraft() {
    setDraft(currentWeights());
}

window.addEventListener("traffic-draft", ({ detail }) => {
    const message = byId("member-message");
    if (viewerOnly || !writableConfig || !unlocked || !expected || lastWrite || publishing || previewing ||
        dialog.open || detail.fleet !== fleetRevision || !same(detail.expected, expected) ||
        Date.now() - lastObservation > 360000) {
        message.textContent = "当前配比尚未核实或正在发布，请刷新后重试。";
        return;
    }
    if (!same(expected, targetWeights()) && !confirm("用排空方案覆盖现有配比草稿？")) return;
    setDraft(detail.target);
    message.textContent = byId("preview-result").textContent =
        `${detail.id} 排空草稿已生成。请核对接收端余量，预检并确认后才会发布。`;
    byId("weights").scrollIntoView({ block: "start" });
});

function rolloutControls() {
    const current = currentWeights();
    const target = targetWeights();
    const ready = unlocked && writableConfig && current !== null;
    const busy = publishing || previewing;
    const button = byId("rollout-apply");
    byId("control-state").textContent = publishing ? "发布中" : ready ? "可手动发布" : viewerOnly ? "仅查看" : "发布已锁定";
    byId("control-state").classList.toggle("locked", !ready);
    for (const [id, slider] of Object.entries(sliders)) {
        slider.disabled = busy || !writableConfig || !current || !!lastWrite;
        byId("pause-" + id).disabled = slider.disabled || target[id] === 0;
    }
    byId("reset-draft").disabled = busy || !current || same(current, target);
    byId("preview").disabled = busy || !expected || !writableConfig || !!lastWrite;
    byId("primary-only").disabled = !ready || busy || same(current, all47);
    button.disabled = !ready || busy || same(current, target) || !!lastWrite;
    button.textContent = publishing ? "正在回读…" : "应用配比";
    byId("rollout-status").textContent = viewerOnly ? "仅指定的 Kuma 管理员可以修改生产解析。" :
        !unlocked ? "专用 DNS 发布服务未启用或暂不可用。预检不会写入云端。" :
        !ready ? "需要已核验的完整节点清单，启用权重合计 100，TTL 600 秒。" :
        lastWrite ? "云端已确认，等待采集快照更新。此时仍可回退至 47。" :
        "全部回退将暂停其他入口的解析。已有 DNS 缓存和长连接仍会继续访问。";
    if (confirmation && (!ready || !same(confirmation.expected, current))) {
        confirmation = null;
        dialog.close();
        byId("rollout-result").textContent = "当前配置或发布权限已变化，请重新确认。";
    }
}

async function ask(target) {
    const from = currentWeights();
    if (!unlocked || !writableConfig || publishing || previewing || !from || same(from, target) || target["47"] < 1) return;
    const fleet = fleetRevision;
    // Immediately after a confirmed write the snapshot may still be behind.
    // Only emergency rollback may use the publisher's fresher readback.
    if (lastWrite ? !same(target, all47) : !await preview(target)) return;
    if (!unlocked || !writableConfig || fleetRevision !== fleet || !same(from, currentWeights())) return;
    confirmation = { fleet, expected: from, target, requestId: crypto.randomUUID() };
    byId("confirm-from").textContent = "当前：" + ratio(from);
    byId("confirm-to").textContent = "目标：" + ratio(target);
    byId("confirm-note").textContent = same(target, all47) ?
        "全部流量将集中到共享入口 47，请核对可用带宽。其他网关继续服务已有连接。" :
        "生效后权威 DNS 将按新比例应答。递归缓存与现有连接会延迟实际流量变化。";
    byId("rollout-confirm").textContent = same(target, all47) ? "确认回退" : "确认应用";
    dialog.showModal();
}
byId("rollout-apply").onclick = () => ask(targetWeights());
byId("primary-only").onclick = () => ask(all47);
byId("rollout-cancel").onclick = () => { confirmation = null; dialog.close(); };
dialog.oncancel = () => { confirmation = null; };
byId("rollout-confirm").onclick = async () => {
    if (!confirmation || !unlocked || !writableConfig || publishing || !same(confirmation.expected, currentWeights())) return;
    const payload = confirmation;
    const target = payload.target;
    confirmation = null;
    dialog.close();
    publishing = true;
    rolloutControls();
    byId("preview-result").textContent = "";
    const result = byId("rollout-result");
    result.textContent = "正在校验生产配置并回读，请勿重复操作…";
    try {
        const res = await fetch("rollout", { method: "POST", mode: "same-origin", credentials: "same-origin",
            redirect: "error", signal: AbortSignal.timeout(62000),
            headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" },
            body: JSON.stringify(payload) });
        if (res.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
        const data = await res.json();
        if (res.status === 409) {
            result.textContent = data.reason === "health_check_failed" ?
                "入口健康检查未通过，未执行调权。" : "配置冲突或重复提交，请刷新并核对云端配比。";
            return;
        }
        if (res.status === 423 || res.status === 403) {
            unlocked = false;
            result.textContent = "当前无法发布，请检查管理员权限和发布服务。";
            return;
        }
        if (res.status === 502 && data.reason === "previous_restored") {
            lastWrite = { after: lastObservation, weights: payload.expected };
            resetDraft();
            result.textContent = "发布失败，已回读确认恢复至原配比。";
            return;
        }
        if (!res.ok || !same(data.weights, target)) throw new Error();
        lastWrite = { after: lastObservation, weights: target };
        resetDraft();
        result.textContent = `云端已回读 ${ratio(target)}。DNS 缓存稍后更新。`;
    } catch {
        result.textContent = "未确认发布结果。请核对最新云端配置，勿重复提交。";
    } finally {
        publishing = false;
        rolloutControls();
        refresh();
    }
};

function draft() {
    const target = targetWeights();
    for (const id of Object.keys(sliders)) {
        sliders[id].max = String(target[id] + target["47"] - 1);
        byId("draft-" + id).textContent = currentWeights() ? `${target[id]}%` : "—";
    }
    byId("draft").textContent = currentWeights() ? ratio(target) : "等待有效配置";
    byId("preview-result").textContent = "";
    rolloutControls();
}

async function preview(target = targetWeights()) {
    if (previewing || expected === null) return;
    const payload = { fleet: fleetRevision, expected, target };
    previewing = true;
    rolloutControls();
    const result = byId("preview-result");
    result.textContent = "正在核对最新快照…";
    try {
        const response = await fetch("preview", {
            method: "POST", credentials: "same-origin", mode: "same-origin", redirect: "error",
            headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" },
            body: JSON.stringify(payload), signal: AbortSignal.timeout(5000),
        });
        if (response.status === 401) {
            location.replace("/dashboard?traffic=dns");
            return;
        }
        if (response.status === 409) {
            result.textContent = "云端配置已变化，请刷新后重新预检。";
            return;
        }
        const data = await response.json();
        if (!response.ok || data.locked !== true) throw new Error("unavailable");
        if (payload.fleet !== fleetRevision || data.fleet !== fleetRevision || !same(payload.expected, expected) ||
            !same(data.expected, expected) || !same(target, data.target) || (!same(target, all47) && !same(targetWeights(), target))) {
            result.textContent = "目标或快照已变化，请重新校验。";
            return;
        }
        result.textContent = `配比已校验：${ratio(data.target)}。仅预览，未生效。`;
        return true;
    } catch {
        result.textContent = "预检不可用，未更改解析。";
    } finally {
        previewing = false;
        rolloutControls();
    }
}
function text(tag, value) {
    const el = document.createElement(tag);
    el.textContent = value;
    return el;
}

function showConfiguration(config, latest) {
    if (!fleetRevision || (config?.status !== "stale" && config?.fleet !== fleetRevision)) config = null;
    const primary = config?.status === "primary";
    const canary = config?.status === "canary";
    const known = primary || canary || config?.status === "changed";
    const next = primary || canary ? config.weights ?? null : null;
    writableConfig = next !== null && config.weighted === true && config.ttl === 600;
    if (known) lastObservation = config.observedAt;
    if (lastWrite && known && config.observedAt > lastWrite.after) {
        if (!same(next, lastWrite.weights)) byId("rollout-result").textContent = "采集结果与上次发布不同，请核对当前配比。";
        lastWrite = null;
    }
    if (!same(expected, next)) {
        expected = next;
        resetDraft();
    }
    rolloutControls();
    const shares = known ? nodes.map(id => config.shares[id]) : null;
    const allowed = nodes.filter((_, i) => shares?.[i] > 0).map(id => addressesByNode[id]);
    const confirmed = latest?.results.length === 2 && latest.results.every(r =>
        r.answers.length === 1 && allowed.includes(r.answers[0].address) &&
        (config?.ttl == null || config.ttl === r.answers[0].ttl));
    byId("rollout-stage").textContent = "压缩入口 · 定向 HTTPS 验收";
    byId("provider").textContent = primary ? "仅 47" : canary && next ? `加权 ${shares.join(" : ")}` : known ? "需复核" :
        config?.status === "stale" ? "采集超时" : "尚未确认";
    byId("provider").classList.toggle("warn", !primary && !canary);
    labels("current-shares", "b", (id, i) => `${id} · ${known ? shares[i] + "%" : "—"}`);
    showShares("allocation", shares);
    byId("verified").textContent = known ? `AliDNS 读取于 ${time(config.observedAt)}` : "";
    byId("policy").textContent = known ?
        `权重解析${config.weighted === null ? "状态未知" : config.weighted ? "已启用" : "未启用"} · TTL ${config.ttl ?? "—"} 秒` :
        "当前没有可信的配置快照，不能用 DNS 采样比例代替云端配置。";
    byId("consistency").textContent = !known || !latest ? "未知" : primary && confirmed ? "两台均确认 47" :
        canary && confirmed ? "应答地址和 TTL 符合预期" : "需复核";
    byId("drift").textContent = known && !next ? "当前记录不满足调权要求，请核对启停状态、权重和 TTL。" :
        known && latest && !confirmed ? "请复核权威 DNS 的应答地址和 TTL。" : "";
}

function render({ history, config, fleet, validations }) {
    setFleet(fleet);
    window.dispatchEvent(new CustomEvent("traffic-fleet", { detail: { fleet, config, viewerOnly } }));
    byId("validations").replaceChildren(...(fleet?.nodes ?? []).filter(n => n.mode === "relay").map(({ id }) => {
        const at = validations[id];
        return text("p", `${id} · ` + (at ?
            `通过于 ${new Date(at).toLocaleString("zh-CN", { hour12: false })}` : "尚无验收结果"));
    }));
    const latest = history.at(-1);
    showConfiguration(config, latest && Date.now() - latest.at <= 150000 ? latest : null);
    if (!latest || Date.now() - latest.at > 150000) {
        byId("notice").textContent = "暂无新鲜权威 DNS 样本。";
        byId("state").textContent = "未知";
        return;
    }
    const addresses = new Set(latest.results.flatMap(r => r.answers.map(a => a.address)));
    const partial = latest.results.some(r => !r.answers.length);
    byId("notice").textContent = partial ? "部分或全部权威 DNS 未返回有效样本。" : "";
    byId("asof").textContent = `DNS 采样于 ${time(latest.at)}`;
    byId("state").textContent = partial ? "数据不完整" : addresses.size === 1 ? "单地址" : "多地址";
    byId("addresses").textContent = [...addresses].join("、") || "—";
    const samples = history.flatMap(r => r.results);
    const count = ip => samples.filter(r => r.answers.length === 1 && r.answers[0].address === ip).length;
    const counts = nodes.map(id => count(addressesByNode[id]));
    const valid = counts.reduce((sum, n) => sum + n, 0);
    const label = (id, n) => `${id} · ${valid ? (100 * n / valid).toFixed(1) + "%" : "—"} (${n})`;
    labels("sample-shares", "span", (id, i) => label(id, counts[i]));
    byId("count").textContent = `${valid} 个有效样本`;
    showShares("split", valid ? counts.map(n => 100 * n / valid) : null);
    byId("missing").textContent = `未计入：${samples.length - valid} 次超时、多地址或其他地址应答。`;
    byId("answers").replaceChildren(...latest.results.map(r => {
        const row = document.createElement("div");
        row.className = "row";
        row.append(text("b", r.name), text("span", summary(r.answers)),
            text("small", r.answers.length ? `TTL ${r.answers.map(a => a.ttl).join(" / ")} 秒` : "—"),
            text("small", r.ms === null ? "—" : `${r.ms} ms`));
        return row;
    }));
    byId("events").replaceChildren(...history.slice().reverse().map(r => {
        const item = document.createElement("li");
        item.append(text("time", time(r.at)), text("span", r.results.map(v =>
            `${v.name.split(".")[0]} → ${summary(v.answers)}`).join("　")));
        return item;
    }));
}

async function refresh() {
    if (byId("refresh").disabled || publishing) return;
    byId("refresh").disabled = true;
    try {
        const [response, status] = await Promise.all([
            fetch("dns.json", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) }),
            fetch("rollout", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(4000) })
                .then(async r => r.ok ? r.json() : { viewer: r.status === 403 })
                .catch(() => ({})),
        ]);
        viewerOnly = status.viewer === true;
        if (response.status === 401) {
            location.replace("/dashboard?traffic=dns");
            return;
        }
        if (!response.ok) throw new Error("sampling unavailable");
        const data = await response.json();
        unlocked = status.enabled === true && status.fleet === data.fleet?.revision;
        render(data);
    } catch {
        showConfiguration(null, null);
        byId("notice").textContent = "暂无新鲜样本。下方如有数据，仅为上一次结果。";
        byId("state").textContent = "未知";
    } finally {
        byId("refresh").disabled = false;
    }
}
// Reuse the current inventory on refresh so the active tab and draft survive.
const autoRefresh = byId("auto-refresh");
const refreshKey = "uptime-traffic-auto-refresh";
let refreshTimer;
try {
    autoRefresh.checked = localStorage.getItem(refreshKey) !== "off";
} catch { /* Use the checked default when storage is unavailable. */ }

function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (!autoRefresh.checked || document.hidden) return;
    refreshTimer = setTimeout(() => {
        if (byId("refresh").disabled) scheduleRefresh();
        else byId("refresh").click();
    }, 60000);
}
function resumeRefresh() {
    if (autoRefresh.checked && !document.hidden && !byId("refresh").disabled) {
        byId("refresh").click();
    } else {
        scheduleRefresh();
    }
}
autoRefresh.onchange = () => {
    try {
        localStorage.setItem(refreshKey, autoRefresh.checked ? "on" : "off");
    } catch { /* Keep the preference in this tab. */ }
    resumeRefresh();
};
document.addEventListener("visibilitychange", resumeRefresh);
byId("refresh").onclick = () => {
    scheduleRefresh();
    refresh();
};
byId("reset-draft").onclick = resetDraft;
byId("preview").onclick = () => preview();
resetDraft();
refresh();
scheduleRefresh();
