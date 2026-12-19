"use strict";

(() => {
    const $ = id => document.getElementById(id);
    const hosted = location.origin === "https://uptime.72602.space" && location.pathname === "/traffic/lab/";
    if (hosted) {
        $("back").hidden = false;
        document.querySelector("header .badge").textContent = "浏览器演练 · 全部为模拟数据";
        window.addEventListener("storage", e => {
            if (e.key === "token" || e.key === null) location.replace("/dashboard");
        });
        window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
    } else if (location.protocol !== "file:") {
        $("notice").textContent = "此版本仅供离线演练，请在本地打开 HTML 文件。";
        document.querySelectorAll("button, input").forEach(el => el.disabled = true);
        return;
    }

    const sim = TrafficDemo;
    // Browsers may share a single storage area between unrelated file: URLs.
    const key = `token-traffic.offline.v1:${location.pathname}`;
    let state = sim.init(), storageOK = true;
    try {
        const saved = JSON.parse(localStorage.getItem(key));
        if (saved && ["manual", "auto"].includes(saved.mode) &&
            Number.isInteger(saved.weight) && saved.weight >= 0 && saved.weight <= 100 &&
            saved.nodes?.length === 2 && saved.nodes.every(n => Object.hasOwn(sim.states, n.status)) &&
            saved.clients?.length === 100 && saved.history?.length === 60 && Array.isArray(saved.events)) {
            state = saved;
        }
    } catch {
        storageOK = false;
    }

    const formatTime = min => `T+${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
    const requestPct = row => row.requests[1] / (row.requests[0] + row.requests[1]) * 100;

    function element(type, text = "", cls = "") {
        const el = document.createElement(type);
        el.className = cls;
        el.textContent = text;
        return el;
    }

    const nodes = ["47 · 常规入口", "115 · Zstd 入口"].map((name, i) => {
        const node = element("div", "", "node");
        const fields = [name, "探测耗时", "请求 / 分钟", "隧道上行 / 分钟"].map((label, j) => {
            const field = element("div");
            const value = element("b", "", j === 0 ? (i ? "b" : "a") : "");
            field.append(element("small", label), value);
            node.append(field);
            return value;
        });
        fields[0].textContent = i ? "115.29.224.174" : "47.110.67.161";
        const select = element("select");
        select.setAttribute("aria-label", `${name}模拟探测场景`);
        for (const [id, value] of Object.entries(sim.states)) select.add(new Option(value.label, id));
        select.onchange = () => {
            sim.setHealth(state, i, select.value);
            render();
        };
        node.append(select);
        $("nodes").append(node);
        return { fields, select };
    });

    function trend() {
        const point = (i, value) => `${(42 + 493 * i / 59).toFixed(1)} ${(112 - value * 1.04).toFixed(1)}`;
        const line = "M" + state.history.map((row, i) => point(i, requestPct(row))).join("L");
        $("line").setAttribute("d", line);
        $("area").setAttribute("d", `${line}L535 112H42Z`);
        const target = state.history.map((row, i) => {
            const next = state.history[i + 1]?.weight ?? state.weight;
            return `L${point(i, row.weight)}L${point(i, next)}`;
        }).join("");
        $("goal").setAttribute("d", `M${point(0, state.history[0].weight)}${target}`);
    }

    function draft() {
        const v = $("slider").valueAsNumber;
        const error = sim.manualError(state, v);
        $("draft").textContent = sim.ratio(v);
        $("slider").setAttribute("aria-valuetext", `47 占 ${100 - v}%，115 占 ${v}%`);
        $("custom").disabled = Boolean(error);
        $("hint").textContent = error || "锁定后，即使入口恢复也不会自动改回。";
    }

    function render() {
        try {
            localStorage.setItem(key, JSON.stringify(state));
        } catch {
            storageOK = false;
        }
        const row = state.history.at(-1);
        const manual = state.mode === "manual";
        const warnings = [];
        if (!storageOK) warnings.push("浏览器存储不可用或内容无效，刷新后可能丢失演练状态。");
        if (state.nodes.every(n => n.status !== "up")) {
            warnings.push("两个入口均未确认健康，保留当前权重。");
        } else if (manual && state.nodes.some((n, i) => n.status !== "up" && (i ? state.weight : 100 - state.weight))) {
            warnings.push("手动锁定的入口存在异常，请检查目标权重。");
        }
        $("notice").textContent = warnings.join(" ");
        $("clock").textContent = formatTime(state.minute);
        $("mode").textContent = manual ? "手动锁定" : "自动调度";
        $("mode").classList.toggle("locked", manual);
        $("reason").textContent = manual ? "已暂停自动调权，直到手动恢复。" : sim.automatic(state)[1];
        $("auto").disabled = !manual;
        $("target").textContent = sim.ratio(state.weight);
        $("weight").value = 100 - state.weight;
        const pct = requestPct(row);
        $("observed").textContent = `${(100 - pct).toFixed(1)}% / ${pct.toFixed(1)}%`;
        $("share").value = 100 - pct;
        $("residual").textContent = (state.weight === 0 || state.weight === 100)
            ? `已暂停 ${state.weight ? "47" : "115"} 的模拟解析。上分钟仍有 ${row.requests[state.weight ? 0 : 1]} 次请求发往该入口。`
            : "模拟 TTL 600 秒。DNS 缓存和连接复用会使请求占比偏离目标。";
        trend();
        $("all47").disabled = Boolean(sim.manualError(state, 0));
        $("all115").disabled = Boolean(sim.manualError(state, 100));
        $("slider").value = state.weight;
        draft();
        nodes.forEach(({ fields, select }, i) => {
            const status = state.nodes[i].status;
            const latency = sim.states[status].latency[i];
            select.value = status;
            fields[1].textContent = latency ? `${latency} ms` : status === "down" ? "超时" : "—";
            fields[1].classList.toggle("warn", status !== "up");
            fields[2].textContent = row.requests[i];
            fields[3].textContent = `${(row.bytes[i] / 1048576).toFixed(1)} MiB`;
        });
        $("events").replaceChildren(...state.events.map(e => {
            const item = element("li");
            item.append(element("time", formatTime(e.minute)), element("span", e.message));
            return item;
        }));
    }

    function confirmAction(title, message, action) {
        $("action").textContent = title;
        $("change").textContent = message;
        $("accept").onclick = () => {
            action();
            $("confirm").close();
            render();
        };
        $("confirm").showModal();
    }

    function manual(weight) {
        confirmAction("切换并锁定手动模式？",
            `47 : 115 从 ${sim.ratio(state.weight)} 调整至 ${sim.ratio(weight)}。自动调度将暂停。`,
            () => sim.apply(state, "manual", weight));
    }

    $("slider").oninput = draft;
    $("all47").onclick = () => manual(0);
    $("all115").onclick = () => manual(100);
    $("custom").onclick = () => manual($("slider").valueAsNumber);
    $("auto").onclick = () => confirmAction("恢复自动调度？",
        `解除手动锁定，下一步 ${sim.ratio(sim.automatic(state)[0])}。`,
        () => sim.apply(state, "auto"));
    $("reset").onclick = () => confirmAction("重置本地演练？", "清空演练记录，恢复初始配比。",
        () => { state = sim.init(); });
    $("cancel").onclick = () => $("confirm").close();
    $("step").onclick = () => { sim.advance(state, 1); render(); };
    $("skip").onclick = () => { sim.advance(state, 10); render(); };
    render();
})();
