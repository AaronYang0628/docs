"use strict";

(() => {
    const find = id => document.getElementById(id);
    const put = (id, value) => { find("metric-" + id).textContent = value; };
    const mib = n => n / 1048576;
    const mb = n => `${mib(n).toFixed(1)} MiB`;
    const volume = n => mib(n) < 1024 ? mb(n) : `${(mib(n) / 1024).toFixed(1)} GiB`;
    const number = n => n === null ? "—" : n.toLocaleString("zh-CN");
    const rate = n => n === null ? "—" : `${n.toFixed(2)} Mbps`;
    let fleet = null, entries = {}, colors = {}, shares = null, weights = null;
    const clock = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
    const percent = n => n === null ? "—" : `${n.toFixed(1)}%`;
    const available = d => `${Math.round(mib(d.latest.available))} MiB`;
    const memoryLabel = d => ({ normal: "内存正常", watch: "关注内存", high: "内存紧张" })[d.memoryState];
    const total = (a, b) => a == null || b == null ? null : a + b;
    const saving = t => t.plain ? percent((1 - t.wire / t.plain) * 100) : "—";
    const usage = p => `${p.active} / ${p.limit} · ${percent(p.active / p.limit * 100)}`;
    let tabs = [], hosts = {}, relays = {};
    let view = "compare", primaryMode = "unknown", webHost = {};
    let dispatchData = {};
    window.addEventListener("primary-status", ({ detail }) => {
        primaryMode = detail;
        if (fleet && view === "compare") compare();
    });
    const incidents = find("failures");
    const incidentFilter = find("incident-filter");
    const incidentTime = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
    });
    const incidentTypes = [
        ["forward", "入口转发失败"], ["forward", "回源转发失败"],
        ["busy", "入口并发拒绝 503"], ["busy", "回源并发拒绝 503"],
        ["upstream", "上游 HTTP 5xx"], ["decode", "回源解压校验失败"],
    ];
    let incidentLimit = 30;
    let busy = false;
    const select = find("limit-select");
    for (let n = 8; n <= 24; n++) select.add(new Option(String(n), String(n)));

    function make(tag, value, cls = "") {
        const el = document.createElement(tag);
        el.className = cls;
        el.textContent = value;
        return el;
    }

    function outbound(id, current) {
        const value = make("span", rate(current), "outbound");
        value.append(make("span", ` / ${rate(entries[id].mbps)}`, "bandwidth-cap"));
        value.title = "网卡实时出站 / 公网标称带宽";
        return value;
    }

    const protocols = {
        chat: "Chat Completions", responses: "Responses", messages: "Messages",
        embeddings: "Embeddings", images: "Images", gemini: "Gemini",
    };
    function showCandidate(detail, at, counts, incidentData) {
        const [edge, origin, , , upstream] = counts;
        if (!edge && !origin && !upstream) return;
        if (!origin && !upstream) {
            detail.append(make("small", "仅入口记录异常，无法定位请求 ID 或模型。"));
            return;
        }
        const matches = incidentData.candidates;
        if (matches === undefined) return;
        const candidate = matches?.[at];
        if (!candidate || typeof candidate !== "object") {
            const state = { multiple: "同区间有多个候选", none: "未找到匹配异常", unconfirmed: "无法唯一关联" };
            const note = state[candidate] ?? (matches === null ? "关联数据不可用" : "等待关联或缺少日志");
            detail.append(make("small", `${note} · 请求 ID、协议和模型未确认`));
            return;
        }
        const c = candidate;
        const info = make("div", "", "incident-candidate");
        info.append(make("small", `Ingress 候选 · ${incidentTime.format(c.at)} · ${protocols[c.protocol]} · HTTP/1.1 · 模型未确认`));
        const factor = c.status === 499 ?
            (c.hasStatus ? "下游连接提前关闭" : "未收到上游状态码时下游连接已关闭，断开方未确认") :
            "服务端错误，具体原因未确认";
        info.append(make("small", `HTTP ${c.status} · ${(c.ms / 1000).toFixed(3)} 秒 · ${factor}`));
        const line = make("div", "", "incident-id");
        const code = make("code", c.id);
        const copy = make("button", "复制 ID");
        copy.onclick = async () => {
            try {
                await navigator.clipboard.writeText(c.id);
                copy.textContent = "已复制";
            } catch {
                window.getSelection().selectAllChildren(code);
                copy.textContent = "请手动复制";
            }
        };
        line.append(make("small", "候选请求 ID"), code, copy);
        info.append(line);
        detail.append(info);
    }

    function showIncidents() {
        const list = find("incident-list");
        const summary = find("incident-summary");
        const more = find("incident-more");
        const period = find("incident-period");
        const coverage = find("incident-coverage");
        const id = relays[view] ? view : Object.keys(relays)[0];
        find("incident-host").textContent = nodeName(id);
        const data = relays[id].incidents;
        list.replaceChildren();
        more.hidden = true;
        summary.className = "warn";
        period.textContent = coverage.textContent = "";
        if (!data) {
            summary.textContent = "记录不可用，请刷新";
            return;
        }
        const errors = data.events.filter(row => row.slice(3).some(n => n > 0)).reverse();
        const gaps = data.events.filter(row => row.slice(3).includes(null)).reverse();
        const stale = data.status === "stale";
        const stamp = at => incidentTime.format(at);
        summary.className = stale ? "warn" : errors.length ? "fault" : "";
        summary.textContent = (stale ? "采集超时 · " : "") + (errors.length ?
            `${errors.length} 个异常区间 · 最近 ${stamp(errors[0][0])}` : "已采样区间未记录异常");
        period.textContent = `北京时间 ${stamp(data.since)} — ${stamp(data.at)}`;
        coverage.textContent = `最多保留 24 小时 · ${gaps.length} 个采样缺口` +
            (gaps.length ? "（缺失或重启期间不按零次计算）" : "") + (stale ? " · 仅显示历史记录" : "");
        const type = incidentFilter.value;
        const rows = type === "gap" ? gaps : errors.filter(row =>
            type === "all" || incidentTypes.some(([kind], i) => kind === type && row[3 + i] > 0));
        for (const [at, requests, encoded, ...counts] of rows.slice(0, incidentLimit)) {
            const li = make("li", "");
            const when = make("time", stamp(at));
            when.dateTime = new Date(at).toISOString();
            const detail = make("div", "");
            const messages = counts.flatMap((n, i) => n > 0 ? [`${incidentTypes[i][1]} ${number(n)} 次`] : []);
            if (messages.length) detail.append(make("strong", messages.join(" · "), "fault"));
            if (counts.includes(null)) detail.append(make("strong", "部分或全部计数缺失", "warn"));
            detail.append(make("small", `同期接收 ${number(requests)} · 压缩完成 ${number(encoded)}`));
            showCandidate(detail, at, counts, data);
            li.append(when, detail);
            list.append(li);
        }
        if (!rows.length) list.append(make("li", type === "gap" ? "未检测到采样缺口。" : "已采集的记录中没有符合条件的异常。"));
        more.hidden = rows.length <= incidentLimit;
    }

    async function readIncidents(relay) {
        try {
            const r = await fetch(relay.prefix + "incidents.json", { cache: "no-store", credentials: "same-origin",
                redirect: "error", signal: AbortSignal.timeout(6000) });
            if (r.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
            if (!r.ok) throw new Error();
            const data = await r.json();
            relay.incidents = ["ok", "stale"].includes(data.status) && Array.isArray(data.events) ? data : null;
        } catch {
            relay.incidents = null;
        }
    }
    incidentFilter.onchange = () => { incidentLimit = 30; showIncidents(); };
    find("incident-more").onclick = () => { incidentLimit += 30; showIncidents(); };
    function focusIncidents() {
        if (location.hash !== "#failures") return;
        if (!fleet) return;
        if (!relays[view]) view = Object.keys(relays)[0];
        incidents.open = true;
        render();
        incidents.scrollIntoView({ block: "start" });
    }

    function line(history, index, start, range, ceiling) {
        let last = null, path = "";
        for (const row of history) {
            const at = row[0], value = row[index];
            if (value == null || at < start) { last = null; continue; }
            const x = ((at - start) * 480 / range).toFixed(1);
            const y = (69 - value * 65 / ceiling).toFixed(1);
            path += `${last && at - last < 30000 ? "L" : "M"}${x} ${y}`;
            last = at;
        }
        return path;
    }

    function plot(name, history, index, label, format) {
        const values = history.map(row => row[index]).filter(n => n !== null);
        const peak = values.length ? Math.max(...values) : null;
        const start = history[0][0], range = Math.max(10000, history.at(-1)[0] - start);
        find(name + "-path").setAttribute("d", line(history, index, start, range, Math.max(peak, 1)));
        find(name + "-label").textContent = `${label} · 区间峰值 ${peak === null ? "—" : format(peak)}`;
    }

    const relayPlots = [
        ["active", "采样并发", r => r[9]],
        ["fail", "转发失败 / 区间", r => total(r[3], r[12])],
        ["reject", "并发拒绝 503 / 区间", r => total(r[11], r[13])],
        ["http", "上游 5xx / 区间", r => r[14]],
    ];
    for (const [id, label] of relayPlots) {
        const container = make("div", "");
        const heading = make("small", label);
        heading.id = id + "-label";
        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", "0 0 480 72");
        svg.setAttribute("preserveAspectRatio", "none");
        svg.setAttribute("role", "img");
        svg.setAttribute("aria-labelledby", heading.id);
        const path = document.createElementNS(ns, "path");
        path.id = id + "-path";
        path.setAttribute("stroke", "currentColor");
        path.setAttribute("stroke-width", "2");
        path.setAttribute("fill", "none");
        svg.append(path);
        container.append(heading, svg);
        find("relay-plots").append(container);
    }

    function showLimit() {
        const node = relays[view];
        if (!node) return;
        const { setting, writing, pending } = node;
        const data = hosts[view];
        find("limit-title").textContent = `${nodeName(view)} · 并发上限`;
        select.value = node.draft ?? "";
        const ready = data && setting?.synced && setting.limit === data.latest.limit &&
            setting.limit === data.totals.originLimit;
        find("limit-status").textContent = !setting ? "当前仅可查看，请检查管理权限或服务状态。" :
            ready ? `最多同时处理 ${setting.limit} 个请求，入口和回源端已同步。` : `正在确认两端的上限是否都已设为 ${setting.limit}。`;
        select.disabled = writing || !ready;
        find("limit-apply").disabled = select.disabled || Number(select.value) === setting?.limit;
        if (pending && ready) {
            node.result = setting.limit === pending.limit && setting.revision === pending.revision ?
                `已生效：${setting.limit} 并发。` : "配置已变化，请核对当前值。";
            node.pending = null;
        }
        find("limit-result").textContent = node.result;
    }
    select.onchange = () => {
        if (!relays[view]) return;
        relays[view].draft = select.value;
        showLimit();
    };
    async function readLimit(node) {
        if (node.writing) return;
        const before = node.setting;
        try {
            const res = await fetch(node.prefix + "limit", { cache: "no-store", credentials: "same-origin",
                redirect: "error", signal: AbortSignal.timeout(4000) });
            if (!res.ok) throw new Error();
            const value = await res.json();
            if (node.writing || node.setting !== before) return;
            if (value.revision !== before?.revision) node.draft = String(value.limit);
            node.setting = value;
        } catch {
            if (!node.writing && before === node.setting) node.setting = null;
        }
    }
    find("limit-apply").onclick = async () => {
        const id = view, node = relays[id];
        if (!node || node.writing || find("limit-apply").disabled || !node.setting?.synced) return;
        const { setting } = node;
        const limit = Number(select.value), revision = setting.revision;
        if (!confirm(`将 ${nodeName(id)} 与回源端并发上限从 ${setting.limit} 调整为 ${limit}？已有请求会继续。`)) return;
        node.writing = true;
        node.result = "正在保存并等待网关确认…";
        showLimit();
        try {
            const res = await fetch(node.prefix + "limit", { method: "POST", credentials: "same-origin", mode: "same-origin",
                redirect: "error", signal: AbortSignal.timeout(5000),
                headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" },
                body: JSON.stringify({ limit, revision }) });
            if (res.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
            if (res.status === 409) { node.result = "设置已变化或尚未同步。请刷新后重新选择。"; return; }
            if (!res.ok) throw new Error();
            node.setting = await res.json();
            node.pending = { limit, revision: node.setting.revision };
            node.result = "已保存，正在确认是否生效。可稍后刷新查看。";
        } catch {
            node.result = "未确认修改结果，请刷新核对。";
            node.setting = null;
        } finally {
            node.writing = false;
            if (view === id && node === relays[id]) showLimit();
            refreshLoad();
        }
    };

    function compareCard(id, data, budget) {
        const card = find("host-" + id);
        const title = make("div", "", "row");
        const type = id === "47" && primaryMode !== "compressed" ?
            (primaryMode === "unknown" ? "主入口" : "透传中") : "压缩入口";
        title.append(make("h2", `${nodeName(id)} · ${type}`, colors[id]));
        card.replaceChildren(title);
        const { address, dns, mbps, plannedMbps } = entries[id];
        const allocation = !dns ? "仅监控 · 未加入 DNS" : !shares ? "权重未知" : shares[id] ? `DNS ${shares[id]}%` : "已暂停";
        card.append(make("small", `${address} · ${allocation}` +
            (mbps !== plannedMbps ? ` · 应急 ${mbps}M / 规划 ${plannedMbps}M` : ""), "node-meta"));
        if (budget) card.append(make("small", `20 分钟出站 P95 · ${rate(budget.tx)} · 规划带宽的 ${percent(budget.tx * 100 / plannedMbps)}`,
            budget.tx >= 0.85 * plannedMbps ? "warn" : ""));
        if (!data) {
            card.append(make("p", "暂时读不到这台节点的负载数据。", "warn"));
            return;
        }
        title.append(make("small", `${clock(data.at)} · ${memoryLabel(data)}`, data.memoryState === "normal" ? "" : "warn"));
        const grid = make("div", "", "compare-stats");
        for (const [label, value] of [
            [`整机 CPU · ${data.cores} 核`, percent(data.latest.cpu)],
            [`可用内存 · ${Math.round(data.latest.available * 100 / data.total)}%`, available(data)],
            ["出站", outbound(id, data.latest.tx)], ["入站", rate(data.latest.rx)],
        ]) {
            const cell = make("div", "");
            const reading = make("strong", "");
            reading.append(value);
            cell.append(make("small", label), reading);
            grid.append(cell);
        }
        card.append(grid, make("p", `总内存 ${mb(data.total)} · ${relays[id] ? "压缩网关" : "HAProxy"} ${mb(data.edge.current)}`));
        const t = data.totals;
        const stats = make("div", "", "compare-stats gateway-stats");
        const values = relays[id] ? [
            ["近 1 分钟请求", data.interval ? number(data.interval.requests) : "—"], ["累计压缩请求", number(t.encoded)],
            ["当前并发 / 上限", usage(data.latest)], ["近一小时并发峰值", String(t.peak)],
            ["累计转发失败", total(t.failures, t.originFailures)], ["并发拒绝 · 503", total(t.rejected, t.originRejected)],
            ["上游 HTTP 5xx", t.upstream], ["压缩正文节省", saving(t)],
        ] : [
            ["全站 HTTPS 当前连接", number(data.tcp)], ["近 1 分钟新建连接", number(data.interval?.connections ?? null)],
            ["WireGuard 回程", t.wgUp ? "正常" : "异常"], ["SSH 备用回程", t.sshUp ? "正常" : "异常"],
            ["443 累计接收", volume(t.bytesIn)], ["443 累计发送", volume(t.bytesOut)],
        ];
        for (const [label, value] of values) {
            const cell = make("div", "");
            cell.append(make("small", label), make("strong", typeof value === "string" ? value : number(value),
                (typeof value === "number" && value > 0) || value === "异常" ? "fault" : ""));
            stats.append(cell);
        }
        card.append(stats, make("p", relays[id] ? `错误按各进程本次启动累计 · 在「${nodeName(id)} · 压缩」查看明细和调整并发` :
            "全站 443 连接包含其他站点，不能换算为 Sub2API 请求数。"));
    }

    function showPressure() {
        const { stats, sorted, spread, count } = relayCapacity(fleet, weights, hosts, Date.now(), primaryMode === "compressed");
        const grid = find("pool-pressure");
        grid.replaceChildren();
        find("pressure-period").textContent = `近 1 分钟 · 有效 ${sorted.length}/${count} 台`;
        const item = (title, value, note) => {
            const card = make("div", "");
            card.append(make("small", title), make("b", value), make("small", note));
            grid.append(card);
        };
        if (spread !== null) {
            const high = sorted[0], low = sorted.at(-1);
            for (const [id, title] of [[high, "负载最高"], [low, "负载最低"]]) {
                const s = stats[id];
                item(`${title} · ${nodeName(id)}`, percent(100 * s.pressure), `出站 ${rate(s.tx)} · 并发 ${s.used}/${s.limit}`);
            }
            item("负载差距", `${(spread * 100).toFixed(1)} 个百分点`, `${nodeName(high)} 与 ${nodeName(low)}`);
            const s = stats[low];
            item(`${nodeName(low)} · 估算出站余量`, rate(Math.max(0, s.budget - s.tx)), `规划带宽 ${rate(s.budget)}`);
        }
        find("pool-note").textContent = !weights ? "正在读取 DNS 分流比例。" : count < 2 ?
            "至少需要两台正在分流的压缩节点才能对比负载。" : spread === null ?
            "正在收集各节点的带宽和并发数据，数据齐全后会显示对比。" :
            "负载看两项：近一分钟的平均出站带宽使用率和当前并发使用率，取较高的一项。带宽统计包含内网流量。";
    }
    function compare() {
        if (!fleet) return;
        showPressure();
        const live = Object.entries(hosts).filter(([, data]) => data);
        const { stats, target, reason } = capacityPlan(fleet, weights, hosts, Date.now(), nodeName);
        find("capacity-plan").textContent = `分流建议（近 20 分钟）：${reason}` + (target ?
            "：" + Object.keys(target).filter(id => weights[id] !== target[id])
                .map(id => `${nodeName(id)} ${weights[id]}% → ${target[id]}%`).join("，") + "。请先确认后端能承接这些请求。建议不会自动生效。" : "。");
        for (const id of Object.keys(entries)) compareCard(id, hosts[id], stats[id]);
        const charts = find("compare-plots");
        charts.replaceChildren();
        find("compare-range").textContent = "";
        if (!live.length) return;
        const end = Math.max(...live.map(([, d]) => d.at));
        const cutoff = end - Number(find("compare-window").value) * 60000;
        const series = live.map(([id, data]) => [id, data.history.filter(r => r[0] >= cutoff)]);
        const start = Math.min(...series.map(([, rows]) => rows[0][0]));
        const range = Math.max(10000, end - start);
        find("compare-range").textContent = `${clock(start)} — ${clock(end)}`;
        const ns = "http://www.w3.org/2000/svg";
        for (const [index, label, format, step] of [
            [6, "CPU 使用率", percent, 5], [4, "可用内存", mb, 128 * 1048576],
            [8, "网卡出站", rate, 0.1], [7, "网卡入站", rate, 0.1],
        ]) {
            const container = make("div", "");
            const legend = make("div", "", "plot-legend");
            const heading = make("div", "", "row");
            const svg = document.createElementNS(ns, "svg");
            svg.setAttribute("viewBox", "0 0 480 72");
            svg.setAttribute("preserveAspectRatio", "none");
            svg.setAttribute("role", "img");
            svg.setAttribute("aria-label", label);
            const peaks = series.map(([, rows]) => {
                const values = rows.map(r => r[index]).filter(v => v != null);
                return values.length ? Math.max(...values) : null;
            });
            const ceiling = Math.max(1, Math.ceil(Math.max(...peaks) / step)) * step;
            heading.append(make("h3", label), make("small", `0 – ${format(ceiling)}`));
            series.forEach(([id, rows], i) => {
                const color = colors[id];
                const path = document.createElementNS(ns, "path");
                path.setAttribute("d", line(rows, index, start, range, ceiling));
                path.setAttribute("class", color);
                path.setAttribute("stroke", "currentColor");
                path.setAttribute("stroke-width", "2");
                path.setAttribute("fill", "none");
                svg.append(path);
                const value = index === 4 ? Math.min(...rows.map(r => r[4])) : peaks[i];
                legend.append(make("small", `${nodeName(id)} ${index === 4 ? "最低" : "峰值"} ${value === null ? "—" : format(value)}`, color));
            });
            container.append(heading, svg, legend);
            charts.append(container);
        }
    }

    function warnings(data) {
        const messages = [];
        if (data.memoryState !== "normal") messages.push("整机可用内存偏低、进程接近上限或出现内存等待，请先减少并发。");
        if (data.edge.killed + (data.direct?.killed ?? 0) > 0) messages.push("检测到进程曾因内存耗尽被终止。");
        if (data.direct) {
            if (data.totals.originLimit === null) messages.push("回源采样缺失，合计数不可用。");
            else if (data.totals.originLimit !== data.latest.limit) messages.push("两端并发上限尚未同步。");
            if (data.latest.active >= data.latest.limit) messages.push("并发已满，新增请求可能被拒绝。");
            const recent = data.history.filter(r => data.at - r[0] < 60000);
            for (const [name, keys] of [["转发失败", [3, 12]], ["并发拒绝 503", [11, 13]], ["上游 5xx", [14]], ["解压校验失败", [15]]]) {
                const count = recent.reduce((n, r) => n + keys.reduce((s, k) => s + (r[k] ?? 0), 0), 0);
                if (count) messages.push(`近 1 分钟检测到 ${name} ${count} 次。`);
            }
        }
        if (data.totals.wgUp === 0 || data.totals.sshUp === 0) messages.push("Web 回程存在异常，请检查主备链路。");
        return messages.join(" ");
    }

    function relay(data) {
        const { direct, totals, latest, interval } = data;
        put("title", `${nodeName(view)} · 压缩入口`);
        put("scope", "网关 HTTP 请求数包含网页、模型列表、推理和健康检查。");
        put("process", "压缩网关内存");
        put("rpm", interval ? `${number(interval.requests)} 次${interval.complete ? "" : "（部分）"}` : "—");
        put("last", latest.requests === null ? "等待下一次采样" :
            `最近区间 +${latest.requests} · 压缩 +${latest.encoded}`);
        put("total", number(totals.requests));
        put("tcp", `现有 ${data.tcp} 条 TCP 连接`);
        put("zstd", number(totals.encoded));
        put("saving", totals.plain ? `请求体节省 ${((1 - totals.wire / totals.plain) * 100).toFixed(1)}%` : "尚无压缩样本");
        put("active", usage(latest));
        put("peak-hour", `近一小时峰值 ${totals.peak} · 回源并发 ${number(totals.originActive)} / ${number(totals.originLimit)}`);
        for (const [key, value] of [["errors", total(totals.failures, totals.originFailures)],
            ["rejected", total(totals.rejected, totals.originRejected)], ["upstream", totals.upstream], ["invalid", totals.invalid]]) {
            put(key, number(value));
            find("metric-" + key).classList.toggle("fault", value > 0);
        }
        put("error-detail", `入口 ${number(totals.failures)} · 回源 ${number(totals.originFailures)}`);
        put("reject-detail", `入口 ${number(totals.rejected)} · 回源 ${number(totals.originRejected)}`);
        showLimit();
        for (const [id, label, value] of relayPlots) plot(id, data.history.map(r => [r[0], value(r)]), 1, label, number);
        put("bytes", `域名分流进程 ${mb(direct.current)}，${direct.max ? "上限 " + mb(direct.max) : "未单独设限"} · 已压缩请求体 ${mb(totals.plain)} → ${mb(totals.wire)}`);
        put("note", "累计值从各进程本次启动算起。转发失败为两端代理错误事件之和，不含并发拒绝和上游 HTTP 5xx。并发峰值包含采样间的短请求，最多回看一小时。");
    }

    function web({ totals, latest, interval, tcp }) {
        put("title", `${nodeName(view)} · HAProxy 全站 HTTPS`);
        put("scope", "443 由多个域名共用。这里统计全站 TCP 连接，不是 Sub2API 的 HTTP 请求。");
        put("process", "HAProxy 内存");
        put("connections", interval ? `${number(interval.connections)} 条${interval.complete ? "" : "（部分）"}` : "—");
        put("new", latest.connections === null ? "等待下一次采样" : `最近区间 +${latest.connections}`);
        put("open", `${number(tcp)} 条`);
        put("peak", `峰值 ${number(totals.peakConnections)} 条`);
        for (const key of ["wg", "ssh"]) {
            put(key, totals[key + "Up"] ? "正常" : "异常");
            put(key + "-current", `当前 ${number(totals[key + "Current"])} 条连接`);
        }
        put("bytes", `443 前端累计接入 ${number(totals.connections)} 条连接 · 接收 ${volume(totals.bytesIn)} · 发送 ${volume(totals.bytesOut)}`);
        put("note", "连接计数从当前 HAProxy 工作进程启动时算起。Web 主备回程只覆盖默认后端，连接数之和不一定等于 443 前端总数。整机负载和网卡流量包含其他服务。");
    }

    function details(data) {
        const primary = !relays[view];
        const { edge, direct, latest, history } = data;
        const shared = view === "47" && !primary;
        find("web-counters").hidden = !primary && !(shared && webHost.data);
        find("web-caption").hidden = !shared;
        if (shared) {
            if (webHost.data) web(webHost.data);
            find("web-caption").textContent = webHost.data ? "全站 HTTPS · 含其他域名，连接数不是 Token 请求量" : "全站 HTTPS 数据暂时不可用";
        }
        find("relay-counters").hidden = primary;
        find("relay-plots").hidden = primary;
        find("limit-panel").hidden = primary;
        if (primary) web(data); else relay(data);
        if (shared) put("scope", "仅统计压缩网关处理的请求，含 HAProxy 健康检查。故障时自动透传的新连接只计入全站统计。");
        put("memory", available(data));
        put("capacity", `总计 ${Math.round(mib(data.total))} MiB · 可用 ${Math.round(100 * latest.available / data.total)}%`);
        put("edge", mb(edge.current));
        put("edge-limit", `峰值 ${mb(edge.peak)} · ${edge.max ? `上限 ${mib(edge.max)} MiB` : "未单独设限"}`);
        put("cpu", percent(latest.cpu));
        put("load", `${data.cores} 核 · 负载 ${data.load.map(n => n.toFixed(2)).join(" / ")}`);
        find("metric-tx").replaceChildren(outbound(view, latest.tx));
        put("rx", `入站 ${rate(latest.rx)}`);
        put("range", `${clock(history[0][0])} — ${clock(data.at)}`);
        plot("req", history, 1, primary ? "443 新连接 / 采样区间" : "HTTP 请求 / 采样区间", number);
        plot("mem", history, 5, primary ? "HAProxy 内存" : "网关内存", mb);
        put("detail", `监测进程 OOM 终止 ${edge.killed + (direct?.killed ?? 0)} 次 · 整机 Swap 已用 ${mb(data.swap)} · 内存等待 ${data.pressure.toFixed(2)}%`);
        put("activity-title", `最近的${primary ? "全站 443 连接" : "请求"}活动（按约 10 秒汇总）`);
        const rows = history.filter(row => row[1] > 0 || row[2] > 0 || row[3] > 0 ||
            (!primary && row.slice(11).some(n => n > 0))).slice(-30).reverse();
        find("metric-events").replaceChildren(...rows.map(([at, requests, encoded, failures, , edgeBytes, , , , , , rejected, originFailures, originRejected, upstream, invalid]) => {
            const li = document.createElement("li");
            const when = document.createElement("time");
            when.textContent = clock(at);
            const value = document.createElement("span");
            value.textContent = primary ?
                `新连接 +${requests} · 接收 ${mb(encoded)} · 发送 ${mb(failures)} · HAProxy ${mb(edgeBytes)}` :
                `接收 ${number(requests)} · 压缩 ${number(encoded)} · 转发失败 ${number(total(failures, originFailures))} · 拒绝 ${number(total(rejected, originRejected))} · 上游 5xx ${number(upstream)} · 解压异常 ${number(invalid)}`;
            li.append(when, value);
            return li;
        }));
        if (!rows.length) find("metric-events").textContent = "暂无活动增量。";
    }

    function render() {
        if (!fleet) return;
        for (const button of tabs) button.setAttribute("aria-pressed", String(button.dataset.view === view));
        const both = view === "compare";
        incidents.hidden = !both && !relays[view];
        if (!incidents.hidden) showIncidents();
        find("comparison").hidden = !both;
        find("metric-body").hidden = both || !hosts[view];
        const visible = both ? Object.keys(entries) : [view];
        const messages = [];
        if (webHost.data && visible.includes("47") &&
            (!webHost.data.totals.wgUp || !webHost.data.totals.sshUp)) messages.push(`${nodeName("47")}：全站主备线路异常。`);
        for (const id of visible) {
            const warning = hosts[id] ? warnings(hosts[id]) : "没有最近 35 秒内的有效快照。";
            if (warning) messages.push(`${nodeName(id)}：${warning}`);
        }
        put("warning", messages.join(" "));
        put("time", both ? "每 10 秒采集" : hosts[view] ? `采样于 ${clock(hosts[view].at)}` : "");
        put("state", both ? `${visible.filter(id => hosts[id]).length}/${visible.length} 台有数据` :
            hosts[view] ? memoryLabel(hosts[view]) : "数据不可用");
        find("metric-state").classList.toggle("locked", messages.length > 0);
        if (both) compare();
        else if (hosts[view]) details(hosts[view]);
    }

    async function read(id, url, output) {
        try {
            const res = await fetch(url, { cache: "no-store", credentials: "same-origin",
                redirect: "error", signal: AbortSignal.timeout(6000) });
            if (res.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
            if (!res.ok) throw new Error("unavailable");
            const data = await res.json();
            output[id] = data.status === "ok" ? data : null;
        } catch {
            output[id] = null;
        }
    }
    async function readDetails() {
        // Only fetch the selected entry's 24-hour history and admin setting.
        const relay = view === "compare" ? Object.values(relays)[0] : relays[view];
        if (relay) await Promise.all([readLimit(relay), readIncidents(relay)]);
    }
    async function refreshLoad() {
        if (!fleet || busy || document.hidden) return;
        const current = fleet;
        busy = true;
        await Promise.all([readDetails(), read("data", "primary-load.json", webHost),
            read("data", "dispatch.json", dispatchData), ...fleet.nodes.map(({ id }) =>
            read(id, `nodes/${fleet.revision}/${id}/load.json`, hosts))]);
        if (current !== fleet) return;
        busy = false;
        dispatchPanel.update(fleet, weights, hosts, dispatchData.data);
        render();
        window.dispatchEvent(new CustomEvent("traffic-capacity", { detail: viewerOnly ? null : { fleet, weights, hosts } }));
    }
    function install(next) {
        fleet = next;
        entries = {}; colors = {}; hosts = {}; relays = {}; webHost = {};
        dispatchData = {};
        dispatchPanel.update(null);
        busy = false;
        const bar = document.querySelector(".load-tabs");
        const cards = document.querySelector(".compare-cards");
        tabs = [bar.querySelector('[data-view="compare"]')];
        bar.replaceChildren(...tabs);
        cards.replaceChildren();
        find("host-legend").replaceChildren();
        find("metric-body").hidden = incidents.hidden = true;
        find("comparison").hidden = false;
        find("compare-plots").replaceChildren();
        if (!fleet) {
            find("pool-pressure").replaceChildren();
            find("pool-note").textContent = find("pressure-period").textContent = "";
            find("fleet-summary").textContent = "";
            find("capacity-plan").textContent = "";
            put("warning", "节点清单不可用。");
            put("state", "未知");
            return;
        }
        for (const [index, node] of fleet.nodes.entries()) {
            const { id, mode } = node;
            entries[id] = node;
            colors[id] = "abcdefghij"[index];
            if (mode === "relay") relays[id] = {
                prefix: `nodes/${fleet.revision}/${id}/`, setting: null, pending: null, writing: false, result: "",
            };
            const tab = make("button", "", colors[id]);
            tab.dataset.view = id;
            tabs.push(tab);
            bar.append(tab);
            const card = make("div", "", "compare-card " + colors[id]);
            card.id = "host-" + id;
            cards.append(card);
            find("host-legend").append(make("span", "", colors[id]));
        }
        const planned = fleet.nodes.filter(n => n.dns).reduce((sum, n) => sum + n.plannedMbps, 0);
        find("fleet-summary").textContent = `${fleet.nodes.length} 台入口 · ${Object.keys(relays).length} 台压缩 · ` +
            `已登记 DNS 节点的规划带宽合计 ${planned} Mbps（含共享业务，非可用吞吐）`;
        view = "compare";
        try {
            const saved = sessionStorage.getItem("uptime-load-view");
            if (Object.hasOwn(entries, saved)) view = saved;
        } catch { /* storage may be disabled */ }
        for (const button of tabs) button.onclick = async () => {
            if (!fleet) return;
            view = button.dataset.view;
            try { sessionStorage.setItem("uptime-load-view", view); } catch { /* optional */ }
            find("metric-activity").open = false;
            incidentLimit = 30;
            render();
            await readDetails();
            render();
        };
        focusIncidents();
    }
    find("compare-window").onchange = compare;
    window.addEventListener("hashchange", focusIncidents);
    let viewerOnly = true;
    window.addEventListener("traffic-fleet", ({ detail }) => {
        viewerOnly = detail.viewerOnly;
        shares = detail.config?.shares ?? null;
        weights = detail.config?.fleet === detail.fleet?.revision ? detail.config?.weights ?? null : null;
        if (viewerOnly || !detail.fleet || detail.fleet.revision !== fleet?.revision) {
            window.dispatchEvent(new CustomEvent("traffic-capacity", { detail: null }));
        }
        if (!detail.fleet || detail.fleet.revision !== fleet?.revision) install(detail.fleet);
        for (const [i, tab] of tabs.slice(1).entries()) {
            const id = tab.dataset.view;
            tab.textContent = `${nodeName(id)} · ${relays[id] ? "压缩" : "主入口"}`;
            find("host-legend").children[i].textContent = "● " + nodeName(id);
        }
        refreshLoad();
    });
})();
