//go:build darwin || linux

package owndevices

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestTwoComputers(t *testing.T) {
	left, right := t.TempDir(), t.TempDir()
	a, err := Start(left)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = Join(right, a.Invitation()+"!"); err == nil {
		t.Fatal("bad invitation accepted")
	}
	b, err := Join(right, a.Invitation())
	if err != nil {
		t.Fatal(err)
	}
	if err = a.Trust(b.Alias()); err != nil {
		t.Fatal(err)
	}
	syncFile := func(from, to, id string) {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(from, filename(id)))
		if err != nil {
			t.Fatal(err)
		}
		put(t, filepath.Join(to, filename(id)), data)
	}
	sub, next := NewAlias(), NewAlias()
	view, admission := localView(t)
	reset := view.Now.Add(time.Hour)
	bind := func(_ string, r speed.SessionResponse) string {
		if r.At.After(reset) {
			return next
		}
		return sub
	}
	publish := func(d *Device, rev uint64, at int64) {
		t.Helper()
		s, err := Export(d.Alias(), rev, at, view, admission, bind)
		if err != nil {
			t.Fatal(err)
		}
		if wrote, err := d.Publish(s); !wrote || err != nil {
			t.Fatal("publish", err)
		}
	}
	now := view.Now.Unix()
	publish(a, 1, now)
	publish(b, 1, now-300)
	syncFile(left, right, a.Alias())
	syncFile(right, left, b.Alias())
	for _, d := range []*Device{a, b} {
		got, stale, err := d.Read()
		if err != nil || len(stale) != 0 || got.Shared.Identified != 3090 || got.Total.Identified != 3090 || got.Seen[b.Alias()] != now-300 {
			t.Fatal(got, stale, err)
		}
	}

	// B goes offline. A changes accounts across a reset. Reusing a
	// request key under a different subscription must not erase new use.
	for session, rows := range view.Ledger.UsageSessions {
		extra := rows[0]
		if rows[1].At.Before(extra.At) {
			extra = rows[1]
		}
		extra.At = reset.Add(time.Minute)
		view.Ledger.UsageSessions[session] = append(rows, extra)
	}
	publish(a, 2, reset.Unix()+120)
	old, _, err := b.Read()
	if err != nil || old.Total.Identified != 3090 {
		t.Fatal("offline state changed")
	}
	syncFile(left, right, a.Alias())
	current, stale, err := b.Read()
	if err != nil || len(stale) != 0 || current.Total.Identified != 4120 || current.Exclusive[a.Alias()].Identified != 1030 {
		t.Fatal(current, err)
	}
	if err = os.Remove(filepath.Join(right, filename(a.Alias()))); err != nil {
		t.Fatal(err)
	}
	kept, stale, err := b.Read()
	if err != nil || !slices.Equal(stale, []string{a.Alias()}) || kept.Total != current.Total {
		t.Fatal("lost offline peer")
	}

	oldID := a.Alias()
	if err = a.Remove(b.Alias()); err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(filepath.Join(left, filename(oldID))); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("old snapshot remains")
	}
	publish(a, 1, reset.Unix()+180)
	syncFile(left, right, a.Alias())
	if _, err = b.folder.Refresh(a.Alias(), Snapshot{}); err == nil {
		t.Fatal("revoked key worked")
	}
	alone, _, err := a.Read()
	if err != nil || len(alone.Seen) != 1 || alone.Shared != (Counts{}) {
		t.Fatal("peer retained")
	}
	for d, dir := range map[*Device]string{a: left, b: right} {
		path := filepath.Join(dir, filename(d.Alias()))
		if err = d.Forget(); err != nil {
			t.Fatal(err)
		}
		if _, err = os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("own file retained")
		}
		if _, _, err = d.Read(); err == nil || d.Invitation() != "" || len(d.last) != 0 || d.key != [32]byte{} {
			t.Fatal("state retained")
		}
	}
}
