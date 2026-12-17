// SPDX-License-Identifier: MIT
package speed

import (
	"os"
	"sync"
	"time"
)

// accountingMemo keeps the last accounting ledger this process decoded or wrote, keyed by the
// file's identity (inode, size and modification time). The ledger is replaced only by rename
// (write), so an unchanged identity means unchanged content, and a load can skip the gunzip and
// JSON decode. Every observed session log loads the ledger on its own (one consent fence each),
// so after a history import (thousands of imported responses) an observation pass decoded the
// same file once per active log: the first-run profile's largest cost (first-run-cpu-throttle).
//
// It holds counts and hashed keys only, as the file does, in this process's memory. Callers get a
// deep copy (they filter record slices in place) and the memo is dropped after accountingMemoKeep
// without use, so an idle engine does not keep the ledger resident.
var accountingMemo = &accountingCache{}

const accountingMemoKeep = 2 * time.Minute

type accountingCache struct {
	mu    sync.Mutex
	path  string
	info  os.FileInfo
	l     accountingLedger
	timer *time.Timer
}

// get returns a copy of the memo when info is the file it was taken from.
func (c *accountingCache) get(path string, info os.FileInfo) (accountingLedger, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.info == nil || c.path != path || !os.SameFile(c.info, info) || c.info.Size() != info.Size() || !c.info.ModTime().Equal(info.ModTime()) {
		return accountingLedger{}, false
	}
	c.touch()
	return c.l.clone(), true
}

// put remembers l (owned by the caller: a copy is kept) as the content of the file described by info.
func (c *accountingCache) put(path string, info os.FileInfo, l accountingLedger) {
	if info == nil {
		return
	}
	kept := l.clone()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.path, c.info, c.l = path, info, kept
	c.touch()
}

func (c *accountingCache) forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.drop()
}

// touch (re)arms the expiry. Caller holds mu.
func (c *accountingCache) touch() {
	if c.timer != nil {
		c.timer.Stop()
	}
	c.timer = time.AfterFunc(accountingMemoKeep, c.forget)
}

func (c *accountingCache) drop() {
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	c.path, c.info, c.l = "", nil, accountingLedger{}
}

// clone copies everything a caller may change: the file map, each record slice (filtered in
// place by the retention passes) and the epoch pointers. A nil slice stays nil and an empty one
// empty, as the JSON form tells them apart.
func (l accountingLedger) clone() accountingLedger {
	out := accountingLedger{Version: l.Version}
	if l.Files != nil {
		out.Files = make(map[string]usageFile, len(l.Files))
	}
	for key, f := range l.Files {
		if f.Records != nil {
			f.Records = append(make([]usageRecord, 0, len(f.Records)), f.Records...)
		}
		if f.Epoch != nil {
			e := *f.Epoch
			f.Epoch = &e
		}
		out.Files[key] = f
	}
	if l.LiveFrom != nil {
		out.LiveFrom = make(map[string]liveCoverage, len(l.LiveFrom))
		for source, c := range l.LiveFrom {
			if c.Epoch != nil {
				e := *c.Epoch
				c.Epoch = &e
			}
			out.LiveFrom[source] = c
		}
	}
	return out
}

// canonicalAccounting gives the times of a ledger about to be written the form decoding the file
// gives them (no monotonic reading; the location JSON restores), so a memo of a written ledger
// is indistinguishable from reading the file back. Hashes over fmt.Sprint of a time (the
// accounting row identities) depend on that form.
func canonicalAccounting(l accountingLedger) accountingLedger {
	out := l.clone()
	for key, f := range out.Files {
		f.Started = decodedTime(f.Started)
		for i := range f.Records {
			f.Records[i].At = decodedTime(f.Records[i].At)
		}
		out.Files[key] = f
	}
	return out
}

// decodedTime is t after a JSON round trip. A UTC time only loses its monotonic reading; any
// other location is round-tripped, since decoding picks Local or a fixed zone by offset.
func decodedTime(t time.Time) time.Time {
	t = t.Round(0)
	if t.Location() == time.UTC {
		return t
	}
	b, err := t.MarshalJSON()
	if err != nil {
		return t
	}
	var out time.Time
	if out.UnmarshalJSON(b) != nil {
		return t
	}
	return out
}
