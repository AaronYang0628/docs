// A no-shell SSH receiver for a host where ordinary service accounts cannot
// traverse the system interpreter directories. No commands or network access.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"syscall"
	"time"
)

const (
	maxFrame   = 8192
	runtimeDir = "/run/traffic-slb"
)

var invalid = errors.New("invalid telemetry")

// Lexicographic order matches the canonical compact Python sender. A byte
// round trip rejects duplicate/unknown keys, nulls, and missing fields.
type sample struct {
	Active int   `json:"active"`
	At     int64 `json:"at"`
	Budget int   `json:"budgetKbps"`
	Limit  int   `json:"limit"`
	Tx     int   `json:"txKbps"`
	Weight int   `json:"weight"`
}

type frame struct {
	At    int64             `json:"at"`
	Fleet string            `json:"fleet"`
	Nodes map[string]sample `json:"nodes"`
}

type routes struct {
	Fleet   string   `json:"fleet"`
	Local   string   `json:"local"`
	Members []string `json:"members"`
}

func (r routes) valid() bool {
	if !regexp.MustCompile(`^[a-f0-9]{64}$`).MatchString(r.Fleet) || len(r.Members) < 2 || len(r.Members) > 10 {
		return false
	}
	id := regexp.MustCompile(`^(47|115|120|e(0[4-9]|[1-9][0-9]))$`)
	seen := make(map[string]bool)
	for _, k := range r.Members {
		if seen[k] || !id.MatchString(k) {
			return false
		}
		seen[k] = true
	}
	return seen[r.Local]
}

func (r routes) parse(b []byte) (frame, error) {
	var v frame
	if len(b) > maxFrame || json.Unmarshal(b, &v) != nil || v.Fleet != r.Fleet || len(v.Nodes) != len(r.Members) || v.At <= 0 {
		return v, invalid
	}
	canonical, err := json.Marshal(v)
	if err != nil || !bytes.Equal(append(canonical, '\n'), b) {
		return v, invalid
	}
	for _, k := range r.Members {
		n, ok := v.Nodes[k]
		if !ok || n.Weight < 0 || n.Weight > 100 || n.At < 0 || n.Active < 0 || n.Active > 24 ||
			n.Budget < 1 || n.Budget > 10000000 || n.Tx < 0 || n.Tx > 1000000000 {
			return v, invalid
		}
		if n.At == 0 {
			if n.Active != 0 || n.Limit != 0 || n.Tx != 0 {
				return v, invalid
			}
		} else if n.At > v.At || v.At-n.At > 35000 || n.Limit < 8 || n.Limit > 24 {
			return v, invalid
		}
	}
	return v, nil
}

func publish(dir string, b []byte) error {
	tmp, err := os.CreateTemp(dir, ".feed-")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if _, err = tmp.Write(b); err != nil {
		return err
	}
	if err = tmp.Chmod(0640); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), filepath.Join(dir, "state.json"))
}

func receive(in io.Reader, dir string, r routes, now func() int64) error {
	return receiveWithTimeout(in, dir, r, now, 20*time.Second)
}

func receiveWithTimeout(in io.Reader, dir string, r routes, now func() int64, timeout time.Duration) error {
	if !r.valid() {
		return invalid
	}
	lock, err := os.OpenFile(filepath.Join(dir, "receiver.lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err = syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return err
	}
	var last int64
	old, err := os.ReadFile(filepath.Join(dir, "state.json"))
	if err == nil {
		v, e := r.parse(old)
		if e != nil {
			return e
		}
		last = v.At
	} else if !os.IsNotExist(err) {
		return err
	}
	reader := bufio.NewReaderSize(in, maxFrame)
	// SSH stdin may not support SetReadDeadline. One reader owns the buffer;
	// timeout returns to main, releasing the lock and exiting this SSH session.
	type line struct {
		b   []byte
		err error
	}
	lines := make(chan line)
	done := make(chan struct{})
	defer close(done)
	go func() {
		for {
			b, err := reader.ReadSlice('\n')
			select {
			case lines <- line{bytes.Clone(b), err}:
			case <-done:
				return
			}
			if err != nil {
				return
			}
		}
	}()
	for {
		var l line
		select {
		case l = <-lines:
		case <-time.After(timeout):
			return os.ErrDeadlineExceeded
		}
		if l.err == io.EOF && len(l.b) == 0 {
			return nil
		}
		if l.err != nil {
			return invalid
		}
		b := l.b
		v, e := r.parse(b)
		t := now()
		if e != nil || v.At <= last || v.At < t-35000 || v.At > t+2000 {
			return invalid
		}
		if err = publish(dir, b); err != nil {
			return err
		}
		last = v.At
	}
}

func main() {
	if os.Getuid() == 0 || len(os.Args) != 3 || os.Args[1] != "-c" || os.Args[2] != "traffic-feed-v1" ||
		os.Getenv("SSH_ORIGINAL_COMMAND") != "" || os.Getenv("SSH_CONNECTION") == "" {
		os.Exit(2)
	}
	var r routes
	b, err := os.ReadFile("/etc/traffic-slb/routes.json")
	if err != nil || len(b) > maxFrame || json.Unmarshal(b, &r) != nil || r.Local != "47" ||
		receive(os.Stdin, runtimeDir, r, func() int64 { return time.Now().UnixMilli() }) != nil {
		os.Exit(1)
	}
}
