"use strict";

(() => {
    const find = id => document.getElementById(id);
    const put = (id, value) => { find("metric-" + id).textContent = value; };
    const mib = n => n / 1048576;
    const mb = n => `${mib(n).toFixed(1)} MiB`;
    const volume = n => mib(n) < 1024 ? mb(n) : `${(mib(n) / 1024).toFixed(1)} GiB`;
    const number = n => n === null ? "—" : n.toLocaleString("zh-CN");
    const rate = n => n === null ? "—" : `${n.toFixed(2)} Mbps`;
    const clock = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
    const percent = n => n === null ? "—" : `${n.toFixed(1)}%`;
    const available = d => `${Math.round(mib(d.latest.available))} MiB`;
    const memoryLabel = d => ({ normal: "内存正常", watch: "关注内存", high: "内存紧张" })[d.memoryState];
    const endpoints = { "47": "primary-load.json", "115": "load.json" };
    const tabs = [...document.querySelectorAll("button[data-view]")];
    let view = "compare";
    try {
        const saved = sessionStorage.getItem("uptime-load-view");
        if (Object.hasOwn(endpoints, saved)) view = saved;
    } catch { /* storage may be disabled */ }
    const hosts = {};
    let busy = false;

    function make(tag, value, cls = "") {
        const el = document.createElement(tag);
        el.className = cls;
        el.textContent = value;
        return el;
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

    function compareCard(id, data) {
        const card = find("host-" + id);
        const title = make("div", "", "row");
        title.append(make("h2", id === "47" ? "47 · 常规入口" : "115 · 压缩入口", id === "47" ? "a" : "b"));
        card.replaceChildren(title);
        if (!data) {
            card.append(make("p", "采集不可用，暂停显示该机数据。", "warn"));
            return;
        }
        title.append(make("small", `${clock(data.at)} · ${memoryLabel(data)}`, data.memoryState === "normal" ? "" : "warn"));
        const grid = make("div", "", "compare-stats");
        for (const [label, value] of [
            [`整机 CPU · ${data.cores} 核`, percent(data.latest.cpu)],
            [`可用内存 · ${Math.round(data.latest.available * 100 / data.total)}%`, available(data)],
            ["出站", rate(data.latest.tx)], ["入站", rate(data.latest.rx)],
        ]) {
            const cell = make("div", "");
            cell.append(make("small", label), make("strong", value));
            grid.append(cell);
        }
        card.append(grid, make("p", `总内存 ${mb(data.total)} · ${id === "47" ? "HAProxy" : "压缩网关"} ${mb(data.edge.current)}`));
    }

    function compare() {
        const live = Object.entries(hosts).filter(([, data]) => data);
        for (const id of Object.keys(endpoints)) compareCard(id, hosts[id]);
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
                const color = id === "47" ? "a" : "b";
                const path = document.createElementNS(ns, "path");
                path.setAttribute("d", line(rows, index, start, range, ceiling));
                path.setAttribute("class", color);
                path.setAttribute("stroke", "currentColor");
                path.setAttribute("stroke-width", "2");
                path.setAttribute("fill", "none");
                svg.append(path);
                const value = index === 4 ? Math.min(...rows.map(r => r[4])) : peaks[i];
                legend.append(make("small", `${id} ${index === 4 ? "最低" : "峰值"} ${value === null ? "—" : format(value)}`, color));
            });
            container.append(heading, svg, legend);
            charts.append(container);
        }
    }

    function warnings(data) {
        const messages = [];
        if (data.memoryState !== "normal") messages.push("整机可用内存偏低、进程接近上限或出现内存等待，请先减少并发。");
        if (data.edge.killed + (data.direct?.killed ?? 0) > 0) messages.push("检测到进程曾因内存耗尽被终止。");
        if (data.latest.failures > 0) messages.push(`本次采样新出现 ${data.latest.failures} 次转发失败。`);
        if (data.totals.wgUp === 0 || data.totals.sshUp === 0) messages.push("Web 回程存在异常，请检查主备链路。");
        return messages.join(" ");
    }

    function relay(data) {
        const { direct, totals, latest, interval } = data;
        put("title", "115 · 压缩入口");
        put("scope", "网关 HTTP 请求数包含网页、模型列表、推理和健康检查。");
        put("process", "压缩网关内存");
        put("rpm", interval ? `${number(interval.requests)} 次${interval.complete ? "" : "（部分）"}` : "—");
        put("last", latest.requests === null ? "等待下一次采样" :
            `最近区间 +${latest.requests} · 压缩 +${latest.encoded}`);
        put("total", number(totals.requests));
        put("tcp", `现有 ${data.tcp} 条 TCP 连接`);
        put("zstd", number(totals.encoded));
        put("saving", totals.plain ? `请求体节省 ${((1 - totals.wire / totals.plain) * 100).toFixed(1)}%` : "尚无压缩样本");
        put("errors", number(totals.failures));
        put("bytes", `域名分流进程 ${mb(direct.current)}，上限 ${mb(direct.max)} · 已压缩请求体 ${mb(totals.plain)} → ${mb(totals.wire)}`);
        put("note", "累计值从网关本次启动算起。TCP 连接数不等于并发请求数。网关最多同时处理 12 个请求，超出返回 503。");
    }

    function web({ totals, latest, interval, tcp }) {
        put("title", "47 · HAProxy 全站 HTTPS");
        put("scope", "443 由多个域名共用，TLS 透传。这里统计 TCP 连接，不是 Sub2API 的 HTTP 请求。");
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
        const primary = view === "47";
        const { edge, direct, latest, history } = data;
        find("web-counters").hidden = !primary;
        find("relay-counters").hidden = primary;
        if (primary) web(data); else relay(data);
        put("memory", available(data));
        put("capacity", `总计 ${Math.round(mib(data.total))} MiB · 可用 ${Math.round(100 * latest.available / data.total)}%`);
        put("edge", mb(edge.current));
        put("edge-limit", `峰值 ${mb(edge.peak)} · ${edge.max ? `上限 ${mib(edge.max)} MiB` : "未单独设限"}`);
        put("cpu", percent(latest.cpu));
        put("load", `${data.cores} 核 · 负载 ${data.load.map(n => n.toFixed(2)).join(" / ")}`);
        put("tx", rate(latest.tx));
        put("rx", `入站 ${rate(latest.rx)}`);
        put("range", `${clock(history[0][0])} — ${clock(data.at)}`);
        plot("req", history, 1, primary ? "443 新连接 / 采样区间" : "HTTP 请求 / 采样区间", number);
        plot("mem", history, 5, primary ? "HAProxy 内存" : "网关内存", mb);
        put("detail", `监测进程 OOM 终止 ${edge.killed + (direct?.killed ?? 0)} 次 · 整机 Swap 已用 ${mb(data.swap)} · 内存等待 ${data.pressure.toFixed(2)}%`);
        put("activity-title", `最近的${primary ? "全站 443 连接" : "请求"}活动（按约 10 秒汇总）`);
        const rows = history.filter(row => row[1] > 0 || row[2] > 0 || row[3] > 0).slice(-30).reverse();
        find("metric-events").replaceChildren(...rows.map(([at, requests, encoded, failures, , edgeBytes]) => {
            const li = document.createElement("li");
            const when = document.createElement("time");
            when.textContent = clock(at);
            const value = document.createElement("span");
            value.textContent = primary ?
                `新连接 +${requests} · 接收 ${mb(encoded)} · 发送 ${mb(failures)} · HAProxy ${mb(edgeBytes)}` :
                `接收 +${requests} · 压缩 +${encoded} · 转发失败 +${failures} · 网关 ${mb(edgeBytes)}`;
            li.append(when, value);
            return li;
        }));
        if (!rows.length) find("metric-events").textContent = "暂无活动增量。";
    }

    function render() {
        for (const button of tabs) button.setAttribute("aria-pressed", String(button.dataset.view === view));
        const both = view === "compare";
        find("comparison").hidden = !both;
        find("metric-body").hidden = both || !hosts[view];
        const visible = both ? Object.keys(endpoints) : [view];
        const messages = [];
        for (const id of visible) {
            const warning = hosts[id] ? warnings(hosts[id]) : "没有最近 35 秒内的有效快照。";
            if (warning) messages.push(`${id}：${warning}`);
        }
        put("warning", messages.join(" "));
        put("time", both ? "每 10 秒刷新" : hosts[view] ? `采样于 ${clock(hosts[view].at)}` : "");
        put("state", both ? (messages.length ? "请检查" : "两台采集中") :
            hosts[view] ? memoryLabel(hosts[view]) : "数据不可用");
        find("metric-state").classList.toggle("locked", messages.length > 0);
        if (both) compare();
        else if (hosts[view]) details(hosts[view]);
    }

    async function read(id, url) {
        try {
            const res = await fetch(url, { cache: "no-store", credentials: "same-origin",
                redirect: "error", signal: AbortSignal.timeout(6000) });
            if (res.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
            if (!res.ok) throw new Error("unavailable");
            const data = await res.json();
            hosts[id] = data.status === "ok" ? data : null;
        } catch {
            hosts[id] = null;
        }
    }
    async function refreshLoad() {
        if (busy || document.hidden) return;
        busy = true;
        await Promise.all(Object.entries(endpoints).map(([id, url]) => read(id, url)));
        busy = false;
        render();
    }
    for (const button of tabs) button.onclick = () => {
        view = button.dataset.view;
        try { sessionStorage.setItem("uptime-load-view", view); } catch { /* optional */ }
        find("metric-activity").open = false;
        render();
    };
    find("compare-window").onchange = compare;
    find("refresh").addEventListener("click", refreshLoad);
    document.addEventListener("visibilitychange", refreshLoad);
    refreshLoad();
    setInterval(refreshLoad, 10000);
})();
