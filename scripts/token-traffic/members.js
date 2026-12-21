"use strict";

// Registry changes and DNS drafts are deliberately independent. Only
// reservations can be deleted here; installed workers must drain first.
(() => {
    const el = id => document.getElementById(id);
    const open = el("open-members"), panel = el("members"), add = el("register-member");
    const ip = el("member-ip"), rate = el("member-mbps"), message = el("member-message");
    let current, registry, saving = false, generation = 0;
    const editor = el("alias-editor"), alias = el("alias-input"), error = el("alias-error");
    let editing, timer;
    const tasks = { preflight: "环境预检", deploy: "一键部署", verify: "重新验收" };
    const statuses = {
        unbound: "待运维绑定 · 核准 SSH 别名、主机指纹和独立安装包后重新预检",
        identity: "身份核验未通过 · 请核对主机指纹、SSH 别名和安装包版本",
        environment: "预检未通过 · 请核对 SSH 登录、系统、端口、回源和证书签发条件",
        expired: "预检已失效 · 请重新检查环境",
        ready: "环境预检通过 · 10 分钟内可部署",
        review: "部署结果待运维核对 · 请勿重复安装",
        unverified: "验收未通过 · 请核对安装状态、双回源、TLS 和监控采样",
        healthy: "健康验收通过 · 等待正式清单和 DNS 记录绑定，尚未分流",
    };
    const active = job => ["queued", "running"].includes(job?.status);
    function jobLabel(job) {
        if (!job) return "已登记 · 下一步：环境预检";
        if (!active(job)) return statuses[job.status] || "状态待确认";
        if (Date.now() - job.at > (job.status === "queued" ? 90000 : 1250000)) {
            return "任务超时 · 请联系运维核对，勿重复提交";
        }
        return job.status === "queued" ? `${tasks[job.action]}已排队` :
            job.action === "deploy" ? "正在部署并验收" : `${tasks[job.action]}中`;
    }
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
        const busy = Object.values(registry?.jobs ?? {}).some(active);
        clearTimeout(timer);
        if (busy && !panel.hidden && !saving) timer = setTimeout(refresh, 3000);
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
            return actions;
        }
        for (const n of fleet.nodes) {
            const id = n.id;
            if (id === "47") { row(n, `主入口 · ${weights ? `DNS ${weights[id]}%` : "始终保留"}`); continue; }
            if (!n.dns) {
                row(n, `${id} · ${n.mbps} Mbps · ${hosts[id] ? "已接入监控" : "等待监控采样"} · 未绑定 DNS，尚未分流`);
                continue;
            }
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
                const actions = row(n, "已暂停分流 · " + (active === null ? "正在确认剩余请求" : active ? `还有 ${active} 个请求正在处理` :
                    d.tcp ? `还有 ${d.tcp} 条连接未结束` :
                    quiet ? "近 10 分钟没有请求，可联系运维检查" : "等待旧地址缓存过期和连接结束"));
                if (id.startsWith("e") && d && d.latest.limit === d.totals.originLimit &&
                    Date.now() - d.at >= 0 && Date.now() - d.at < 35000 && weights["47"] > 1) {
                    const start = document.createElement("button");
                    start.textContent = "预览启用 1%";
                    start.disabled = saving || !registry;
                    start.onclick = () => window.dispatchEvent(new CustomEvent("traffic-draft", { detail: {
                        fleet: fleet.revision, expected: weights, id, enable: true,
                        target: { ...weights, "47": weights["47"] - 1, [id]: 1 },
                    } }));
                    actions.append(start);
                }
            }
        }
        for (const n of registry?.pending ?? []) {
            const job = registry.jobs?.[n.id];
            const locked = active(job) || ["review", "unverified", "healthy"].includes(job?.status);
            const title = `${n.id} · ${n.mbps} Mbps · ${jobLabel(job)}`;
            const actions = row(n, title, locked ? null : "撤销登记", () => {
                if (confirm(`撤销 ${registry.aliases[n.id] || n.id}（${n.address}）的登记？`)) save({ action: "cancel", id: n.id });
            });
            if (active(job)) continue;
            const action = job?.status === "ready" ? "deploy" : locked ? "verify" : "preflight";
            const next = document.createElement("button");
            next.textContent = tasks[action];
            next.dataset.task = action;
            next.disabled = saving || busy;
            next.className = "primary";
            next.onclick = () => {
                if (action === "deploy" && !confirm(`部署 ${n.id}（${n.address}）？将安装网关、双回源、证书和监控，启用 80/443 并自动验收。不会修改 DNS。`)) return;
                save({ action, id: n.id });
            };
            actions.prepend(next);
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
                message.textContent = `${added.id} 已登记。请点「环境预检」查看接入条件。`;
                ip.value = "";
            } else if (tasks[change.action]) {
                message.textContent = "";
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
    el("close-members").onclick = () => { panel.hidden = true; clearTimeout(timer); };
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
