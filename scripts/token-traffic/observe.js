"use strict";

const byId = id => document.getElementById(id);
const time = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
const summary = answers => answers.map(a => a.address).join("、") || "未收到应答";
let expected = null;
let previewing = false;

function draft() {
    const value = byId("slider").valueAsNumber;
    byId("draft").textContent = `47 · ${100 - value}% / 115 · ${value}%`;
    byId("preview-result").textContent = "";
    byId("preview").disabled = previewing || expected === null;
}

async function preview() {
    if (previewing || expected === null) return;
    const payload = { expected, secondaryPercent: byId("slider").valueAsNumber };
    previewing = true;
    byId("preview").disabled = true;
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
        byId("preview").disabled = expected === null;
    }
}
function text(tag, value) {
    const el = document.createElement(tag);
    el.textContent = value;
    return el;
}

function showConfiguration(config, latest) {
    const known = ["primary", "changed"].includes(config?.status);
    const next = known && Number.isInteger(config.secondaryPercent) ? config.secondaryPercent : null;
    if (expected !== next) {
        expected = next;
        draft();
    }
    const primary = config?.status === "primary";
    const confirmed = latest?.results.length === 2 && latest.results.every(r =>
        r.answers.length === 1 && r.answers[0].address === "47.110.67.161" &&
        (config?.ttl == null || config.ttl === r.answers[0].ttl));
    byId("provider").textContent = primary ? "仅 47" : known ? "偏离预期" :
        config?.status === "stale" ? "采集超时" : "尚未确认";
    byId("provider").classList.toggle("warn", !primary);
    byId("primary").textContent = `47 · ${known ? config.primaryPercent + "%" : "—"}`;
    byId("secondary").textContent = `115 · ${known ? config.secondaryPercent + "%" : "—"}`;
    byId("allocation").hidden = !known;
    if (known) byId("allocation").value = config.primaryPercent;
    byId("verified").textContent = known ? `AliDNS 读取于 ${time(config.observedAt)}` : "";
    byId("policy").textContent = known ?
        `权重解析${config.weighted === null ? "状态未知" : config.weighted ? "已启用" : "未启用"} · TTL ${config.ttl ?? "—"} 秒` :
        "当前没有可信的配置快照，不能用 DNS 采样比例代替云端配置。";
    byId("consistency").textContent = !known || !latest ? "未知" : primary && confirmed ? "两台均确认 47" : "需复核";
    byId("drift").textContent = known && !primary ? "云端配置已偏离 47 独占目标，请检查解析记录。" :
        primary && latest && !confirmed ? "权威 DNS 尚未全部确认 47 和 TTL，请检查下方应答。" : "";
}

function render({ history, config, validatedAt }) {
    byId("last-validation").textContent = validatedAt ?
        `最近一次限定来源 HTTPS 校验通过：${new Date(validatedAt).toLocaleString("zh-CN", { hour12: false })}。` :
        "尚无定向 HTTPS 验收结果。";
    const latest = history.at(-1);
    showConfiguration(config, latest && Date.now() - latest.at <= 150000 ? latest : null);
    if (!latest || Date.now() - latest.at > 150000) throw new Error("no recent samples");
    const addresses = new Set(latest.results.flatMap(r => r.answers.map(a => a.address)));
    const partial = latest.results.some(r => !r.answers.length);
    byId("notice").textContent = partial ? "部分或全部权威 DNS 未返回有效样本。" : "";
    byId("asof").textContent = `采样于 ${time(latest.at)}`;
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
        const response = await fetch("dns.json", { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(8000) });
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
byId("refresh").onclick = refresh;
byId("slider").oninput = draft;
byId("primary-only").onclick = () => { byId("slider").value = 0; draft(); };
byId("preview").onclick = preview;
refresh();
setInterval(refresh, 30000);
