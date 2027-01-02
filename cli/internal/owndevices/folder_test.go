//go:build darwin || linux

package owndevices

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/unix"
)

func folder(t *testing.T, path string, key [32]byte) *Folder {
	t.Helper()
	f, err := OpenFolder(path, key)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { f.Close() })
	return f
}

func put(t *testing.T, path string, b []byte) {
	t.Helper()
	if err := os.WriteFile(path, b, 0600); err != nil {
		t.Fatal(err)
	}
}

func TestPublish(t *testing.T) {
	dir := t.TempDir()
	f := folder(t, dir, [32]byte{1})
	s := sample(t)
	if wrote, err := f.Publish(s); !wrote || err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, filename(s.Device))
	data, err := os.ReadFile(path)
	if err != nil || bytes.Contains(data, []byte("codex")) {
		t.Fatal("plaintext or missing")
	}
	if _, err := folder(t, dir, [32]byte{2}).Refresh(s.Device, Snapshot{}); err == nil {
		t.Fatal("wrong key")
	}
	s.Revision++
	s.Seen--
	if wrote, err := f.Publish(s); wrote || err != nil {
		t.Fatal("unchanged rewrite", err)
	}
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	s.Records[0].Tokens++
	if wrote, err := f.Publish(s); !wrote || err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(path)
	if err != nil || os.SameFile(before, after) || after.Mode().Perm() != 0600 {
		t.Fatal("not a private replacement")
	}
	got, err := f.Refresh(s.Device, Snapshot{})
	if err != nil || got.Revision != 2 || got.Records[0].Tokens != 43 {
		t.Fatal(got, err)
	}
	if _, err = f.Publish(sample(t)); err != ErrRevision {
		t.Fatal("rollback")
	}
	put(t, path+" (conflict)", data)
	for _, b := range [][]byte{data, data[:5], append(data, 0), make([]byte, MaxBytes+50)} {
		put(t, path, b)
		if kept, err := f.Refresh(s.Device, got); err == nil || kept.Revision != 2 {
			t.Fatal("lost current revision")
		}
	}
}

func TestHostileEntries(t *testing.T) {
	dir := t.TempDir()
	f := folder(t, dir, [32]byte{1})
	s := sample(t)
	outside := t.TempDir()
	if _, err := folder(t, outside, [32]byte{1}).Publish(s); err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(outside, filename(s.Device))
	path := filepath.Join(dir, filename(s.Device))
	for _, link := range []func(string, string) error{os.Symlink, os.Link, func(_, p string) error { return unix.Mkfifo(p, 0600) }} {
		if err := link(target, path); err != nil {
			t.Fatal(err)
		}
		if _, err := f.Refresh(s.Device, Snapshot{}); err == nil {
			t.Fatal("unsafe read")
		}
		if _, err := f.Publish(s); err == nil {
			t.Fatal("unsafe write")
		}
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := f.Refresh("../escape", Snapshot{}); err == nil {
		t.Fatal("unsafe name")
	}
}
