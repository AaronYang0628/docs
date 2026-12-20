"use strict";

const { readFile } = require("node:fs/promises");
const primary = "47.110.67.161";
const maxAge = 360_000;

// This is a one-way projection, never a source of instructions to the host.
// Do not pass through provider responses, record IDs, or error details.
function project(snapshot, now = Date.now()) {
    if (!snapshot || snapshot.error || snapshot.primary !== primary ||
        !Number.isSafeInteger(snapshot.observedAt) || snapshot.observedAt > now + 5000) {
        return { status: "unknown" };
    }
    if (now - snapshot.observedAt > maxAge) return { status: "stale" };
    const { observedAt, primaryOnly, primaryPercent, secondaryPercent, secondaryEnabled, weighted, ttl } = snapshot;
    if (![primaryPercent, secondaryPercent].every(n => typeof n === "number" && n >= 0 && n <= 100) ||
        Math.abs(primaryPercent + secondaryPercent - 100) > 0.01 ||
        typeof primaryOnly !== "boolean" || typeof secondaryEnabled !== "boolean" ||
        (primaryOnly && (primaryPercent !== 100 || secondaryEnabled))) {
        return { status: "unknown" };
    }
    const canary = weighted === true && secondaryEnabled && Number.isInteger(secondaryPercent) &&
        secondaryPercent > 0 && secondaryPercent < 100 && primaryPercent === 100 - secondaryPercent && ttl === 600;
    return {
        status: primaryOnly ? "primary" : canary ? "canary" : "changed",
        observedAt, primaryPercent, secondaryPercent,
        weighted: typeof weighted === "boolean" ? weighted : null,
        ttl: Number.isSafeInteger(ttl) && ttl > 0 ? ttl : null,
    };
}

async function configuration() {
    try {
        return project(JSON.parse(await readFile("/run/uptime-traffic/status.json", "utf8")));
    } catch {
        return { status: "unknown" };
    }
}

// A dated, directed probe result is not a live health signal and
// can never be used to release the acceptance lock.
async function lastValidation() {
    try {
        const receipt = JSON.parse(await readFile("/run/uptime-traffic/validation.json", "utf8"));
        if (["restricted-https", "direct-https"].includes(receipt.scope) && receipt.result === "passed" &&
            Number.isSafeInteger(receipt.checkedAt) && receipt.checkedAt > 0 && receipt.checkedAt <= Date.now()) {
            return receipt.checkedAt;
        }
    } catch {
        // Missing on a new boot or before the first successful check.
    }
    return null;
}

module.exports = { configuration, project, lastValidation };
