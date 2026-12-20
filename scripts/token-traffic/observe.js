"use strict";

const byId = id => document.getElementById(id);
const time = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
const summary = answers => answers.map(a => a.address).join("、") || "未收到应答";
let expected = null;
let previewing = false;
let publishing = false, unlocked = false, lastWrite = null, confirmation = null;
let writableConfig = false, viewerOnly = false, lastObservation = 0;
const slider = byId("slider");
const dialog = byId("confirm-rollout");
const presets = document.querySelectorAll("[data-percent]");
const ratio = p => `47 · ${100 - p}% / 115 · ${p}%`;
const currentPercent = () => lastWrite?.percent ?? expected;

function rolloutControls() {
    const current = currentPercent();
    const target = slider.valueAsNumber;
    const ready = unlocked && writableConfig && current !== null;
    const busy = publishing || previewing;
    const button = byId("rollout-apply");
    byId("control-state").textContent = publishing ? "发布中" : ready ? "可手动发布" : viewerOnly ? "仅查看" : "发布已锁定";
    byId("control-state").classList.toggle("locked", !ready);
    slider.disabled = busy || current === null;
    for (const b of presets) {
        b.disabled = slider.disabled;
        b.setAttribute("aria-pressed", String(target === Number(b.dataset.percent)));
    }
    byId("preview").disabled = busy || expected === null || !!lastWrite;
    byId("primary-only").disabled = !ready || busy || current === 0;
    button.disabled = !ready || busy || current === target || !!lastWrite;
    button.textContent = publishing ? "正在回读…" : "应用配比";
    byId("rollout-status").textContent = viewerOnly ? "仅指定的 Kuma 管理员可以修改生产解析。" :
        !unlocked ? "专用 DNS 发布服务未启用或暂不可用。预检不会写入云端。" :
        !ready ? "需要新鲜的双入口加权配置，TTL 600 秒。请刷新核对。" :
        lastWrite ? "云端已确认，等待采集快照更新。此时仍可回退至 47。" :
        "115 可选 0%–99%。回退会暂停 115 解析，已缓存地址和长连接仍可继续访问。";
    if (confirmation && (!ready || confirmation.expected !== current)) {
        confirmation = null;
        dialog.close();
        byId("rollout-result").textContent = "当前配置或发布权限已变化，请重新确认。";
    }
}

function ask(target) {
    const from = currentPercent();
    if (!unlocked || !writableConfig || publishing || previewing || from === null || from === target) return;
    confirmation = { expected: from, secondaryPercent: target, requestId: crypto.randomUUID() };
    byId("confirm-from").textContent = "当前：" + ratio(from);
    byId("confirm-to").textContent = "目标：" + ratio(target);
    byId("confirm-note").textContent = target === 0 ?
        "确认 47 可用后暂停 115 的解析记录，115 继续服务已有连接。" :
        "生效后权威 DNS 将按新比例应答。递归缓存与现有连接会延迟实际流量变化。";
    byId("rollout-confirm").textContent = target === 0 ? "确认回退" : "确认应用";
    dialog.showModal();
}
byId("rollout-apply").onclick = () => ask(slider.valueAsNumber);
byId("primary-only").onclick = () => ask(0);
byId("rollout-cancel").onclick = () => { confirmation = null; dialog.close(); };
dialog.oncancel = () => { confirmation = null; };
byId("rollout-confirm").onclick = async () => {
    if (!confirmation || !unlocked || !writableConfig || publishing || confirmation.expected !== currentPercent()) return;
    const payload = confirmation;
    const target = payload.secondaryPercent;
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
        if (res.status === 409) {
            result.textContent = "配置冲突或重复提交，请刷新并核对云端配比。";
            return;
        }
        if (res.status === 423 || res.status === 403) {
            unlocked = false;
            result.textContent = "当前无法发布，请检查管理员权限和发布服务。";
            return;
        }
        if (!res.ok || (await res.json()).secondaryPercent !== target) throw new Error();
        lastWrite = { after: lastObservation, percent: target };
        slider.value = String(target);
        draft();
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
    byId("draft").textContent = ratio(slider.valueAsNumber);
    byId("preview-result").textContent = "";
    rolloutControls();
}

