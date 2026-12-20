"use strict";

const { readFile } = require("node:fs/promises");
const primary = "47.110.67.161";
const maxAge = 360_000;
const nodes = ["47", "115", "120"];

function validWeights(value) {
    return !!value && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).length === nodes.length &&
        nodes.every(k => Object.hasOwn(value, k) && Number.isInteger(value[k]) && value[k] >= 0) &&
        value["47"] > 0 && nodes.reduce((sum, k) => sum + value[k], 0) === 100;
}

function sameWeights(a, b) {
    return validWeights(a) && validWeights(b) && nodes.every(k => a[k] === b[k]);
}

// This is a one-way projection, never a source of instructions to the host.
// Do not pass through provider responses, record IDs, or error details.
function project(snapshot, now = Date.now()) {
    if (!snapshot || snapshot.error || snapshot.primary !== primary ||
        !Number.isSafeInteger(snapshot.observedAt) || snapshot.observedAt > now + 5000) {
        return { status: "unknown" };
    }
    if (now - snapshot.observedAt > maxAge) return { status: "stale" };
    const { observedAt, primaryOnly, primaryPercent, secondaryPercent, secondaryEnabled, weighted, ttl } = snapshot;
    const wrqPercent = Object.hasOwn(snapshot, "wrqPercent") ? snapshot.wrqPercent : 0;
    if (![primaryPercent, secondaryPercent, wrqPercent].every(n => typeof n === "number" && n >= 0 && n <= 100) ||
        Math.abs(primaryPercent + secondaryPercent + wrqPercent - 100) > 0.001 ||
        typeof primaryOnly !== "boolean" || typeof secondaryEnabled !== "boolean" ||
        (primaryOnly && (primaryPercent !== 100 || secondaryEnabled || wrqPercent !== 0))) {
        return { status: "unknown" };
    }
    if (Object.hasOwn(snapshot, "wrqPercent") || Object.hasOwn(snapshot, "weights")) {
        const values = { "47": primaryPercent, "115": secondaryPercent, "120": wrqPercent };
        const ready = weighted === true && ttl === 600 && sameWeights(snapshot.weights, values) &&
            snapshot.wrqEnabled === (wrqPercent > 0) && secondaryEnabled === (secondaryPercent > 0) &&
            primaryOnly === (primaryPercent === 100);
        return { status: ready ? (primaryOnly ? "primary" : "canary") : "changed",
            observedAt, primaryPercent, secondaryPercent, wrqPercent, weights: ready ? values : null,
            weighted: typeof weighted === "boolean" ? weighted : null,
            ttl: Number.isSafeInteger(ttl) && ttl > 0 ? ttl : null };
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
async function lastValidation(wrq = false) {
    try {
        const filename = wrq ? "wrq-validation.json" : "validation.json";
        const receipt = JSON.parse(await readFile(`/run/uptime-traffic/${filename}`, "utf8"));
        if (["restricted-https", "direct-https"].includes(receipt.scope) && receipt.result === "passed" &&
            Number.isSafeInteger(receipt.checkedAt) && receipt.checkedAt > 0 && receipt.checkedAt <= Date.now()) {
            return receipt.checkedAt;
        }
    } catch {
        // Missing on a new boot or before the first successful check.
    }
    return null;
}

module.exports = { configuration, project, lastValidation, validWeights, sameWeights, nodes };
