"use strict";

const { readFile } = require("node:fs/promises");
const { isIPv4 } = require("node:net");

// Only this projection leaves the host. The HTTP client cannot supply a
// file, socket, alias, provider identity or the list of permitted nodes.
function projectFleet(data) {
    if (typeof data?.revision !== "string" || !/^[0-9a-f]{64}$/.test(data.revision) ||
        !Array.isArray(data.nodes) || data.nodes.length < 3 || data.nodes.length > 10) return null;
    const ids = new Set(), addresses = new Set(), nodes = [];
    for (const entry of data.nodes) {
        if (!entry) return null;
        const { id, address, mode, mbps, plannedMbps, dns } = entry;
        if (typeof id !== "string" || !/^(47|115|120|e(?:0[4-9]|[1-9]\d))$/.test(id) ||
            !isIPv4(address) || ids.has(id) || addresses.has(address) || typeof dns !== "boolean" ||
            !["relay", "passthrough"].includes(mode) || (id !== "47" && mode !== "relay") ||
            !Number.isInteger(mbps) || !Number.isInteger(plannedMbps) ||
            plannedMbps < 1 || plannedMbps > mbps || mbps > 10000) return null;
        ids.add(id);
        addresses.add(address);
        nodes.push({ id, address, mode, mbps, plannedMbps, dns });
    }
    if (nodes[0].id !== "47" || nodes[0].address !== "47.110.67.161" ||
        !["47", "115", "120"].every(id => nodes.some(n => n.id === id && n.dns))) return null;
    return { revision: data.revision, nodes };
}

async function readFleet() {
    try {
        const fleet = projectFleet(JSON.parse(await readFile("/run/uptime-traffic/nodes.json", "utf8")));
        // The pinned DNS recovery record remains passthrough in the writer.
        // The installed loopback pair has its own observer and control socket.
        if (fleet) fleet.nodes[0].mode = "relay";
        return fleet;
    } catch {
        return null;
    }
}

const dnsIds = fleet => fleet.nodes.filter(n => n.dns).map(n => n.id);
const nodeRoute = /^\/traffic\/nodes\/([0-9a-f]{64})\/([a-z0-9]{2,3})\/(load\.json|incidents\.json|limit)$/;

function resources(node) {
    // Existing processes keep their identities and persistent state.
    if (node.mode === "passthrough") return { prefix: "primary", primary: true };
    if (node.id === "47") return { prefix: "p47", socket: "limit-p47", validation: "p47-validation.json" };
    if (node.id === "115") return { prefix: "secondary", socket: "limit", validation: "validation.json" };
    const prefix = node.id === "120" ? "wrq" : node.id;
    return { prefix, socket: `limit-${prefix}`, validation: `${prefix}-validation.json` };
}

module.exports = { readFleet, projectFleet, dnsIds, nodeRoute, resources };
