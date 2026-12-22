"use strict";

const byId = id => document.getElementById(id);
const time = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
let aliases = {}, addressLabels = {};
const nodeName = id => aliases[id] || id;
const addressLabel = ip => addressLabels[ip] ? `${addressLabels[ip]}（${ip}）` : ip;
const summary = answers => answers.map(a => addressLabel(a.address)).join("、") || "未收到应答";
let expected = null;
let previewing = false;
let publishing = false, unlocked = false, lastWrite = null, confirmation = null;
let writableConfig = false, viewerOnly = false, lastObservation = 0;
let fleetRevision = null, nodes = [], addressesByNode = {}, sliders = {}, all47 = {}, colors = {};
const dialog = byId("confirm-rollout");
const ratio = weights => nodes.map(id => `${nodeName(id)} · ${weights[id]}%`).join(" / ");
const changes = (from, to) => nodes.filter(id => from[id] !== to[id])
    .map(id => `${nodeName(id)}：${from[id]}% → ${to[id]}%`).join("，");
byId("open-weights").onclick = () => byId("current-dns").scrollIntoView({ block: "start" });
const currentWeights = () => lastWrite?.weights ?? expected;
const same = (a, b) => a === b || !!a && !!b && Object.keys(a).length === nodes.length &&
    Object.keys(b).length === nodes.length && nodes.every(id => a[id] === b[id]);

function setFleet(fleet) {
    if (fleet?.revision === fleetRevision) return;
    if (dialog.open) dialog.close();
    if (fleetRevision) byId("rollout-result").textContent = "节点列表已更新，请重新设置分流比例。";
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
        const label = text("label", nodeName(id)), slider = document.createElement("input");
        slider.id = label.htmlFor = "slider-" + id;
        Object.assign(slider, { type: "range", min: 0, max: 99, step: 1, value: 0, disabled: true, oninput: draft });
        const value = text("output", "—"), pause = text("button", "设为 0%");
        value.id = "draft-" + id;
        value.setAttribute("for", slider.id);
        pause.id = "pause-" + id;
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

function showNames(fleet, names) {
    const changedFleet = fleetRevision !== fleet?.revision;
    const next = names?.aliases ?? (changedFleet ? {} : aliases);
    if (!changedFleet && nodes.every(id => next[id] === aliases[id])) {
        aliases = next;
        return;
    }
    aliases = next;
    addressLabels = Object.fromEntries((fleet?.nodes ?? []).map(n => [n.address, aliases[n.id]]));
    setFleet(fleet);
    // A rename changes presentation only. Keep slider values and node keys,
    // but never confirm a dialog showing a previous operator's labels.
    if (dialog.open) dialog.close();
    confirmation = null;
    for (const [id, slider] of Object.entries(sliders)) {
        slider.labels[0].textContent = nodeName(id);
        byId("pause-" + id).setAttribute("aria-label", `将 ${nodeName(id)} 的分流比例设为 0%`);
    }
    for (const label of document.querySelectorAll("[data-primary]")) label.textContent = nodeName("47");
    if (!changedFleet) {
        byId("rollout-result").textContent = "";
        draft();
    }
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
    const action = detail.enable ? "启用" : "暂停";
    if (automatic?.enabled || switching) {
        message.textContent = `请先在页面顶部手动接管，再预览${action}方案。`;
        return;
    }
    if (viewerOnly || !writableConfig || !unlocked || !expected || lastWrite || publishing || previewing ||
        dialog.open || detail.fleet !== fleetRevision || !same(detail.expected, expected) ||
        Date.now() - lastObservation > 360000) {
        message.textContent = "现在还不能修改分流比例，请稍后刷新重试。";
        return;
    }
    if (!same(expected, targetWeights()) && !confirm(`已有未确认的修改。要改用${action} ${nodeName(detail.id)} 的方案吗？`)) return;
    setDraft(detail.target);
    message.textContent = "";
    byId("preview-result").textContent =
        `${action} ${nodeName(detail.id)} 的方案：${changes(expected, detail.target)}。仅预览，尚未生效。`;
    byId("weights").scrollIntoView({ block: "start" });
});

