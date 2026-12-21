"use strict";

// Absolute OFF is independent of telemetry, DNS, the active draft and any
// previous ON ticket. Never infer a successful change from an HTTP timeout.
(() => {
    const el = id => document.getElementById("primary-" + id);
    const panel = el("mode"), enable = el("enable"), bypass = el("bypass"), check = el("check");
    const state = el("status"), hint = el("hint"), result = el("result");
    const labels = { native: "透传中", passthrough: "透传中", compressed: "压缩中", fallback: "已自动透传" };
    let ticket = null, writing = false, serial = 0;
    async function sync(change = null) {
        if (writing || (!change && check.disabled)) return;
        const seq = ++serial;
        writing = !!change;
        check.disabled = enable.disabled = true;
        if (writing) {
            bypass.disabled = true;
            result.textContent = "正在切换并确认实际状态…";
        }
        try {
            const opts = { mode: "same-origin", credentials: "same-origin", cache: "no-store",
                redirect: "error", signal: AbortSignal.timeout(22000) };
            if (change) Object.assign(opts, { method: "POST", body: JSON.stringify(change),
                headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" } });
            const response = await fetch("primary-mode", opts);
            if (seq !== serial) return;
            if ([401, 403].includes(response.status)) {
                panel.hidden = true;
                return;
            }
            if (!response.ok) throw Error(String(response.status));
            const data = await response.json();
            if (seq !== serial || !Object.hasOwn(labels, data.mode)) return;
            panel.hidden = false;
            ticket = data.ticket;
            state.textContent = labels[data.mode];
            window.dispatchEvent(new CustomEvent("primary-status", { detail: data.mode }));
            enable.disabled = !ticket;
            bypass.disabled = ["native", "passthrough"].includes(data.mode);
            hint.textContent = (data.mode === "native" ? "压缩服务还未接入，当前使用原有透传线路。" :
                data.mode === "fallback" ? "压缩服务异常，恢复后会自动重新启用。点「切回透传」可保持透传。" :
                data.mode === "passthrough" && change ? "已保持透传。需要重新开启压缩时，请先刷新状态。" :
                data.mode === "passthrough" && !ticket ? "压缩服务尚未通过上线检查，暂时不能开启。" :
                "切换只影响主入口的新连接，已有连接继续使用原线路。") + " 不改变 DNS 比例或其他站点。";
            result.textContent = change ? `已确认：${labels[data.mode]}。` : "";
        } catch (err) {
            if (seq !== serial) return;
            panel.hidden = false;
            ticket = null;
            state.textContent = "状态待确认";
            window.dispatchEvent(new CustomEvent("primary-status", { detail: "unknown" }));
            bypass.disabled = false;
            hint.textContent = "无法确认当前线路。需要应急处理时仍可尝试切回透传。";
            result.textContent = ["409", "423"].includes(err.message) ? "开启条件已变化，请刷新状态。" :
                change ? "未能确认切换结果，请刷新状态核对。" : "";
        } finally {
            if (seq === serial) {
                writing = check.disabled = false;
            }
        }
    }
    enable.onclick = () => {
        if (ticket && confirm(`为 ${nodeName("47")} 开启请求压缩？只影响该入口的 Token 新连接。`))
            sync({ mode: "compressed", ticket });
    };
    bypass.onclick = () => {
        if (confirm(`将 ${nodeName("47")} 切回原有透传线路？已有连接会继续，DNS 比例保持不变。`))
            sync({ mode: "passthrough" });
    };
    check.onclick = () => sync();
    window.addEventListener("traffic-fleet", () => sync());
    // Also available if the initial DNS refresh fails.
    sync();
})();
