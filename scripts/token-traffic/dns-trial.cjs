"use strict";

// One observation per authority sample, independent of open browsers. No
// credentials, control sockets or writes. Never feed a simulation back as
// the next real allocation.
const { capacityPlan } = require("./capacity.js");
const { sameWeights } = require("./configuration.cjs");
const { dnsIds } = require("./fleet.cjs");

function agrees(fleet, config, results, now) {
    if (!fleet || !config?.weights || config.fleet !== fleet.revision || config.ttl !== 600 ||
        !config.weighted || !Number.isSafeInteger(config.observedAt) ||
        config.observedAt > now + 5000 || now - config.observedAt > 360000 ||
        !sameWeights(config.weights, config.shares, dnsIds(fleet))) return false;
    const active = fleet.nodes.filter(n => n.dns && config.weights[n.id] > 0);
    return results.length === 2 && results.every(r => r.answers.length === 1 &&
        r.answers[0].ttl === config.ttl && active.some(n => n.address === r.answers[0].address));
}

function sustained(host, budget) {
    // One busy minute should not trigger a change for the entire next TTL.
    for (let minute = 0; minute < 3; minute++) {
        const end = host.at - minute * 60000;
        const samples = host.history.filter(r => r[0] <= end && r[0] > end - 60000);
        if (samples.length < 5 || samples.some(r => !Number.isFinite(r[8])) ||
            samples.reduce((sum, r) => sum + r[8], 0) / samples.length < 0.85 * budget) return false;
    }
    return true;
}

class DnsTrial {
    reset() {
        this.last = this.since = this.proposal = null;
    }

    observe(fleet, config, results, hosts, now = Date.now()) {
        if (!agrees(fleet, config, results, now)) {
            this.reset();
            return;
        }
        const { weights } = config;
        if (!this.last || this.last.fleet !== fleet.revision || now <= this.last.at || now - this.last.at > 90000 ||
            !sameWeights(this.last.weights, weights, dnsIds(fleet))) {
            this.reset();
            this.since = now;
        }
        const active = fleet.nodes.filter(n => weights[n.id] > 0);
        const { stats, target } = capacityPlan(fleet, weights, hosts, now);
        let state = "hold";
        if (active.some(n => !stats[n.id]?.healthy)) state = "insufficient";
        else if (now - this.since < 1200000) state = "observing";
        else if (this.proposal && now - this.proposal.at < 1200000) state = "cooldown";
        else if (target) {
            const from = active.find(n => target[n.id] < weights[n.id]);
            if (from && sustained(hosts[from.id], from.plannedMbps)) {
                state = "suggest";
                this.proposal = { at: now, target };
            }
        }
        this.last = { at: now, fleet: fleet.revision, weights, state, since: this.since, proposal: this.proposal };
    }

    read(fleet, config, now = Date.now()) {
        const entry = this.last;
        return entry && fleet && config?.fleet === fleet.revision && entry.fleet === fleet.revision &&
            sameWeights(entry.weights, config.weights, dnsIds(fleet)) &&
            now >= entry.at && now - entry.at <= 90000 ? entry : null;
    }
}

module.exports = { DnsTrial };
