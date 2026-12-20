"use strict";

(() => {
    const find = id => document.getElementById(id);
    const put = (id, value) => { find("metric-" + id).textContent = value; };
    const mib = n => n / 1048576;
    const mb = n => `${mib(n).toFixed(1)} MiB`;
    const number = n => n === null ? "—" : n.toLocaleString("zh-CN");
    const rate = n => n === null ? "—" : `${n.toFixed(2)} Mbps`;
    const clock = at => new Date(at).toLocaleTimeString("zh-CN", { hour12: false });
    let busy = false;

    function plot(name, history, index, label, format) {
        const peak = Math.max(0, ...history.map(row => row[index] ?? 0));
        const start = history[0][0], range = Math.max(10000, history.at(-1)[0] - start);
        let last = null, path = "";
        for (const row of history) {
            const at = row[0], value = row[index];
            if (value === null) { last = null; continue; }
            const x = ((at - start) * 480 / range).toFixed(1);
            const y = (69 - value * 65 / Math.max(peak, 1)).toFixed(1);
            path += `${last && at - last < 30000 ? "L" : "M"}${x} ${y}`;
            last = at;
        }
        find(name + "-path").setAttribute("d", path);
        find(name + "-label").textContent = `${label} · 区间峰值 ${format(peak)}`;
    }

    function render(data) {
        if (data.status !== "ok") throw new Error("unavailable");
        const { edge, direct, totals, latest, history, interval } = data;
        put("time", `采样于 ${clock(data.at)}`);
        put("state", { normal: "内存正常", watch: "关注内存", high: "内存紧张" }[data.memoryState]);
        find("metric-state").classList.toggle("locked", data.memoryState !== "normal");
        const messages = [];
        if (data.memoryState !== "normal") messages.push("整机可用内存偏低、进程接近上限或出现内存等待，请先减少并发。");
        if (edge.killed + direct.killed > 0) messages.push("检测到进程曾因内存耗尽被终止。");
        if (latest.failures > 0) messages.push(`本次采样新出现 ${latest.failures} 次转发失败。`);
        put("warning", messages.join(" "));
        put("rpm", interval ? `${number(interval.requests)} 次${interval.complete ? "" : "（部分）"}` : "—");
        put("last", latest.requests === null ? "等待下一次采样" :
            `最近区间 +${latest.requests} · 压缩 +${latest.encoded}`);
        put("total", number(totals.requests));
        put("tcp", `现有 ${data.tcp} 条 TCP 连接`);
        put("zstd", number(totals.encoded));
        put("saving", totals.plain ? `请求体节省 ${((1 - totals.wire / totals.plain) * 100).toFixed(1)}%` : "尚无压缩样本");
        put("errors", number(totals.failures));
        put("memory", `${Math.round(mib(latest.available))} MiB`);
        put("capacity", `总计 ${Math.round(mib(data.total))} MiB · 可用 ${Math.round(100 * latest.available / data.total)}%`);
        put("edge", mb(edge.current));
        put("edge-limit", `峰值 ${mib(edge.peak).toFixed(1)} / 上限 ${mib(edge.max)} MiB`);
        put("cpu", latest.cpu === null ? "—" : `${latest.cpu.toFixed(1)}%`);
        put("load", `${data.cores} 核 · 负载 ${data.load.map(n => n.toFixed(2)).join(" / ")}`);
        put("tx", rate(latest.tx));
        put("rx", `入站 ${rate(latest.rx)}`);
        put("range", `${clock(history[0][0])} — ${clock(data.at)}`);
        plot("req", history, 1, "请求 / 采样区间", number);
        plot("mem", history, 5, "网关内存", mb);
        put("detail", `域名分流进程 ${mb(direct.current)}，上限 ${mb(direct.max)} · 两进程 OOM 终止 ${edge.killed + direct.killed} 次 · 整机 Swap 已用 ${mb(data.swap)} · 内存等待 ${data.pressure.toFixed(2)}%`);
        put("bytes", `仅已压缩的请求体：${mb(totals.plain)} → ${mb(totals.wire)}。网络速率为整张网卡的采样值。`);
        const rows = history.filter(row => row[1] > 0 || row[2] > 0 || row[3] > 0).slice(-30).reverse();
        find("metric-events").replaceChildren(...rows.map(([at, requests, encoded, failures, , edgeBytes]) => {
            const li = document.createElement("li");
            const when = document.createElement("time");
            when.textContent = clock(at);
            const value = document.createElement("span");
            value.textContent = `接收 +${requests} · 压缩 +${encoded} · 转发失败 +${failures} · 网关 ${mb(edgeBytes)}`;
            li.append(when, value);
            return li;
        }));
        if (!rows.length) find("metric-events").textContent = "暂无请求增量。";
        find("metric-body").hidden = false;
    }

    async function refreshLoad() {
        if (busy || document.hidden) return;
        busy = true;
        try {
            const res = await fetch("load.json", { cache: "no-store", credentials: "same-origin",
                redirect: "error", signal: AbortSignal.timeout(6000) });
            if (res.status === 401) { location.replace("/dashboard?traffic=dns"); return; }
            if (!res.ok) throw new Error("unavailable");
            render(await res.json());
        } catch {
            find("metric-body").hidden = true;
            put("time", "");
            put("state", "数据不可用");
            find("metric-state").classList.add("locked");
            put("warning", "未收到最近 35 秒内的有效快照，负载未知。");
        } finally {
            busy = false;
        }
    }
    find("refresh").addEventListener("click", refreshLoad);
    document.addEventListener("visibilitychange", refreshLoad);
    refreshLoad();
    setInterval(refreshLoad, 10000);
})();
