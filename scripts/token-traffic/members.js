"use strict";

// Registry changes and DNS drafts are deliberately independent. Only
// reservations can be deleted here; installed workers must drain first.
(() => {
    const el = id => document.getElementById(id);
    const open = el("open-members"), panel = el("members"), add = el("register-member");
    const ip = el("member-ip"), rate = el("member-mbps"), message = el("member-message");
    let current, registry, saving = false, generation = 0;

    function draw() {
        if (!current) return;
        const { fleet, weights, hosts } = current;
        const list = el("member-list");
        list.replaceChildren();
        function row(node, status, action, click) {
            const line = document.createElement("div");
            line.className = "row";
            const title = document.createElement("strong"), note = document.createElement("small");
            title.textContent = `${node.id} · ${node.address}`;
            note.textContent = status;
            line.append(title, note);
            if (action) {
                const button = document.createElement("button");
                button.textContent = action;
                button.dataset.slot = node.id;
                button.disabled = saving || !registry;
                button.onclick = click;
                line.append(button);
            }
            list.append(line);
        }
        for (const n of fleet.nodes) {
            const id = n.id;
            if (id === "47") { row(n, "恢复入口 · 始终保留"); continue; }
            if (!n.dns) { row(n, hosts[id] ? "监控已接入 · 等待验收" : "等待监控"); continue; }
            if (!weights) { row(n, "配比待核验"); continue; }
            if (weights[id]) {
                row(n, `在线 · DNS ${weights[id]}%`, "排空草稿", () => {
                    const target = drainDraft(id, fleet, weights, hosts);
                    if (!target) {
                        message.textContent = "其他活跃压缩节点没有足够的已核实余量。请到下方手动评估配比。";
                        return;
                    }
                    window.dispatchEvent(new CustomEvent("traffic-draft", {
                        detail: { fleet: fleet.revision, expected: weights, target, id },
                    }));
                });
            } else {
                const d = hosts[id];
                const active = d && d.totals.originActive !== null ? Math.max(d.latest.active, d.totals.originActive) : null;
                const recent = d?.history.filter(r => d.at - r[0] <= 600000);
                const quiet = recent?.length >= 58 && d.at - d.history[0][0] >= 600000 &&
                    d.at - recent[0][0] >= 580000 && d.totals.originLimit === d.latest.limit &&
                    recent.every((r, i) => [1, 9, 11, 13].every(k => r[k] === 0) &&
                        (!i || r[0] - recent[i - 1][0] <= 20000));
                row(n, "DNS 已暂停 · " + (active === null ? "等待双端采样" : active ? `${active} 个请求处理中` :
                    d.tcp ? `仍有 ${d.tcp} 条边缘连接` :
                    quiet ? "近 10 分钟无请求，待运维复核" : "等待缓存和长连接排空"));
            }
        }
        for (const n of registry?.pending ?? []) {
            row(n, `已登记 · ${n.mbps} Mbps · 待部署`, "撤销登记", () => {
                if (confirm(`撤销 ${n.id}（${n.address}）的待部署登记？`)) save({ action: "cancel", id: n.id });
            });
        }
        add.disabled = saving || !registry || fleet.nodes.length + registry.pending.length >= 10;
    }

    async function request(payload) {
        const opts = { credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store",
            signal: AbortSignal.timeout(5000) };
        if (payload) Object.assign(opts, { method: "POST", body: JSON.stringify(payload),
            headers: { "Content-Type": "application/json", "X-Traffic-Control": "1" } });
        const r = await fetch("members", opts);
        if (!r.ok) throw new Error(String(r.status));
        const data = await r.json();
        if (data.fleet !== current?.fleet.revision || !Array.isArray(data.pending)) throw new Error("409");
        return data;
    }
    async function refresh() {
        if (saving || !current) return;
        const token = ++generation;
        try {
            const result = await request();
            if (token !== generation) return;
            registry = result;
            open.hidden = false;
        } catch (err) {
            if (token !== generation) return;
            registry = null;
            open.hidden = panel.hidden = true;
        }
        draw();
    }
    async function save(change) {
        if (!registry || !current || saving) return;
        const token = ++generation;
        saving = true;
        draw();
        try {
            const data = await request({ ...change, fleet: registry.fleet, revision: registry.revision });
            if (token !== generation) return;
            registry = data;
            if (change.action === "add") {
                const added = data.pending.find(n => n.address === change.address);
                message.textContent = `${added.id} 已登记。下一步：把此编号和已配置的 SSH 别名交给运维。`;
                ip.value = "";
            } else message.textContent = `${change.id} 的登记已撤销。`;
        } catch (err) {
            message.textContent = err.message === "400" ? "请检查公网 IPv4、带宽或重复地址。" :
                err.message === "409" ? "清单已变化或已满，请刷新后核对。" : "未确认登记结果，请刷新核对。";
            registry = null;
        } finally {
            saving = false;
            if (registry) draw(); else await refresh();
        }
    }
    open.onclick = () => { panel.hidden = !panel.hidden; if (!panel.hidden) refresh(); };
    el("close-members").onclick = () => { panel.hidden = true; };
    add.onclick = () => {
        if (!ip.value.trim() || !Number.isInteger(rate.valueAsNumber) || !rate.checkValidity()) {
            message.textContent = "请填写公网 IPv4 和整数带宽。";
            return;
        }
        save({ action: "add", address: ip.value.trim(), mbps: rate.valueAsNumber });
    };
    window.addEventListener("traffic-capacity", ({ detail }) => {
        if (current?.fleet.revision !== detail?.fleet.revision) {
            generation++;
            registry = null;
            panel.hidden = open.hidden = true;
            message.textContent = "";
        }
        current = detail;
        refresh();
    });
})();