function rolloutControls() {
    displayAutomation();
    const current = currentWeights();
    const target = targetWeights();
    const manual = automatic?.enabled === false && automatic.fleet === fleetRevision;
    const ready = unlocked && writableConfig && current !== null && manual;
    const busy = publishing || previewing || switching || !manual;
    const button = byId("rollout-apply");
    byId("control-state").textContent = publishing ? "正在修改" : ready ? "可修改" : viewerOnly ? "仅查看" : "暂不可修改";
    byId("control-state").classList.toggle("locked", !ready);
    for (const [id, slider] of Object.entries(sliders)) {
        slider.disabled = busy || !writableConfig || !current || !!lastWrite;
        byId("pause-" + id).disabled = slider.disabled || target[id] === 0;
    }
    byId("reset-draft").disabled = busy || !current || same(current, target);
    byId("preview").disabled = busy || !expected || !writableConfig || !!lastWrite;
    byId("primary-only").disabled = !ready || busy || same(current, all47);
    button.disabled = !ready || busy || same(current, target) || !!lastWrite;
    button.textContent = publishing ? "正在确认结果…" : "下一步：确认修改";
    byId("rollout-status").textContent = viewerOnly ? "只有授权的 Kuma 管理员可以修改分流比例。" :
        !manual ? "请先在页面顶部手动接管，再调整 DNS 比例。" :
        !unlocked ? "暂时无法修改 DNS。检查方案不会改变当前设置。" :
        !ready ? "暂时无法确认当前 DNS 设置，请刷新后再试。" :
        lastWrite ? `DNS 已更新，页面数据稍后刷新。需要时仍可全部切回 ${nodeName("47")}。` :
        `全部切回后，DNS 只会返回 ${nodeName("47")}。其他节点会继续处理已有连接和仍在使用旧地址的请求。`;
    if (confirmation && (!ready || !same(confirmation.expected, current))) {
        confirmation = null;
        dialog.close();
        byId("rollout-result").textContent = "设置或权限已变化，请重新确认。";
    }
}

