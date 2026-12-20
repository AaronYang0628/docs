"use strict";

const { readFile } = require("node:fs/promises");
const { dnsIds } = require("./fleet.cjs");
const primary = "47.110.67.161";
const maxAge = 360_000;
const legacy = ["47", "115", "120"];

function validWeights(value, nodes) {
    return !!value && typeof value === "object" && !Array.isArray(value) &&
        Object.keys(value).length === nodes.length &&
        nodes.every(k => Object.hasOwn(value, k) && Number.isInteger(value[k]) && value[k] >= 0) &&
        value["47"] > 0 && nodes.reduce((sum, k) => sum + value[k], 0) === 100;
}

function sameWeights(a, b, nodes) {
    return validWeights(a, nodes) && validWeights(b, nodes) && nodes.every(k => a[k] === b[k]);
}

// This is a one-way projection, never a source of instructions to the host.
// Do not pass through provider responses, record IDs, or error details.
function project(snapshot, now = Date.now(), fleet = null) {
    if (!snapshot || snapshot.error || snapshot.primary !== primary ||
        !Number.isSafeInteger(snapshot.observedAt) || snapshot.observedAt > now + 5000) {
        return { status: "unknown" };
    }
    if (now - snapshot.observedAt > maxAge) return { status: "stale" };
    const { observedAt, primaryOnly, primaryPercent, secondaryPercent, secondaryEnabled, weighted, ttl } = snapshot;
    if (fleet || Object.hasOwn(snapshot, "fleet")) {
        if (!fleet || snapshot.fleet !== fleet.revision) return { status: "unknown" };
        const nodes = dnsIds(fleet);
        const { weights, shares, enabled } = snapshot;
        const complete = value => value && typeof value === "object" && !Array.isArray(value) &&
            Object.keys(value).length === nodes.length && nodes.every(k => Object.hasOwn(value, k));
        if (weighted !== true || ttl !== 600 || !complete(shares) || !complete(enabled) ||
            nodes.some(k => !Number.isFinite(shares[k]) || shares[k] < 0 || shares[k] > 100 ||
                enabled[k] !== (shares[k] > 0)) || !enabled["47"] || primaryOnly !== (shares["47"] === 100) ||
            Math.abs(nodes.reduce((s, k) => s + shares[k], 0) - 100) > 0.001) return { status: "unknown" };
        const ready = sameWeights(weights, shares, nodes);
        return { status: ready ? primaryOnly ? "primary" : "canary" : "changed",
            fleet: fleet.revision, observedAt, weighted, ttl, shares, weights: ready ? weights : null };
    }
    const wrqPercent = Object.hasOwn(snapshot, "wrqPercent") ? snapshot.wrqPercent : 0;
    if (![primaryPercent, secondaryPercent, wrqPercent].every(n => typeof n === "number" && n >= 0 && n <= 100) ||
        Math.abs(primaryPercent + secondaryPercent + wrqPercent - 100) > 0.001 ||
        typeof primaryOnly !== "boolean" || typeof secondaryEnabled !== "boolean" ||
        (primaryOnly && (primaryPercent !== 100 || secondaryEnabled || wrqPercent !== 0))) {
        return { status: "unknown" };
    }
    if (Object.hasOwn(snapshot, "wrqPercent") || Object.hasOwn(snapshot, "weights")) {
        const values = { "47": primaryPercent, "115": secondaryPercent, "120": wrqPercent };
        const ready = weighted === true && ttl === 600 && sameWeights(snapshot.weights, values, legacy) &&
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

async function configuration(fleet) {
    try {
        if (!fleet) return { status: "unknown" };
        return project(JSON.parse(await readFile("/run/uptime-traffic/status.json", "utf8")), Date.now(), fleet);
    } catch {
        return { status: "unknown" };
    }
}

// A dated, directed probe result is not a live health signal and
// can never be used to release the acceptance lock.
async function lastValidation(filename) {
    try {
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

module.exports = { configuration, project, lastValidation, validWeights, sameWeights };
