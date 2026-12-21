"use strict";

// Registry changes and DNS drafts are deliberately independent. Only
// reservations can be deleted here; installed workers must drain first.
(() => {
    const el = id => document.getElementById(id);
    const open = el("open-members"), panel = el("members"), add = el("register-member");
    const ip = el("member-ip"), rate = el("member-mbps"), message = el("member-message");
    let current, registry, saving = false, generation = 0;
    const editor = el("alias-editor"), alias = el("alias-input"), error = el("alias-error");
    let editing;
    function editName(node) {
        editing = { id: node.id, revision: registry.revision, fleet: registry.fleet };
        el("alias-target").textContent = `${node.id} · ${node.address}`;
        alias.value = registry.aliases[node.id] ?? "";
        error.textContent = "";
        editor.showModal();
        alias.select();
    }
    el("alias-cancel").onclick = () => editor.close();
    el("alias-form").onsubmit = event => {
        event.preventDefault();
        if (saving) return;
        if (!registry || editing.revision !== registry.revision || editing.fleet !== registry.fleet) {
            error.textContent = "节点信息已变化，请关闭窗口后重新编辑。";
            return;
        }
        const name = alias.value.trim().normalize("NFKC");
        if (name === (registry.aliases[editing.id] ?? "")) return editor.close();
        save({ action: "rename", id: editing.id, alias: name });
    };
    editor.oncancel = event => { if (saving) event.preventDefault(); };

    function draw() {
        if (!current) return;
        const { fleet, weights, hosts } = current;
        const list = el("member-list");
        list.replaceChildren();
        function row(node, status, action, click) {
            const line = document.createElement("div");
            line.className = "row";
            const title = document.createElement("strong"), note = document.createElement("small");
            const name = registry?.aliases[node.id];
            title.textContent = `${name || node.id} · ${node.address}`;
            title.title = `节点编号：${node.id}`;
            note.textContent = status;
            const actions = document.createElement("div");
            actions.className = "tools";
            const rename = document.createElement("button");
            rename.dataset.rename = node.id;
            rename.textContent = name ? "修改别名" : "设置别名";
            rename.disabled = saving || !registry;
            rename.onclick = () => editName(node);
            actions.append(rename);
            line.append(title, note, actions);
            if (action) {
                const button = document.createElement("button");
                button.textContent = action;
                button.dataset.slot = node.id;
                button.disabled = saving || !registry;
                button.onclick = click;
                actions.append(button);
            }
            list.append(line);
        }
        for (const n of fleet.nodes) {
            const id = n.id;
            if (id === "47") { row(n, `主入口 · ${weights ? `DNS ${weights[id]}%` : "始终保留"}`); continue; }
            if (!n.dns) { row(n, hosts[id] ? "已接入监控，等待上线检查" : "等待接入监控"); continue; }
            if (!weights) { row(n, "暂时无法读取分流比例"); continue; }
            if (weights[id]) {
                row(n, `分流中 · DNS ${weights[id]}%`, "预览暂停方案", () => {
                    const target = drainDraft(id, fleet, weights, hosts);
                    if (!target) {
                        message.textContent = `暂时无法为 ${nodeName(id)} 生成方案。其他压缩节点可能太忙、出现异常或数据不足。请查看近 20 分钟的负载。`;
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
                row(n, "已暂停分流 · " + (active === null ? "正在确认剩余请求" : active ? `还有 ${active} 个请求正在处理` :
                    d.tcp ? `还有 ${d.tcp} 条连接未结束` :
                    quiet ? "近 10 分钟没有请求，可联系运维检查" : "等待旧地址缓存过期和连接结束"));
            }
        }
        for (const n of registry?.pending ?? []) {
            row(n, `已登记 · ${n.mbps} Mbps · 待部署`, "撤销登记", () => {
                if (confirm(`撤销 ${registry.aliases[n.id] || n.id}（${n.address}）的登记？`)) save({ action: "cancel", id: n.id });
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
        if (data.fleet !== current?.fleet.revision || !Array.isArray(data.pending) || !data.aliases) throw new Error("409");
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
            editor.close();
        }
        draw();
    }
    async function save(change) {
        if (!registry || !current || saving) return;
        const token = ++generation;
        const previous = registry.aliases[change.id] || change.id;
        saving = el("alias-save").disabled = el("alias-cancel").disabled = true;
        draw();
        try {
            const data = await request({ ...change, fleet: registry.fleet, revision: registry.revision });
            if (token !== generation) return;
            registry = data;
            if (change.action === "add") {
                const added = data.pending.find(n => n.address === change.address);
                message.textContent = `已登记，编号为 ${added.id}。请把编号和 SSH 别名交给运维完成部署。`;
                ip.value = "";
            } else if (change.action === "rename") {
                editor.close();
                message.textContent = change.alias ? "别名已保存。" : "已恢复显示节点编号。";
                window.dispatchEvent(new CustomEvent("traffic-renamed"));
            } else message.textContent = `${previous} 的登记已撤销。`;
        } catch (err) {
            if (token !== generation) return;
            if (change.action === "rename" && err.message === "400") {
                error.textContent = "请使用不重复的名称，以中文、字母或数字开头。不能使用节点编号或 IP 地址。";
                return;
            }
            editor.close();
            message.textContent = err.message === "400" ? "请检查公网 IP 和带宽，并确认这个 IP 没有登记过。" :
                err.message === "409" ? "节点列表已更新或数量已达上限，请刷新后查看。" : "暂时无法确认结果，请刷新查看节点列表。";
            registry = null;
        } finally {
            saving = el("alias-save").disabled = el("alias-cancel").disabled = false;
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
            editor.close();
            message.textContent = "";
        }
        current = detail;
        refresh();
    });
})();
