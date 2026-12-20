package main

import (
	"encoding/json"
	"io"
	"strings"
	"time"
)

// Synthetic new requests land on the same public address. Each burst holds
// every admitted slot past the queue deadline. No requests or probes are sent.
func simulate(out io.Writer) {
	type result struct {
		Name        string `json:"name"`
		Incoming    int    `json:"incoming"`
		DirectBusy  int    `json:"directBusy"`
		Assigned115 int    `json:"assigned115"`
		Assigned120 int    `json:"assigned120"`
		PoolBusy    int    `json:"poolBusy"`
	}
	var results []result
	for _, tc := range []struct {
		name                      string
		count, active, tx, weight int
		serial                    bool
	}{
		{"serial", 90, 0, 0, 5, true},
		{"burst", 36, 0, 0, 5, false},
		{"skew", 16, 18, 0, 5, false},
		{"full", 12, 24, 0, 5, false},
		{"hot", 12, 0, 2850, 5, false},
		{"drain", 36, 0, 0, 0, false},
		{"overload", 60, 0, 0, 5, false},
	} {
		c := config{Fleet: strings.Repeat("a", 64), Members: []string{"115", "120"}}
		p, _, err := configure(c)
		if err != nil {
			panic(err)
		}
		now := time.Now()
		at := now.UnixMilli()
		err = p.update(snapshot{Fleet: c.Fleet, At: at, Nodes: map[string]sample{
			"115": {At: at, Weight: 4, Limit: 24, Active: tc.active, TxKbps: tc.tx, BudgetKbps: 3000},
			"120": {At: at, Weight: tc.weight, Limit: 24, BudgetKbps: 3000},
		}}, now)
		if err != nil {
			panic(err)
		}
		for _, n := range p.nodes {
			p.health(n, true, now)
		}
		r := result{Name: tc.name, Incoming: tc.count}
		if !tc.serial {
			r.DirectBusy = max(0, tc.count+tc.active-24)
		}
		for range tc.count {
			n := p.pick(now)
			if n == nil {
				r.PoolBusy++
				continue
			}
			if n.id == "115" {
				r.Assigned115++
			} else {
				r.Assigned120++
			}
			if tc.serial {
				p.release(n)
			}
		}
		results = append(results, r)
	}
	_ = json.NewEncoder(out).Encode(results)
}