async function preview() {
    if (previewing || expected === null) return;
    const payload = { expected, secondaryPercent: byId("slider").valueAsNumber };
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
        if (payload.expected !== expected || byId("slider").valueAsNumber !== data.secondaryPercent) {
            result.textContent = "目标或快照已变化，请重新校验。";
            return;
        }
        result.textContent = `配比已校验：47 占 ${data.primaryPercent}%，115 占 ${data.secondaryPercent}%。仅预览，未生效。`;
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
    const primary = config?.status === "primary";
    const canary = config?.status === "canary";
    const known = primary || canary || config?.status === "changed";
    const next = primary || canary ? config.secondaryPercent : null;
    writableConfig = next !== null && config.weighted === true && config.ttl === 600;
    if (known) lastObservation = config.observedAt;
    if (lastWrite && known && config.observedAt > lastWrite.after) {
        if (next !== lastWrite.percent) byId("rollout-result").textContent = "采集结果与上次发布不同，请核对当前配比。";
        lastWrite = null;
    }
    if (expected !== next) {
        expected = next;
        if (next !== null) slider.value = String(currentPercent());
        draft();
    }
    rolloutControls();
    const allowed = canary ? ["47.110.67.161", "115.29.224.174"] : ["47.110.67.161"];
    const confirmed = latest?.results.length === 2 && latest.results.every(r =>
        r.answers.length === 1 && allowed.includes(r.answers[0].address) &&
        (config?.ttl == null || config.ttl === r.answers[0].ttl));
    byId("rollout-stage").textContent = canary ? "115 · 已参与解析" : primary ? "115 · 未参与解析" : "115 · 待核对";
    byId("provider").textContent = primary ? "仅 47" : canary ? `加权 ${config.primaryPercent} : ${next}` : known ? "需复核" :
        config?.status === "stale" ? "采集超时" : "尚未确认";
    byId("provider").classList.toggle("warn", !primary && !canary);
    byId("primary").textContent = `47 · ${known ? config.primaryPercent + "%" : "—"}`;
    byId("secondary").textContent = `115 · ${known ? config.secondaryPercent + "%" : "—"}`;
    byId("allocation").hidden = !known;
    if (known) byId("allocation").value = config.primaryPercent;
    byId("verified").textContent = known ? `AliDNS 读取于 ${time(config.observedAt)}` : "";
    byId("policy").textContent = known ?
        `权重解析${config.weighted === null ? "状态未知" : config.weighted ? "已启用" : "未启用"} · TTL ${config.ttl ?? "—"} 秒` :
        "当前没有可信的配置快照，不能用 DNS 采样比例代替云端配置。";
    byId("consistency").textContent = !known || !latest ? "未知" : primary && confirmed ? "两台均确认 47" :
        canary && confirmed ? "应答地址和 TTL 符合预期" : "需复核";
    byId("drift").textContent = known && !primary && !canary ? "当前记录不满足主入口保留、整数权重和 TTL 600 的条件。" :
        known && latest && !confirmed ? "请复核权威 DNS 的应答地址和 TTL。" : "";
}

function render({ history, config, validatedAt }) {
    byId("last-validation").textContent = validatedAt ?
        `最近一次定向 HTTPS 校验通过：${new Date(validatedAt).toLocaleString("zh-CN", { hour12: false })}。` :
        "尚无定向 HTTPS 验收结果。";
    const latest = history.at(-1);
    showConfiguration(config, latest && Date.now() - latest.at <= 150000 ? latest : null);
    if (!latest || Date.now() - latest.at > 150000) throw new Error("no recent samples");
    const addresses = new Set(latest.results.flatMap(r => r.answers.map(a => a.address)));
    const partial = latest.results.some(r => !r.answers.length);
    byId("notice").textContent = partial ? "部分或全部权威 DNS 未返回有效样本。" : "";
    byId("asof").textContent = `DNS 采样于 ${time(latest.at)}`;
    byId("state").textContent = partial ? "数据不完整" : addresses.size === 1 ? "单地址" : "多地址";
    byId("addresses").textContent = [...addresses].join("、") || "—";
    const samples = history.flatMap(r => r.results);
    const count = ip => samples.filter(r => r.answers.length === 1 && r.answers[0].address === ip).length;
    const a = count("47.110.67.161"), b = count("115.29.224.174"), valid = a + b;
    const label = (id, n) => `${id} · ${valid ? (100 * n / valid).toFixed(1) + "%" : "—"} (${n})`;
    byId("a").textContent = label("47", a);
    byId("b").textContent = label("115", b);
    byId("count").textContent = `${valid} 个有效样本`;
    byId("split").hidden = !valid;
    if (valid) byId("split").value = 100 * a / valid;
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
    if (byId("refresh").disabled) return;
    byId("refresh").disabled = true;
    try {
        const [response, status] = await Promise.all([
            fetch("dns.json", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) }),
            fetch("rollout", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(4000) })
                .then(async r => ({ viewer: r.status === 403, enabled: r.ok && (await r.json()).enabled === true }))
                .catch(() => ({})),
        ]);
        unlocked = status.enabled === true;
        viewerOnly = status.viewer === true;
        if (response.status === 401) {
            location.replace("/dashboard?traffic=dns");
            return;
        }
        if (!response.ok) throw new Error("sampling unavailable");
        render(await response.json());
    } catch {
        showConfiguration(null, null);
        byId("notice").textContent = "暂无新鲜样本。下方如有数据，仅为上一次结果。";
        byId("state").textContent = "未知";
    } finally {
        byId("refresh").disabled = false;
    }
}
// Both panels listen to the same refresh button. Never reload the page:
// keep the active tab, unsaved weight and open confirmation intact.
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
slider.oninput = draft;
for (const b of presets) b.onclick = () => { slider.value = b.dataset.percent; draft(); };
byId("preview").onclick = preview;
refresh();
scheduleRefresh();
