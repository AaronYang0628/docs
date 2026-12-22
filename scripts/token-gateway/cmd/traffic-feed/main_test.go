package main

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestPartialFrameReleasesWriter(t *testing.T) {
	dir := t.TempDir()
	r := routes{strings.Repeat("a", 64), "47", []string{"47", "115"}}
	in, out := io.Pipe()
	defer in.Close()
	defer out.Close()
	go out.Write([]byte("{"))
	now := func() int64 { return 1800000000000 }
	if err := receiveWithTimeout(in, dir, r, now, 100*time.Millisecond); !errors.Is(err, os.ErrDeadlineExceeded) {
		t.Fatal(err)
	}
	if err := receive(strings.NewReader(""), dir, r, now); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "state.json")); !os.IsNotExist(err) {
		t.Fatal("partial state published")
	}
}

func TestCanonicalFeedAndReconnect(t *testing.T) {
	dir := t.TempDir()
	hash := strings.Repeat("a", 64)
	r := routes{hash, "47", []string{"47", "115"}}
	put := func(b string) error {
		return receive(strings.NewReader(b), dir, r, func() int64 { return 1800000000000 })
	}
	raw := `{"at":1800000000000,"fleet":"` + hash + `","nodes":{"115":{"active":2,"at":1799999999000,"budgetKbps":3000,"limit":24,"txKbps":37,"weight":1},"47":{"active":0,"at":0,"budgetKbps":3000,"limit":0,"txKbps":0,"weight":1}}}` + "\n"
	if err := put(raw); err != nil {
		t.Fatal(err)
	}
	next := strings.Replace(raw, "1800000000000", "1800000001000", 1)
	for _, b := range []string{raw, strings.TrimSpace(next), strings.Repeat("x", 8193) + "\n",
		strings.Replace(next, `"limit":24`, `"limit":25`, 1),
		strings.Replace(next, `"active":2`, `"active":null`, 1),
		strings.Replace(next, `"weight":1`, `"weight":2,"weight":1`, 1),
		strings.Replace(next, `"115":`, `"120":`, 1),
		strings.Replace(next, "1800000001000", "1800000010000", 1),
		strings.Replace(next, "1799999999000", "1799999900000", 1)} {
		if put(b) == nil {
			t.Fatal("accepted invalid frame")
		}
		data, err := os.ReadFile(filepath.Join(dir, "state.json"))
		if err != nil || string(data) != raw {
			t.Fatal("last good snapshot lost")
		}
	}
	if err := put(next); err != nil {
		t.Fatal(err)
	}
}