async function ask(target) {
    const from = currentWeights();
    if (automatic?.enabled !== false || switching || !unlocked || !writableConfig || publishing || previewing || !from || same(from, target) || target["47"] < 1) return;
    const fleet = fleetRevision;
    // Immediately after a confirmed write the snapshot may still be behind.
    // Only emergency rollback may use the publisher's fresher readback.
    if (lastWrite ? !same(target, all47) : !await preview(target)) return;
    if (automatic?.enabled !== false || switching || !unlocked || !writableConfig || fleetRevision !== fleet || !same(from, currentWeights())) return;
    confirmation = { fleet, expected: from, target, requestId: crypto.randomUUID() };
    byId("confirm-from").textContent = "当前：" + ratio(from);
    byId("confirm-to").textContent = "修改后：" + ratio(target);
    const paused = nodes.filter(id => from[id] > 0 && target[id] === 0);
    byId("confirm-note").textContent = same(target, all47) ?
        `其他节点将暂停分流。请确认 ${nodeName("47")} 的可用带宽足够。已有连接不会中断。` :
        paused.length ? `DNS 将暂停向 ${paused.map(nodeName).join("、")} 分流。使用旧地址的用户仍可能访问这些节点，请等连接结束后再停机。` :
        "DNS 将按新比例分配地址。受缓存和已有连接影响，实际请求量会逐步变化。";
    byId("rollout-confirm").textContent = same(target, all47) ? `确认切回 ${nodeName("47")}` : "确认修改";
    dialog.showModal();
}
byId("rollout-apply").onclick = () => ask(targetWeights());
byId("primary-only").onclick = () => ask(all47);
byId("rollout-cancel").onclick = () => { confirmation = null; dialog.close(); };
dialog.oncancel = () => { confirmation = null; };
byId("rollout-confirm").onclick = async () => {
    if (!confirmation || automatic?.enabled !== false || switching || !unlocked || !writableConfig || publishing || !same(confirmation.expected, currentWeights())) return;
    const payload = confirmation;
    const target = payload.target;
    confirmation = null;
    dialog.close();
    publishing = true;
    rolloutControls();
    byId("preview-result").textContent = "";
    const result = byId("rollout-result");
    result.textContent = "正在更新 DNS 并确认结果，请勿重复提交…";
    try {
        const res = await fetch("rollout", { method: "POST", mode: "same-origin", credentials: "same-origin",
            redirect: "error", signal: AbortSignal.timeout(62000),
            headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" },
            body: JSON.stringify(payload) });
        if (res.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
        const data = await res.json();
        if (res.status === 409) {
            result.textContent = data.reason === "health_check_failed" ?
                "有节点未通过健康检查，分流比例未修改。" : "设置已变化或已提交过，请刷新查看当前比例。";
            return;
        }
        if (res.status === 423 || res.status === 403) {
            unlocked = false;
            result.textContent = "暂时无法修改，请检查管理员权限和 DNS 服务。";
            return;
        }
        if (res.status === 502 && data.reason === "previous_restored") {
            lastWrite = { after: lastObservation, weights: payload.expected };
            resetDraft();
            result.textContent = "修改失败，已确认恢复到原来的比例。";
            return;
        }
        if (!res.ok || !same(data.weights, target)) throw new Error();
        lastWrite = { after: lastObservation, weights: target };
        resetDraft();
        result.textContent = `DNS 已更新：${ratio(target)}。实际流量会逐步变化。`;
    } catch {
        result.textContent = "暂时无法确认修改结果。请先刷新查看当前比例，不要重复提交。";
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
    byId("draft").textContent = currentWeights() ?
        (same(currentWeights(), target) ? "当前：" : "修改后：") + ratio(target) : "正在读取当前比例";
    byId("preview-result").textContent = "";
    rolloutControls();
}

async function preview(target = targetWeights()) {
    if (previewing || expected === null) return;
    const payload = { fleet: fleetRevision, expected, target };
    previewing = true;
    rolloutControls();
    const result = byId("preview-result");
    result.textContent = "正在检查方案…";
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
            result.textContent = "DNS 设置已变化，请刷新后重新检查。";
            return;
        }
        const data = await response.json();
        if (!response.ok || data.locked !== true) throw new Error("unavailable");
        if (payload.fleet !== fleetRevision || data.fleet !== fleetRevision || !same(payload.expected, expected) ||
            !same(data.expected, expected) || !same(target, data.target) || (!same(target, all47) && !same(targetWeights(), target))) {
            result.textContent = "方案或当前设置已变化，请重新检查。";
            return;
        }
        result.textContent = `检查通过：${ratio(data.target)}。仅预览，未修改 DNS。`;
        return true;
    } catch {
        result.textContent = "暂时无法检查方案，DNS 设置未修改。";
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
        if (!same(next, lastWrite.weights)) byId("rollout-result").textContent = "当前比例和上次设置不同，请核对。";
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
    byId("provider").textContent = primary ? `仅 ${nodeName("47")}` : canary && next ? `加权 ${shares.join(" : ")}` : known ? "需复核" :
        config?.status === "stale" ? "采集超时" : "尚未确认";
    byId("provider").classList.toggle("warn", !primary && !canary);
    labels("current-shares", "b", (id, i) => `${nodeName(id)} · ${known ? shares[i] + "%" : "—"}`);
    showShares("allocation", shares);
    byId("verified").textContent = known ? `AliDNS 读取于 ${time(config.observedAt)}` : "";
    byId("policy").textContent = known ?
        `权重解析${config.weighted === null ? "状态未知" : config.weighted ? "已启用" : "未启用"} · TTL ${config.ttl ?? "—"} 秒` :
        "暂时无法读取 DNS 设置。下方的查询结果仅供参考。";
    byId("consistency").textContent = !known || !latest ? "未知" : primary && confirmed ? `两台均确认 ${nodeName("47")}` :
        canary && confirmed ? "应答地址和 TTL 符合预期" : "需复核";
    byId("drift").textContent = known && !next ? "暂时无法修改比例，请检查节点是否启用、比例总和与 DNS 缓存时间。" :
        known && latest && !confirmed ? "请复核权威 DNS 的应答地址和 TTL。" : "";
}

function render({ history, config, fleet, validations, names, trial, primary }) {
    showNames(fleet, names);
    if (primary) window.dispatchEvent(new CustomEvent("primary-status", { detail: primary }));
    const monitor = byId("dns-trial");
    monitor.hidden = !automatic || viewerOnly || automatic.enabled || trial === undefined;
    const decision = {
        insufficient: "负载数据不足或有异常，本轮跳过",
        observing: `正在观察当前比例（${trial ? Math.min(20, Math.floor((trial.at - trial.since) / 60000)) : 0}/20 分钟）`,
        hold: "本轮维持当前比例",
        suggest: "检测到持续繁忙",
        cooldown: "上次模拟调整后，观察 20 分钟",
    };
    monitor.textContent = "手动模式 · 后台模拟：" +
        (decision[trial?.state] || "等待两台权威 DNS 和当前设置核对通过") +
        (trial?.proposal ? `。上次模拟 ${time(trial.proposal.at)}：${changes(trial.weights, trial.proposal.target)}` : "") + "。";
    window.dispatchEvent(new CustomEvent("traffic-fleet", { detail: { fleet, config, viewerOnly } }));
    byId("validations").replaceChildren(...(fleet?.nodes ?? []).filter(n => n.mode === "relay").map(({ id }) => {
        const at = validations[id];
        return text("p", `${nodeName(id)} · ` + (at ?
            `检查通过 · ${new Date(at).toLocaleString("zh-CN", { hour12: false })}` : "暂无检查结果"));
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
    byId("addresses").textContent = [...addresses].map(addressLabel).join("、") || "—";
    const samples = history.flatMap(r => r.results);
    const count = ip => samples.filter(r => r.answers.length === 1 && r.answers[0].address === ip).length;
    const counts = nodes.map(id => count(addressesByNode[id]));
    const valid = counts.reduce((sum, n) => sum + n, 0);
    const label = (id, n) => `${nodeName(id)} · ${valid ? (100 * n / valid).toFixed(1) + "%" : "—"} (${n})`;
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

let automatic = null, switching = false;
function displayAutomation() {
    const a = automatic;
    byId("automation").hidden = viewerOnly;
    const matching = !!a && a.fleet === fleetRevision;
    byId("automation-status").textContent = switching ? "正在切换" :
        !matching ? "状态待确认" : a.enabled ? "自动分流中" : "手动分流中";
    byId("routing-badge").textContent = !matching ? "生产 · DNS 分流" :
        a.enabled ? "生产 · 自动分流" : "生产 · 手动分流";
    byId("auto-enable").disabled = switching || publishing || previewing || !matching || a.enabled ||
        !unlocked || !writableConfig || !!lastWrite || !same(currentWeights(), targetWeights());
    byId("auto-disable").disabled = switching || (matching && !a.enabled);
    byId("auto-disable").textContent = matching ? "手动接管" : "紧急停止自动分流";
    byId("automation-reason").textContent = !matching ? "暂时无法核对调度状态，请刷新重试。" :
        a.reason + (a.paused.length ? ` · 等待恢复：${a.paused.map(nodeName).join("、")}` : "");
    byId("automation-history").replaceChildren(...(a?.history.length ? a.history.map(item => {
        const row = text("li", `${new Date(item.at).toLocaleString("zh-CN", { hour12: false })} · ${item.reason}`);
        if (matching && item.from && item.to) row.append(text("small", changes(item.from, item.to)));
        return row;
    }) : [text("li", "还没有调度记录。")]));
    if (a?.enabled) byId("dns-trial").hidden = true;
}
async function switchAutomatic(enabled) {
    if (switching || publishing || previewing || dialog.open || (enabled && byId("auto-enable").disabled)) return;
    if (!confirm(enabled ? "开启后系统会直接修改生产 DNS 比例，并在故障时避让节点。确认开启？" :
        "停止自动调整并保留当前分流比例？已开始的调整可能需要先完成。")) return;
    const payload = enabled ? { enabled, fleet: fleetRevision, revision: automatic.revision } : { enabled };
    switching = true;
    rolloutControls();
    const result = byId("automation-feedback");
    result.textContent = "正在确认调度状态…";
    try {
        const res = await fetch("auto-dns", { method: "POST", mode: "same-origin", credentials: "same-origin",
            cache: "no-store", redirect: "error", signal: AbortSignal.timeout(68000),
            headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" }, body: JSON.stringify(payload) });
        if (!res.ok) throw Error(String(res.status));
        automatic = await res.json();
        if (automatic.enabled !== enabled) throw Error();
        if (enabled) resetDraft();
        result.textContent = enabled ? "已开启自动分流。" : "已切换为手动分流。";
    } catch (err) {
        automatic = null;
        result.textContent = err.message === "409" ? "配置已变化，请刷新后重新确认。" :
            "无法确认切换结果，请核对当前状态。";
    } finally {
        switching = false;
        rolloutControls();
        refresh();
    }
}
byId("auto-enable").onclick = () => switchAutomatic(true);
byId("auto-disable").onclick = () => switchAutomatic(false);
let refreshNames = false;
window.addEventListener("traffic-renamed", () => {
    refreshNames = true;
    refresh();
});
async function refresh() {
    if (byId("refresh").disabled || publishing || switching) return;
    refreshNames = false;
    byId("refresh").disabled = true;
    try {
        const [response, status, auto] = await Promise.all([
            fetch("dns.json", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) }),
            fetch("rollout", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(4000) })
                .then(async r => r.ok ? r.json() : { viewer: r.status === 403 })
                .catch(() => ({})),
            fetch("auto-dns", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(5000) })
                .then(r => r.ok ? r.json() : null).catch(() => null),
        ]);
        if (switching) return;
        automatic = auto;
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
        dispatchPanel.update(null);
        byId("dns-trial").hidden = true;
        byId("notice").textContent = "暂无新鲜样本。下方如有数据，仅为上一次结果。";
        byId("state").textContent = "未知";
    } finally {
        byId("refresh").disabled = false;
        if (refreshNames) refresh();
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
