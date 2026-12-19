"use strict";

// The dashboard hands an existing Kuma login to the same-origin session
// endpoint. The server decides access; visibility of this link grants nothing.
(() => {
    if (location.origin !== "https://uptime.72602.space") return;
    const destination = location.pathname === "/dashboard" && new URLSearchParams(location.search).get("traffic");
    const next = destination === "lab" ? "/traffic/lab/" : "/traffic/";
    let pending = destination === "lab" || destination === "dns";
    let signed = false, busy = false;
    const link = document.createElement("a");
    link.href = next;
    link.textContent = "Token 分流";
    link.className = "btn btn-normal mx-2";

    function session(token) {
        const headers = { "X-Traffic-Session": "1" };
        if (token) headers.Authorization = `Bearer ${token}`;
        return fetch("/traffic/session", {
            method: "POST", headers, credentials: "same-origin", mode: "same-origin",
            cache: "no-store", redirect: "error", keepalive: true,
        });
    }
    function revoke() {
        session(null).catch(() => {});
    }
    async function enter() {
        if (!signed || busy) return;
        pending = false;
        busy = true;
        link.textContent = "正在验证…";
        try {
            const store = localStorage.remember === "0" ? sessionStorage : localStorage;
            const token = store.getItem("token");
            if (!token || token === "autoLogin") throw new Error();
            const response = await session(token);
            if (!signed || token !== store.getItem("token")) {
                revoke();
                return;
            }
            if (response.status !== 204) throw new Error();
            location.replace(next);
        } catch {
            link.textContent = "分流验证失败，点击重试";
        } finally {
            busy = false;
        }
    }
    link.onclick = event => { event.preventDefault(); enter(); };
    function update() {
        const header = document.querySelector("header");
        const signedIn = document.querySelector('header a[href="/manage-status-page"], nav.bottom-nav a[href="/settings"]');
        if (!header || !signedIn) {
            if (signed) revoke();
            signed = false;
            link.remove();
        } else {
            signed = true;
            if (!header.contains(link)) header.insertBefore(link, header.querySelector("ul.nav"));
            if (pending) enter();
        }
    }
    new MutationObserver(update).observe(document.body, { subtree: true, childList: true });
    update();
})();
