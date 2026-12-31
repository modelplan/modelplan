// SPDX-License-Identifier: MIT
package localusage

// Antigravity's conversation databases (SQLite, protobuf blobs) read as local usage.
// The decoding and de-duplication method is a port of ccusage's Antigravity adapter
// (rust/adapters/antigravity: loader.rs, parser.rs, parser/proto.rs, parser/model.rs),
// including the step-index de-duplication of unkeyed mirror usage (ccusage 00fead09) and
// real model names (ccusage 5e5c475c). Implementation is original Go; no source, database
// or captured conversation is vendored. Like OpenCode V2 it is a default-off seam: the
// antigravity.local_history scope has no default grant and no production wiring here.

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

const antigravityTool = "antigravity"

const (
	agMaxDatabases = 64
	agMaxDBBytes   = 256 << 20
	agMaxRows      = 50000
	agMaxBlob      = 4 << 20
	agMaxEvents    = 200000
	agMaxSessions  = 20000
	agDeadline     = 10 * time.Second
	agDefaultModel = "Antigravity"
)

// agProfiles names the folders among the first agMaxScan entries of parent. A missing,
// unreadable or symlinked parent has none, and a symlinked or hidden entry is not a profile.
func agProfiles(parent string) []string {
	if safePath(parent, true) != nil {
		return nil
	}
	f, err := os.Open(parent)
	if err != nil {
		return nil
	}
	defer f.Close()
	entries, _ := f.ReadDir(agMaxScan) // entries read before an error still count
	var out []string
	for _, e := range entries {
		if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
			out = append(out, e.Name())
		}
	}
	return out
}

// agListHook observes every enumeration of an Antigravity conversation store; tests use it to
// prove nothing is listed before consent. It is nil in production.
var agListHook func(home string)

const agMaxScan = 20000

// AntigravityDatabases resolves candidate conversation databases below home, newest first by
// modification time, never following a symlink and opening none. It returns at most
// agMaxDatabases+1 paths: one more than the read budget tells ReadAntigravityUsage that
// databases were left out. It lists the store, so call it only after the
// antigravity.local_history scope is granted.
func AntigravityDatabases(home string) []string {
	return antigravityDatabases(home, nil)
}

func antigravityDatabases(home string, stillValid func() bool) []string {
	if !historyDiscoveryAllowed(stillValid) {
		return nil
	}
	if agListHook != nil {
		agListHook(home)
	}
	type candidate struct {
		path string
		mod  time.Time
	}
	var found []candidate
	// Each root has its own scan budget, so a crowded one never hides the others.
	walk := func(dir string, scanned *int) (revoked bool) {
		if safePath(dir, true) != nil {
			return false
		}
		walkErr := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if !historyDiscoveryAllowed(stillValid) {
				return errHistoryDiscoveryRevoked
			}
			if err != nil || *scanned >= agMaxScan {
				return filepath.SkipDir
			}
			*scanned++
			if d.Type()&os.ModeSymlink != 0 {
				if d.IsDir() {
					return filepath.SkipDir
				}
				return nil
			}
			if d.Type().IsRegular() && filepath.Ext(p) == ".db" {
				if info, err := d.Info(); err == nil {
					found = append(found, candidate{p, info.ModTime()})
				}
			}
			return nil
		})
		return errors.Is(walkErr, errHistoryDiscoveryRevoked)
	}
	for _, root := range detect.AntigravityRoots {
		scanned := 0
		if !historyDiscoveryAllowed(stillValid) || walk(filepath.Join(home, filepath.FromSlash(root), "conversations"), &scanned) {
			return nil
		}
	}
	for _, r := range detect.AntigravityProfileRoots {
		if !historyDiscoveryAllowed(stillValid) {
			return nil
		}
		parent := filepath.Join(home, filepath.FromSlash(r.Parent))
		scanned := 0
		for _, profile := range agProfiles(parent) {
			if !historyDiscoveryAllowed(stillValid) || walk(filepath.Join(parent, profile, filepath.FromSlash(r.Below)), &scanned) {
				return nil
			}
		}
	}
	sort.Slice(found, func(i, j int) bool {
		if !found[i].mod.Equal(found[j].mod) {
			return found[i].mod.After(found[j].mod)
		}
		return found[i].path < found[j].path
	})
	if len(found) > agMaxDatabases+1 {
		found = found[:agMaxDatabases+1]
	}
	out := make([]string, len(found))
	for i, c := range found {
		out[i] = c.path
	}
	return out
}

// AntigravitySession is aggregate use of one conversation: a keyed reference, never the
// conversation file name.
type AntigravitySession struct {
	SessionRef string    `json:"sessionRef"`
	Model      string    `json:"model"`
	FirstAt    time.Time `json:"firstAt"`
	ObservedAt time.Time `json:"observedAt"`
	HistoryCounts
}

type AntigravityResult struct {
	localRows []HistoryRow
	HistoryResult
	Reason       string               `json:"reason,omitempty"`
	Sessions     []AntigravitySession `json:"sessions"`
	FilesRead    int                  `json:"filesRead"`
	FilesSkipped int                  `json:"filesSkipped"`
}

// ---- protobuf ----

type agField struct {
	num  uint32
	kind byte // 0 varint, 2 bytes, 1 fixed64, 5 fixed32
	v    uint64
	b    []byte
}

var errAgProto = errors.New("parse_error")

func agVarint(b []byte) (uint64, []byte, error) {
	var v uint64
	for i := 0; i < 10; i++ {
		if i >= len(b) {
			return 0, nil, errAgProto
		}
		c := b[i]
		payload := uint64(c & 0x7f)
		if i == 9 && payload > 1 {
			return 0, nil, errAgProto
		}
		v |= payload << (7 * uint(i))
		if c&0x80 == 0 {
			return v, b[i+1:], nil
		}
	}
	return 0, nil, errAgProto
}

func agDecode(b []byte) ([]agField, error) {
	var out []agField
	for len(b) > 0 {
		tag, rest, err := agVarint(b)
		if err != nil {
			return nil, err
		}
		b = rest
		num := tag >> 3
		if num == 0 || num > 1<<31 {
			return nil, errAgProto
		}
		f := agField{num: uint32(num), kind: byte(tag & 7)}
		switch f.kind {
		case 0:
			if f.v, b, err = agVarint(b); err != nil {
				return nil, err
			}
		case 1:
			if len(b) < 8 {
				return nil, errAgProto
			}
			b = b[8:]
		case 2:
			n, rest, err := agVarint(b)
			if err != nil || n > uint64(len(rest)) {
				return nil, errAgProto
			}
			f.b, b = rest[:n], rest[n:]
		case 5:
			if len(b) < 4 {
				return nil, errAgProto
			}
			b = b[4:]
		default:
			return nil, errAgProto
		}
		out = append(out, f)
	}
	return out, nil
}

func agLastVarint(fs []agField, n uint32) uint64 {
	for i := len(fs) - 1; i >= 0; i-- {
		if fs[i].num == n && fs[i].kind == 0 {
			return fs[i].v
		}
	}
	return 0
}

// agFirstBytes follows ccusage field_bytes: the first length-delimited occurrence.
func agFirstBytes(fs []agField, n uint32) ([]byte, bool) {
	for _, f := range fs {
		if f.num == n && f.kind == 2 {
			return f.b, true
		}
	}
	return nil, false
}

func agAllBytes(fs []agField, n uint32) [][]byte {
	var out [][]byte
	for _, f := range fs {
		if f.num == n && f.kind == 2 {
			out = append(out, f.b)
		}
	}
	return out
}

func agText(fs []agField, n uint32) string {
	for i := len(fs) - 1; i >= 0; i-- {
		if fs[i].num == n && fs[i].kind == 2 {
			if !utf8.Valid(fs[i].b) || strings.TrimSpace(string(fs[i].b)) == "" {
				return ""
			}
			return string(fs[i].b)
		}
	}
	return ""
}

// ---- decoded records ----

type agUsage struct {
	modelID                                            uint64
	input, totalOut, cacheCreate, cacheRead, reasoning uint64
	visibleOut                                         uint64
	messageID, responseID, providerMessageID           string
}

func (u agUsage) tokenBearing() bool {
	return u.input > 0 || u.totalOut > 0 || u.cacheCreate > 0 || u.cacheRead > 0 || u.reasoning > 0 || u.visibleOut > 0
}

func (u agUsage) sameCounts(o agUsage) bool {
	return u.modelID == o.modelID && u.input == o.input && u.totalOut == o.totalOut && u.cacheCreate == o.cacheCreate &&
		u.cacheRead == o.cacheRead && u.reasoning == o.reasoning && u.visibleOut == o.visibleOut
}

func (u agUsage) identityKeys() []string {
	var out []string
	if u.responseID != "" {
		out = append(out, "response:"+u.responseID)
	}
	if u.providerMessageID != "" {
		out = append(out, "provider:"+u.providerMessageID)
	}
	if u.messageID != "" {
		out = append(out, "message:"+u.messageID)
	}
	return out
}

func (u agUsage) isMirrorOf(primary agUsage) bool {
	if !u.sameCounts(primary) {
		return false
	}
	have := map[string]bool{}
	for _, k := range primary.identityKeys() {
		have[k] = true
	}
	for _, k := range u.identityKeys() {
		if !have[k] {
			return false
		}
	}
	return true
}

func (u agUsage) preferredMessageID() (string, uint8) {
	switch {
	case u.responseID != "":
		return u.responseID, 3
	case u.providerMessageID != "":
		return u.providerMessageID, 2
	}
	return u.messageID, 1
}

type agGeneration struct {
	model   string
	modelID uint64
	usage   *agUsage
	retries []agUsage
	ts      int64
	stepIdx []int64
	counted string // the model its row is counted under
}

type agStep struct {
	model   string
	modelID uint64
	usage   *agUsage
	retries []agUsage
	ts      int64
}

// answered reports whether a generation carries its own token-bearing usage.
func (g *agGeneration) answered() bool { return g.usage != nil && g.usage.tokenBearing() }

// agAttempts lists the token-bearing usage of one record: the primary, then the retries.
func agAttempts(primary *agUsage, retries []agUsage) []agUsage {
	var out []agUsage
	if primary != nil && primary.tokenBearing() {
		out = append(out, *primary)
	}
	for _, r := range retries {
		if r.tokenBearing() {
			out = append(out, r)
		}
	}
	return out
}

func (u agUsage) sharesIdentity(o agUsage) bool {
	ids := o.identityKeys()
	return slices.ContainsFunc(u.identityKeys(), func(k string) bool { return slices.Contains(ids, k) })
}

type agAttempt struct {
	u     agUsage
	model string // the match key's model: empty where models are not compared
	used  bool
}

// agRecorded holds the attempts that the generations of one step count, to match the step's
// copies one to one.
type agRecorded []agAttempt

// reserve keeps an attempt matched by identity from also covering another by its counters.
func (r agRecorded) reserve(u agUsage) {
	for i := range r {
		if r[i].u.sharesIdentity(u) {
			r[i].used = true
		}
	}
}

// take matches by counters, and by model when every attempt with these counters has one. At least
// one side has no identity: two different IDs are two calls.
func (r agRecorded) take(u agUsage, model string) bool {
	byModel := model != "" && !slices.ContainsFunc(r, func(a agAttempt) bool {
		return a.model == "" && a.u.counters() == u.counters()
	})
	for _, unkeyed := range []bool{true, false} {
		if !unkeyed && len(u.identityKeys()) > 0 {
			break
		}
		for i := range r {
			if byModel && r[i].model != model {
				continue
			}
			if !r[i].used && (len(r[i].u.identityKeys()) == 0) == unkeyed && r[i].u.counters() == u.counters() {
				r[i].used = true
				return true
			}
		}
	}
	return false
}

// An unlinked mirror may carry an enum on only one side, so the counters leave the model out.
func (u agUsage) counters() agUsage {
	return agUsage{
		input: u.input, totalOut: u.totalOut, cacheCreate: u.cacheCreate,
		cacheRead: u.cacheRead, reasoning: u.reasoning, visibleOut: u.visibleOut,
	}
}

// agMirrorKey groups unlinked attempts by time and counters. model is set only when every attempt
// of the group has a known one.
type agMirrorKey struct {
	ts     int64
	counts agUsage
	model  string
}

// agKnownModel is the model reporting gives an attempt by its own enum or its row's name. It is
// empty when neither names a reviewed model: a borrowed name or a placeholder proves no difference.
func agKnownModel(u agUsage, row string, rowID uint64, labels map[string]string) string {
	model, _ := agEventModel(u, agContext{labels: labels, model: row, modelID: rowID})
	if agResolution(model) != 2 {
		return ""
	}
	return model
}

// attemptModel is the known model of one of the generation's attempts.
func (g *agGeneration) attemptModel(u agUsage, labels map[string]string) string {
	return agKnownModel(u, g.rowModel(labels), g.modelID, labels)
}

// rowModel is the generation's own name, else the one its answer's enum gives.
func (g *agGeneration) rowModel(labels map[string]string) string {
	model := agRowModel(g.model, g.modelID, labels)
	if model == "" && g.usage != nil {
		model = agModelFromID(g.usage.modelID, labels)
	}
	return model
}

func (s agStep) attemptModel(u agUsage, labels map[string]string) string {
	return agKnownModel(u, agRowModel(s.model, s.modelID, labels), s.modelID, labels)
}

type agMirror struct {
	gen  *agGeneration
	used bool
}

type agMirrors struct {
	byID           map[string]*agMirror
	keyed, unkeyed map[agMirrorKey][]*agMirror
	listed         map[agMirrorKey][]*agMirror
	counts         map[agMirrorKey]bool // true when a generation without an ID has these counters
	nameless       map[agMirrorKey]bool // the groups with an attempt of no known model
}

func newAgMirrors() agMirrors {
	return agMirrors{
		byID:     make(map[string]*agMirror),
		keyed:    make(map[agMirrorKey][]*agMirror),
		unkeyed:  make(map[agMirrorKey][]*agMirror),
		listed:   make(map[agMirrorKey][]*agMirror),
		counts:   make(map[agMirrorKey]bool),
		nameless: make(map[agMirrorKey]bool),
	}
}

// note records an attempt's group before any key is made. An undated attempt can stand for one of
// any time, so the undated group also holds every dated attempt with the same counters.
func (m agMirrors) note(ts int64, u agUsage, model string) {
	if model == "" {
		m.nameless[agMirrorKey{ts: ts, counts: u.counters()}] = true
		m.nameless[agMirrorKey{counts: u.counters()}] = true
	}
}

// key names the model only in a group where every attempt has one. Any other group matches by time
// and counters alone.
func (m agMirrors) key(ts int64, u agUsage, model string) agMirrorKey {
	key := agMirrorKey{ts: ts, counts: u.counters()}
	if !m.nameless[key] {
		key.model = model
	}
	return key
}

func (m agMirrors) add(g *agGeneration, u agUsage, model string) {
	key := m.key(g.ts, u, model)
	entry := &agMirror{gen: g}
	ids := u.identityKeys()
	for _, id := range ids {
		m.byID[id] = entry
	}
	if len(g.stepIdx) > 0 {
		// A listed answer can also appear under another index. Only a dated
		// primary without IDs may claim this fallback.
		m.listed[key] = append(m.listed[key], entry)
		return
	}
	undated := m.key(0, u, model)
	m.counts[undated] = m.counts[undated] || len(ids) == 0
	if len(ids) == 0 {
		m.unkeyed[key] = append(m.unkeyed[key], entry)
		return
	}
	m.keyed[key] = append(m.keyed[key], entry)
}

// reserve keeps a generation matched by identity from also matching by counters.
func (m agMirrors) reserve(u agUsage) {
	for _, id := range u.identityKeys() {
		if entry := m.byID[id]; entry != nil {
			entry.used = true
			return
		}
	}
}

func agTakeMirror(queue map[agMirrorKey][]*agMirror, key agMirrorKey) *agGeneration {
	for len(queue[key]) > 0 {
		entry := queue[key][0]
		queue[key] = queue[key][1:]
		if !entry.used {
			return entry.gen
		}
	}
	return nil
}

// Two calls with different IDs stay distinct. A trajectory timestamp
// dates a conversation, so it cannot establish a match between calls.
func (m agMirrors) take(key agMirrorKey, u agUsage) (gen *agGeneration, ambiguous bool) {
	if key.ts == 0 {
		unkeyed, found := m.counts[key]
		return nil, unkeyed || (found && len(u.identityKeys()) == 0)
	}
	gen = m.takeCounts(key, u)
	if gen != nil {
		return gen, false
	}
	key = m.key(0, u, key.model)
	return nil, len(m.unkeyed[key]) > 0 || (len(u.identityKeys()) == 0 && len(m.keyed[key]) > 0)
}

func (m agMirrors) takeCounts(key agMirrorKey, u agUsage) *agGeneration {
	gen := agTakeMirror(m.unkeyed, key)
	if gen == nil && len(u.identityKeys()) == 0 {
		gen = agTakeMirror(m.keyed, key)
	}
	return gen
}

// agStepCopies marks the usage of an ordinary step that a generation already counts. A usage that
// shares an identity with a generation's is not marked: agDedupe merges the two and keeps the
// larger of each counter and the better model name (ccusage deduplicate_events). ambiguous counts
// the usage left out because no timestamp tells whether a generation counts it.
func agStepCopies(s agStep, linked []*agGeneration, named map[string]*agGeneration, mirrors agMirrors, labels map[string]string, typed bool) (primary bool, retries []bool, ambiguous int) {
	retries = make([]bool, len(s.retries))
	shared := func(u agUsage) bool {
		return slices.ContainsFunc(u.identityKeys(), func(id string) bool { return named[id] != nil })
	}
	attempts := agAttempts(s.usage, s.retries)
	own := s.usage != nil && s.usage.tokenBearing()
	// A listed generation with its own usage covers the step. One with retries only covers those.
	answered := slices.ContainsFunc(linked, (*agGeneration).answered)
	covering := map[*agGeneration]bool{}
	var recorded agRecorded
	key := func(u agUsage) agMirrorKey { return mirrors.key(s.ts, u, s.attemptModel(u, labels)) }
	cover := func(g *agGeneration, stands bool) {
		if covering[g] {
			return
		}
		covering[g] = true
		n := len(recorded)
		usage := g.usage
		if stands { // the step's own primary stands for the generation's
			usage = nil
		}
		for _, u := range agAttempts(usage, g.retries) {
			a := agAttempt{u: u}
			// A link settles the step whatever the models.
			if !answered && !slices.Contains(linked, g) {
				a.model = mirrors.key(g.ts, u, g.attemptModel(u, labels)).model
			}
			recorded = append(recorded, a)
		}
		for _, u := range attempts {
			recorded[n:].reserve(u)
		}
	}
	for _, g := range linked {
		cover(g, own)
	}
	if own && !shared(*s.usage) {
		// Without IDs, a step and the generation that lists it share the step's identity.
		merged := len(s.usage.identityKeys()) == 0 && slices.ContainsFunc(linked, func(g *agGeneration) bool {
			return g.answered() && len(g.usage.identityKeys()) == 0
		})
		switch {
		case merged:
		case answered:
			primary = true
		case recorded.take(*s.usage, key(*s.usage).model):
			// The step's usage is the attempt that a listed generation kept as a retry.
			primary = true
		default:
			g, unsure := mirrors.take(key(*s.usage), *s.usage)
			if g == nil && s.ts != 0 && len(s.usage.identityKeys()) == 0 {
				g = agTakeMirror(mirrors.listed, key(*s.usage))
			}
			if unsure {
				// Only the primary is left out. Each retry is still judged on its own.
				primary = true
				ambiguous++
			}
			if g != nil {
				primary = true
				// Suppressing the step would otherwise discard its model.
				if g.model == "" && g.modelID == 0 && (g.usage == nil || g.usage.modelID == 0) {
					g.model = agModelFromID(s.usage.modelID, labels)
					if g.model == "" {
						g.model = agNormalizePublishedModel(agRowModel(s.model, s.modelID, labels), labels)
					}
				}
				// It may have matched a retry: record every attempt and use up the match.
				cover(g, false)
				recorded.take(*s.usage, key(*s.usage).model)
			}
		}
	}
	for _, u := range attempts {
		for _, id := range u.identityKeys() {
			if g := named[id]; g != nil {
				cover(g, own)
			}
		}
	}
	for n, r := range s.retries {
		switch {
		case !r.tokenBearing() || shared(r):
		case primary && r.sharesIdentity(*s.usage), recorded.take(r, key(r).model):
			retries[n] = true
		case answered && typed:
			// Only typed steps treat a link as coverage for every unkeyed retry.
			retries[n] = len(r.identityKeys()) == 0
		case len(covering) == 0 || ambiguous > 0:
			// A left-out primary names no generation, so an unlinked one may count this retry.
			g, unsure := mirrors.take(key(r), r)
			if unsure {
				ambiguous++
			}
			retries[n] = unsure || g != nil
		}
	}
	return primary, retries, ambiguous
}

func agModelUsage(b []byte) (agUsage, error) {
	fs, err := agDecode(b)
	if err != nil {
		return agUsage{}, err
	}
	return agUsage{
		modelID: agLastVarint(fs, 1), input: agLastVarint(fs, 2), totalOut: agLastVarint(fs, 3),
		cacheCreate: agLastVarint(fs, 4), cacheRead: agLastVarint(fs, 5), reasoning: agLastVarint(fs, 9),
		visibleOut: agLastVarint(fs, 10), messageID: agText(fs, 7),
		responseID: agText(fs, 11), providerMessageID: agText(fs, 12),
	}, nil
}

func agRetries(fs []agField, n uint32, primary *agUsage) ([]agUsage, error) {
	var out []agUsage
	for _, blob := range agAllBytes(fs, n) {
		info, err := agDecode(blob)
		if err != nil {
			return nil, err
		}
		if inner, ok := agFirstBytes(info, 2); ok {
			u, err := agModelUsage(inner)
			if err != nil {
				return nil, err
			}
			out = append(out, u)
		}
	}
	// retry_infos repeats the primary attempt: drop a single mirror, keep distinct retries
	// (ccusage 5e5c475c, #2027).
	if primary != nil {
		for i, r := range out {
			if r.isMirrorOf(*primary) {
				out = append(out[:i], out[i+1:]...)
				break
			}
		}
	}
	return out, nil
}

func agTimestamp(b []byte) (int64, error) {
	fs, err := agDecode(b)
	if err != nil {
		return 0, err
	}
	sec := agLastVarint(fs, 1)
	if sec == 0 || sec > 1<<40 {
		return 0, nil
	}
	nanos := agLastVarint(fs, 2)
	if nanos > 999_999_999 {
		nanos = 999_999_999
	}
	return int64(sec)*1000 + int64(nanos/1_000_000), nil
}

func agParseGeneration(blob []byte) (agGeneration, error) {
	var g agGeneration
	root, err := agDecode(blob)
	if err != nil {
		return g, err
	}
	chatBytes, ok := agFirstBytes(root, 1)
	if !ok {
		return g, errAgProto
	}
	chat, err := agDecode(chatBytes)
	if err != nil {
		return g, err
	}
	if b, ok := agFirstBytes(chat, 4); ok {
		u, err := agModelUsage(b)
		if err != nil {
			return g, err
		}
		g.usage = &u
	}
	if g.retries, err = agRetries(chat, 17, g.usage); err != nil {
		return g, err
	}
	if b, ok := agFirstBytes(chat, 9); ok {
		info, err := agDecode(b)
		if err != nil {
			return g, err
		}
		if tb, ok := agFirstBytes(info, 4); ok {
			if g.ts, err = agTimestamp(tb); err != nil {
				return g, err
			}
		}
	}
	for _, n := range []uint32{19, 21} {
		if g.model = agText(chat, n); g.model != "" {
			break
		}
	}
	g.modelID = agLastVarint(chat, 3)
	for _, f := range root {
		if f.num != 2 {
			continue
		}
		switch f.kind {
		case 0:
			if f.v <= 1<<62 {
				g.stepIdx = append(g.stepIdx, int64(f.v))
			}
		case 2:
			p := f.b
			for len(p) > 0 {
				v, rest, err := agVarint(p)
				if err != nil || v > 1<<62 {
					break
				}
				g.stepIdx = append(g.stepIdx, int64(v))
				p = rest
			}
		}
	}
	return g, nil
}

func agParseStep(blob []byte, compaction bool) (agStep, error) {
	var s agStep
	fs, err := agDecode(blob)
	if err != nil {
		return s, err
	}
	if b, ok := agFirstBytes(fs, 9); ok {
		u, err := agModelUsage(b)
		if err != nil {
			return s, err
		}
		s.usage = &u
	}
	if s.retries, err = agRetries(fs, 28, s.usage); err != nil {
		return s, err
	}
	if compaction {
		// A repeated retry needs its own identity to establish another call.
		// A retry-only step can still supply the first attempt.
		primary := s.usage
		s.retries = slices.DeleteFunc(s.retries, func(retry agUsage) bool {
			if !retry.tokenBearing() {
				return true
			}
			if primary == nil || !primary.tokenBearing() {
				primary = &retry
				return false
			}
			return len(retry.identityKeys()) == 0 || (len(primary.identityKeys()) == 0 && retry.sameCounts(*primary))
		})
	}
	if b, ok := agFirstBytes(fs, 24); ok {
		info, err := agDecode(b)
		if err != nil {
			return s, err
		}
		if s.model = agText(info, 12); s.model == "" {
			s.model = agText(info, 8)
		}
		s.modelID = agLastVarint(info, 1)
	}
	// Compactions use creation time for history, falling back to completion.
	fields := []uint32{8, 1}
	if compaction {
		fields = []uint32{1, 8}
	}
	for _, field := range fields {
		if tb, ok := agFirstBytes(fs, field); ok {
			s.ts, err = agTimestamp(tb)
			if err != nil || s.ts != 0 {
				return s, err
			}
		}
	}
	return s, nil
}

func agTrajectoryTimestamp(blob []byte) (int64, error) {
	fs, err := agDecode(blob)
	if err != nil {
		return 0, err
	}
	if b, ok := agFirstBytes(fs, 2); ok {
		return agTimestamp(b)
	}
	return 0, nil
}

// ---- model names (D541: sanitised provider names, never unknown) ----

const (
	agPlaceholderPrefix = "model_placeholder_m"
	agIDPrefix          = "antigravity-model-"
)

func agModelNameFromID(id uint64) string {
	switch id {
	case 246:
		return "gemini-2.5-pro"
	case 312:
		return "gemini-2.5-flash"
	case 313, 329:
		return "gemini-2.5-flash-thinking"
	case 330:
		return "gemini-2.5-flash-lite"
	case 281, 282:
		return "claude-sonnet-4"
	case 290, 291:
		return "claude-opus-4"
	case 333, 334:
		return "claude-4.5-sonnet"
	case 340, 341:
		return "claude-4.5-haiku"
	case 342:
		return "model_openai_gpt_oss_120b_medium"
	}
	if id >= 1000 {
		return agPlaceholderPrefix + strconv.FormatUint(id-1000, 10)
	}
	return agIDPrefix + strconv.FormatUint(id, 10)
}

func agModelFromID(id uint64, labels map[string]string) string {
	if id == 0 {
		return ""
	}
	return agNormalizePublishedModel(agModelNameFromID(id), labels)
}

var agFlashFamilies = map[string]bool{"gemini-3.8-flash": true, "gemini-3.7-flash": true, "gemini-3.6-flash": true, "gemini-3.5-flash": true}

// agNeonPlaceholder is an enum estimated as Gemini 4 Neon that keeps a placeholder's rank until
// the rows are built (ccusage 32166bac), so a name on a duplicate of the call wins over it.
const agNeonPlaceholder = agPlaceholderPrefix + "533"

// agReportedModel is the model a counted call is reported under.
func agReportedModel(m string) string {
	if m == agNeonPlaceholder {
		return "gemini-4-neon"
	}
	return m
}

func agFlashEffortVariant(display string) string {
	base, rest, ok := strings.Cut(display, " (")
	if !ok || !strings.HasSuffix(rest, ")") || strings.Contains(base, "-") {
		return ""
	}
	effort := strings.TrimSuffix(rest, ")")
	variant := strings.ReplaceAll(base+"-"+effort, " ", "-")
	// Only 3.5 Flash has this effort (ccusage 85c78b89).
	if variant == "gemini-3.5-flash-extra-low" {
		return variant
	}
	i := strings.LastIndex(variant, "-")
	if i < 0 {
		return ""
	}
	family, e := variant[:i], variant[i+1:]
	if (e == "high" || e == "medium" || e == "low") && agFlashFamilies[family] {
		return variant
	}
	return ""
}

var agModelTable = map[string]string{
	"gemini-4-hydrogen":              "gemini-4-hydrogen",
	"gemini 4 hydrogen":              "gemini-4-hydrogen",
	"gemini-4-hydrogen-tiered-high":  "gemini-4-hydrogen-tiered-high",
	"gemini-4-hydrogen-tiered-xhigh": "gemini-4-hydrogen-tiered-xhigh",
	"gemini 4 hydrogen (high)":       "gemini-4-hydrogen-tiered-high",
	"model_placeholder_m501":         "gemini-4-hydrogen",
	// ccusage 32166bac prices these logged ids at a Gemini base, as an estimate.
	"gemini-4-hydrogen-r": "gemini-4-hydrogen", "gemini-flash-worker-agy": "gemini-4-hydrogen",
	"gemini-4-neon-c": "gemini-4-neon", "gemini-neon": "gemini-4-neon", "gemini-pro-orchestrator-neon": "gemini-4-neon",
	agNeonPlaceholder:   agNeonPlaceholder,
	"claude-sonnet-5-5": "claude-sonnet-5-5",
	// CodexBar c7affe2af: the recorded Helium id is the model Google lists as gemini-helium. Only this
	// exact name maps.
	"gemini-4-helium":  "gemini-helium",
	"gemini 3.8 flash": "gemini-3.8-flash", "gemini 3.8 flash thinking": "gemini-3.8-flash",
	"gemini 3.7 flash": "gemini-3.7-flash", "gemini 3.7 flash thinking": "gemini-3.7-flash",
	"gemini 3.7 pro": "gemini-3.7-pro", "gemini 3.7 pro thinking": "gemini-3.7-pro",
	"gemini 3.6 flash": "gemini-3.6-flash", "gemini 3 flash": "gemini-3.6-flash",
	"gemini 3.5 flash": "gemini-3.5-flash",
	"gemini 3.6 pro":   "gemini-3.6-pro", "gemini 3 pro": "gemini-3-pro", "gemini 3 pro thinking": "gemini-3-pro",
	"gemini 2.5 flash": "gemini-2.5-flash", "gemini 2.5 pro": "gemini-2.5-pro",
	"gemini 2.0 flash": "gemini-2.0-flash", "gemini 2 flash": "gemini-2.0-flash", "gemini 2.0 pro": "gemini-2.0-pro",
	"gemini 1.5 flash": "gemini-1.5-flash", "gemini 1.5 pro": "gemini-1.5-pro",
	"model_placeholder_m318": "gemini-3.8-flash-high", "model_placeholder_m319": "gemini-3.8-flash-medium",
	"model_placeholder_m320": "gemini-3.8-flash-low", "model_placeholder_m298": "gemini-3.7-flash-high",
	"model_placeholder_m299": "gemini-3.7-flash-medium", "model_placeholder_m300": "gemini-3.7-flash-low",
	"model_placeholder_m71": "gemini-3.6-flash-high", "model_placeholder_m72": "gemini-3.6-flash-medium",
	"model_placeholder_m73":  "gemini-3.6-flash-low",
	"model_placeholder_m417": "gemini-4-argon", "model_placeholder_m418": "gemini-4-argon", "model_placeholder_m419": "gemini-4-argon",
	"model_placeholder_m402": "claude-opus-5-5", "model_placeholder_m50": "gemini-3.1-flash-lite",
	"model_placeholder_m26": "claude-opus-4-6", "model_placeholder_m35": "claude-sonnet-4-6",
	"model_placeholder_m36": "gemini-3.1-pro", "model_placeholder_m37": "gemini-3.1-pro", "model_placeholder_m16": "gemini-3.1-pro",
	"model_placeholder_m18": "gemini-3-flash-preview", "model_placeholder_m84": "gemini-3-flash-preview", "model_placeholder_m47": "gemini-3-flash-preview",
	"model_placeholder_m132": "gemini-3.5-flash-high", "model_placeholder_m133": "gemini-3.5-flash-high",
	"model_placeholder_m187": "gemini-3.5-flash-extra-low", "model_placeholder_m20": "gemini-3.5-flash-medium",
	"model_openai_gpt_oss_120b_medium": "gpt-oss-120b-medium",
	"gemini-pro-default":               "gemini-3.1-pro", "gemini-pro-agent": "gemini-3.1-pro",
	"gemini-3-flash-agent": "gemini-3.5-flash-high", "gemini-3-flash-agent-a": "gemini-3.5-flash-high",
	"gemini-3-flash-agent-b": "gemini-3.5-flash-high", "gemini-3-flash-a": "gemini-3.5-flash-high", "gemini-3-flash-b": "gemini-3.5-flash-high",
	"gemini-3-flash-c": "gemini-3-flash-preview", "gemini-3-flash": "gemini-3-flash-preview",
	"gemini-3.5-flash-low": "gemini-3.5-flash-medium",
	"gemini-3.1-pro-high":  "gemini-3.1-pro", "gemini-3.1-pro-low": "gemini-3.1-pro",
	"gemini-3-pro-high": "gemini-3-pro", "gemini-3-pro-low": "gemini-3-pro",
	"claude 3.7 sonnet": "claude-3-7-sonnet", "claude 3.7 sonnet thinking": "claude-3-7-sonnet",
	"claude 3.5 sonnet": "claude-3-5-sonnet", "claude 3.5 haiku": "claude-3-5-haiku", "claude 3 opus": "claude-3-opus",
}

// Model labels are an exact-match allow-list (macrevb-1442-2, final ruling): a label is persisted only
// when it is a value of the id/display table, a table key written as a provider id, or a fixed name from
// the id switch. There is no grammar or digit-run predicate; everything else becomes the generic label
// (D541).
var agKnownLabels = func() map[string]bool {
	m := map[string]bool{}
	for k, v := range agModelTable {
		m[v] = true
		if !strings.Contains(k, " ") {
			m[k] = true
		}
	}
	for fam := range agFlashFamilies {
		for _, e := range []string{"high", "medium", "low"} {
			m[fam+"-"+e] = true
		}
	}
	for _, id := range []uint64{246, 312, 313, 329, 330, 281, 282, 290, 291, 333, 334, 340, 341, 342} {
		m[agModelNameFromID(id)] = true
	}
	return m
}()

// agCanonicalLabel reports whether m is on the allow-list.
func agCanonicalLabel(m string) bool { return agKnownLabels[m] }

// agNormalizeModel maps a logged model name to the provider's name through the id table and
// display-name table of ccusage, or accepts a provider-name form. Anything else yields "":
// the caller then falls back to the id's name or the default, never to the raw text.
func agNormalizeModel(raw string) string { return agNormalizePublishedModel(raw, nil) }

// The verified publication supplies reviewed literal spellings. Never admit a raw
// label through the shared identity resolver's permissive normalization rules.
func agPublishedLabels(models []digest.Model) map[string]string {
	labels := map[string]string{}
	ids := map[string]string{}
	add := func(table map[string]string, raw, id string) {
		key := strings.ToLower(strings.TrimSpace(raw))
		if key == "" || key == "unknown" || len(key) > 128 {
			return
		}
		if prior, exists := table[key]; exists && prior != id {
			table[key] = ""
			return
		}
		table[key] = id
	}
	for _, model := range models {
		if model.ID == "" || len(model.ID) > 128 || strings.EqualFold(model.ID, "unknown") {
			continue
		}
		add(ids, model.ID, model.ID)
		add(labels, model.Name, model.ID)
		for _, alias := range model.HarnessIDs[antigravityTool] {
			add(labels, alias, model.ID)
		}
	}
	// A published ID remains valid even when another model shares its display spelling.
	for key, id := range ids {
		labels[key] = id
	}
	return labels
}

func agLoadPublishedLabels(cache string) map[string]string {
	if cache == "" {
		return nil
	}
	d, _, err := publication.LoadShared(&store.Store{Dir: cache})
	if err != nil {
		return nil
	}
	return agPublishedLabels(d.Models)
}

func agNormalizePublishedModel(raw string, labels map[string]string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 128 {
		return ""
	}
	lower := strings.ToLower(trimmed)
	if v := labels[lower]; v != "" {
		return v
	}
	if v, ok := agModelTable[lower]; ok {
		return v
	}
	if v := agFlashEffortVariant(lower); v != "" {
		// A variant can be a logged route of its own: 3.5 Flash "low" is the medium effort.
		if m, ok := agModelTable[v]; ok {
			return m
		}
		return v
	}
	base := lower
	if i := strings.Index(lower, "("); i >= 0 {
		base = strings.TrimSpace(lower[:i])
	}
	if m, ok := agModelTable[base]; ok {
		return m
	}
	if converted := strings.ReplaceAll(base, " ", "-"); agCanonicalLabel(converted) {
		return converted
	}
	return agClaudeRoutingBase(lower, labels)
}

// agClaudeVariants are the routing and effort suffixes a logged Claude id may carry (CodexBar
// AntigravityLocalReader.pricingBaseModelID at c61e99c47).
var agClaudeVariants = []string{"-tiered", "-low", "-thinking", "-medium", "-high"}

// agClaudeRoutingBase counts a Claude effort or routing id as its base model (#2112, #3118). One
// suffix is removed, and the base must itself be published or reviewed, so the logged text is never
// kept. It returns "" for anything else.
func agClaudeRoutingBase(lower string, labels map[string]string) string {
	if !strings.HasPrefix(lower, "claude-") {
		return ""
	}
	for _, suffix := range agClaudeVariants {
		base, ok := strings.CutSuffix(lower, suffix)
		if !ok {
			continue
		}
		if v := labels[base]; v != "" {
			return v
		}
		if v, ok := agModelTable[base]; ok {
			return v
		}
		if agCanonicalLabel(base) {
			return base
		}
		break
	}
	return ""
}

// agSafeModel re-validates a model label read back from the cache.
func agSafeModel(m string) string { return agSafePublishedModel(m, nil) }

func agSafePublishedModel(m string, labels map[string]string) string {
	if labels[strings.ToLower(m)] == m && m != "" {
		return m
	}
	if agCanonicalLabel(m) || m == agDefaultModel {
		return m
	}
	return agDefaultModel
}

// 0 default, 1 placeholder, 2 resolved.
func agResolution(m string) int {
	switch {
	case m == agDefaultModel:
		return 0
	case strings.HasPrefix(m, agPlaceholderPrefix) || strings.HasPrefix(m, agIDPrefix):
		return 1
	}
	return 2
}

// ---- events ----

type agEvent struct {
	ts                                                         int64
	tsRank                                                     uint8
	session                                                    string
	model                                                      string
	borrowed                                                   bool // model is not the record's own
	input, output, cacheCreate, cacheRead, reasoning, totalOut uint64
	messageID                                                  string
	msgRank                                                    uint8
	identities                                                 []string
}

type agStamp struct {
	ts   int64
	rank uint8
}

type agContext struct {
	compactionModels map[uint64]string
	labels           map[string]string
	model            string // the record's own name
	modelID          uint64
	listed           []string // what the generations that list the step are counted as
	last             string   // the last generation's model, for a step
	ts               agStamp
	hasTS            bool
	trajectoryTS     int64
	session          string
	fallback         []string
}

func agSat(a, b uint64) uint64 {
	if a > ^uint64(0)-b {
		return ^uint64(0)
	}
	return a + b
}
func agSub(a, b uint64) uint64 {
	if a < b {
		return 0
	}
	return a - b
}
func agMax(a, b uint64) uint64 {
	if a > b {
		return a
	}
	return b
}

// agEventModel names one event: by its own name or id; else by the one model of the generations
// that list its step; else, when no generation lists it, by the model of the last generation; else
// not at all. The name is borrowed in the middle two cases, and agMerge keeps any other name over a
// borrowed one, so a mirror never renames the call it merges with. A compaction has its own rule.
func agEventModel(u agUsage, c agContext) (model string, borrowed bool) {
	idModel := agModelFromID(u.modelID, c.labels)
	if c.compactionModels != nil {
		// Each attempt has its own enum. Never inherit the last answer's model.
		if m := c.compactionModels[u.modelID]; m != "" {
			return m, false
		}
		if idModel != "" {
			return idModel, false
		}
		return agDefaultModel, false
	}
	rowModel := agNormalizePublishedModel(c.model, c.labels)
	switch {
	case idModel != "" && agResolution(idModel) == 2:
		return idModel, false
	case c.modelID == u.modelID && rowModel != "" && agResolution(rowModel) == 2:
		return rowModel, false
	case idModel != "":
		return idModel, false
	case rowModel != "":
		return rowModel, false
	case c.model != "":
		return agDefaultModel, false
	}
	name := c.last
	if len(c.listed) > 0 {
		name = c.listed[0]
		if slices.ContainsFunc(c.listed, func(m string) bool { return m != name }) {
			name = ""
		}
	}
	if name == "" || name == agDefaultModel {
		return agDefaultModel, false
	}
	return name, true
}

// agAppend ports append_usage_event. It reports true when a token-bearing record has no
// usable timestamp and was dropped.
func agAppend(events *[]agEvent, idTS map[string]agStamp, u agUsage, c agContext) (dropped bool) {
	if !u.tokenBearing() {
		return false
	}
	ids := u.identityKeys()
	if len(ids) == 0 {
		ids = append(ids, c.fallback...)
	}
	var stamp agStamp
	found := c.hasTS
	if found {
		stamp = c.ts
	} else {
		for _, id := range append(append([]string{}, ids...), c.fallback...) {
			if s, ok := idTS[id]; ok {
				stamp, found = s, true
				break
			}
		}
	}
	if !found && c.trajectoryTS > 0 {
		stamp, found = agStamp{c.trajectoryTS, 1}, true
	}
	if !found {
		return true
	}
	totalOut := agMax(u.totalOut, agSat(u.visibleOut, u.reasoning))
	output := agMax(u.visibleOut, agSub(totalOut, u.reasoning))
	reasoning := agMax(u.reasoning, agSub(totalOut, output))
	model, borrowed := agEventModel(u, c)
	msg, rank := u.preferredMessageID()
	for _, id := range ids {
		old, ok := idTS[id]
		if !ok || stamp.rank > old.rank || (stamp.rank == old.rank && stamp.ts < old.ts) {
			idTS[id] = stamp
		}
	}
	*events = append(*events, agEvent{ts: stamp.ts, tsRank: stamp.rank, session: c.session, model: model, borrowed: borrowed,
		input: u.input, output: output, cacheCreate: u.cacheCreate, cacheRead: u.cacheRead, reasoning: reasoning,
		totalOut: totalOut, messageID: msg, msgRank: rank, identities: ids})
	return false
}

// agNameRank orders the names of two events of one call: borrowed, then the record's own by how
// far it is resolved, none included.
func agNameRank(e agEvent) int {
	if e.borrowed {
		return 0
	}
	return 1 + agResolution(e.model)
}

// agMerge ports merge_usage_event: a mirror takes the larger of each counter.
func agMerge(t *agEvent, d agEvent) {
	t.input = agMax(t.input, d.input)
	t.output = agMax(t.output, d.output)
	t.cacheCreate = agMax(t.cacheCreate, d.cacheCreate)
	t.cacheRead = agMax(t.cacheRead, d.cacheRead)
	t.reasoning = agMax(t.reasoning, d.reasoning)
	t.totalOut = agMax(agMax(t.totalOut, d.totalOut), agSat(t.output, t.reasoning))
	if agNameRank(d) > agNameRank(*t) {
		t.model, t.borrowed = d.model, d.borrowed
	}
	if d.tsRank > t.tsRank || (d.tsRank == t.tsRank && d.ts < t.ts) {
		t.ts, t.tsRank = d.ts, d.tsRank
	}
	if d.msgRank > t.msgRank {
		t.messageID, t.msgRank = d.messageID, d.msgRank
	}
	for _, id := range d.identities {
		has := false
		for _, x := range t.identities {
			has = has || x == id
		}
		if !has {
			t.identities = append(t.identities, id)
		}
	}
}

// agDedupe ports loader.rs deduplicate_events: events sharing any identity collapse into
// the first slot that holds one.
func agDedupe(events []agEvent) []agEvent {
	var slots []*agEvent
	index := map[string]int{}
	for i := range events {
		ev := events[i]
		var matches []int
		for _, id := range ev.identities {
			if at, ok := index[id]; ok {
				matches = append(matches, at)
			}
		}
		sort.Ints(matches)
		matches = agUniqueInts(matches)
		if len(matches) == 0 {
			at := len(slots)
			for _, id := range ev.identities {
				index[id] = at
			}
			slots = append(slots, &ev)
			continue
		}
		target := matches[0]
		for _, dup := range matches[1:] {
			if slots[dup] != nil {
				agMerge(slots[target], *slots[dup])
				slots[dup] = nil
			}
		}
		agMerge(slots[target], ev)
		for _, id := range slots[target].identities {
			index[id] = target
		}
	}
	var out []agEvent
	for _, s := range slots {
		if s != nil {
			out = append(out, *s)
		}
	}
	return out
}

func agUniqueInts(a []int) []int {
	var out []int
	for i, v := range a {
		if i == 0 || v != a[i-1] {
			out = append(out, v)
		}
	}
	return out
}

func agGenerationIdentities(session string, idx int64, steps []int64) []string {
	if len(steps) == 0 {
		return []string{"gen:" + session + ":" + strconv.FormatInt(idx, 10)}
	}
	out := make([]string, len(steps))
	for i, s := range steps {
		out[i] = "step:" + session + ":" + strconv.FormatInt(s, 10)
	}
	return out
}

// agRetryIdentity keys a retry that logged no id of its own by its place in the conversation,
// so that a copy of the conversation in another root counts it once.
func agRetryIdentity(table, session string, idx int64, n int) []string {
	return []string{"retry:" + table + ":" + session + ":" + strconv.FormatInt(idx, 10) + ":" + strconv.Itoa(n)}
}

// ---- one database ----

type agRow struct {
	idx        int64
	blob       []byte
	compaction bool
}

func agTableExists(ctx context.Context, tx *sql.Tx, name string) (bool, error) {
	var n int
	// Only native tables qualify; a view could run arbitrary SQL.
	err := tx.QueryRowContext(ctx, "SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?", name).Scan(&n)
	return n == 1, err
}

func agReadRows(ctx context.Context, tx *sql.Tx, query string) ([]agRow, error) {
	rows, err := tx.QueryContext(ctx, query, agMaxRows+1)
	if err != nil {
		return nil, errors.New("schema_changed")
	}
	defer rows.Close()
	var out []agRow
	for rows.Next() {
		var r agRow
		if rows.Scan(&r.idx, &r.blob, &r.compaction) != nil || len(r.blob) > agMaxBlob {
			return nil, errAgProto
		}
		if len(out) == agMaxRows {
			return nil, errors.New("limit_exceeded")
		}
		out = append(out, r)
		if len(out)%256 == 0 && ctx.Err() != nil {
			return nil, ctx.Err()
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// agReadDatabase returns the usage events of one conversation database. Errors are fixed
// reason codes; dropped counts usage without a usable time or a provably distinct call.
func agReadDatabase(ctx context.Context, path string, labels map[string]string) (events []agEvent, dropped int, err error) {
	if err = safePath(path, false); err != nil {
		return nil, 0, errors.New("file_unreadable")
	}
	before, err := os.Lstat(path)
	if err != nil || before.Size() > agMaxDBBytes {
		return nil, 0, errors.New("file_unreadable")
	}
	if before.Size() == 0 {
		return nil, 0, nil
	}
	u := url.URL{Scheme: "file", Path: path, RawQuery: "mode=ro&_pragma=query_only(1)&_pragma=trusted_schema(0)&_pragma=busy_timeout(100)"}
	db, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, 0, errors.New("file_unreadable")
	}
	defer db.Close()
	db.SetMaxOpenConns(1)
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, 0, errors.New("file_unreadable")
	}
	defer tx.Rollback()
	hasGen, err := agTableExists(ctx, tx, "gen_metadata")
	if err != nil {
		return nil, 0, errors.New("file_unreadable")
	}
	hasSteps, _ := agTableExists(ctx, tx, "steps")
	hasTraj, _ := agTableExists(ctx, tx, "trajectory_metadata_blob")
	if !hasGen {
		if hasSteps || hasTraj {
			return nil, 0, errors.New("schema_changed")
		}
		return nil, 0, nil
	}
	session := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	var trajectoryTS int64
	if hasTraj {
		rows, err := tx.QueryContext(ctx, "SELECT data FROM trajectory_metadata_blob ORDER BY rowid ASC LIMIT 64")
		if err != nil {
			return nil, 0, errors.New("schema_changed")
		}
		for rows.Next() {
			var b []byte
			if rows.Scan(&b) != nil || len(b) > agMaxBlob {
				rows.Close()
				return nil, 0, errAgProto
			}
			ts, err := agTrajectoryTimestamp(b)
			if err != nil {
				rows.Close()
				return nil, 0, err
			}
			if trajectoryTS == 0 {
				trajectoryTS = ts
			}
		}
		rows.Close()
	}
	genRows, err := agReadRows(ctx, tx, "SELECT idx, data, 0 FROM gen_metadata ORDER BY idx ASC LIMIT ?")
	if err != nil {
		return nil, 0, err
	}
	var stepRows []agRow
	var typed bool
	if hasSteps {
		// Older databases omit step_type. Keep their step-index matching.
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM pragma_table_info('steps') WHERE name='step_type')").Scan(&typed); err != nil {
			return nil, 0, errors.New("schema_changed")
		}
		query := "SELECT idx, metadata, 0 FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC LIMIT ?"
		if typed {
			query = "SELECT idx, metadata, COALESCE(step_type = 23, 0) FROM steps WHERE metadata IS NOT NULL ORDER BY idx ASC LIMIT ?"
		}
		if stepRows, err = agReadRows(ctx, tx, query); err != nil {
			return nil, 0, err
		}
	}
	steps := make([]agStep, len(stepRows))
	for i, r := range stepRows {
		if steps[i], err = agParseStep(r.blob, r.compaction); err != nil {
			return nil, 0, errAgProto
		}
	}
	gens := make([]agGeneration, len(genRows))
	for i, r := range genRows {
		if gens[i], err = agParseGeneration(r.blob); err != nil {
			return nil, 0, errAgProto
		}
	}
	// Tokei c5ec554, usage.30s.py:7889-7905. A conflicting enum cannot
	// identify a billable model. Keep the mapping local to this database.
	compactionModels := make(map[uint64]string)
	links := make(map[int64][]*agGeneration)
	named := make(map[string]*agGeneration)
	mirrors := newAgMirrors()
	// Reserve listed answers before scanning steps, even if the listed step
	// comes after an unlinked step with the same counters. A listed retry that
	// copies the generation's answer takes its one match, too.
	listedSteps := make(map[int64][]agStep)
	for i, s := range steps {
		if !stepRows[i].compaction {
			listedSteps[stepRows[i].idx] = append(listedSteps[stepRows[i].idx], s)
		}
	}
	matched := func(g *agGeneration) bool {
		return slices.ContainsFunc(g.stepIdx, func(idx int64) bool {
			return slices.ContainsFunc(listedSteps[idx], func(s agStep) bool {
				return s.usage != nil && s.usage.tokenBearing() || slices.ContainsFunc(s.retries, func(u agUsage) bool {
					return u.sharesIdentity(*g.usage) || u.counters() == g.usage.counters()
				})
			})
		})
	}
	mirrored := make([][]agUsage, len(gens))
	for i := range gens {
		g := &gens[i]
		attempts := agAttempts(g.usage, g.retries)
		for _, u := range attempts {
			for _, id := range u.identityKeys() {
				named[id] = g
			}
		}
		for _, idx := range g.stepIdx {
			links[idx] = append(links[idx], g)
		}
		// Unlinked, a step can mirror any attempt, matched by time and counters.
		if len(g.stepIdx) == 0 {
			mirrored[i] = attempts
		} else if g.answered() && g.ts != 0 && !matched(g) {
			mirrored[i] = attempts[:1]
		}
		for _, u := range mirrored[i] {
			mirrors.note(g.ts, u, g.attemptModel(u, labels))
		}
		id := g.modelID
		if id == 0 && g.usage != nil {
			id = g.usage.modelID
		}
		model := agNormalizePublishedModel(g.model, labels)
		// A placeholder is not a name to compare.
		if id == 0 || model == "" || agResolution(model) == 1 {
			continue
		}
		if previous, ok := compactionModels[id]; ok && previous != model {
			model = agDefaultModel
		}
		compactionModels[id] = model
	}
	// A step whose generation answers for it is linked: it matches no other generation.
	for i, s := range steps {
		if !stepRows[i].compaction && !slices.ContainsFunc(links[stepRows[i].idx], (*agGeneration).answered) {
			for _, u := range agAttempts(s.usage, s.retries) {
				mirrors.note(s.ts, u, s.attemptModel(u, labels))
			}
		}
	}
	for i := range gens {
		for _, u := range mirrored[i] {
			mirrors.add(&gens[i], u, gens[i].attemptModel(u, labels))
		}
	}
	idTS := map[string]agStamp{}
	seed := func(ts int64, ids []string, usages []agUsage) {
		for _, id := range ids {
			agSeed(idTS, id, ts)
		}
		for _, u := range usages {
			for _, id := range u.identityKeys() {
				agSeed(idTS, id, ts)
			}
		}
	}
	allUsages := func(p *agUsage, r []agUsage) []agUsage {
		if p != nil {
			return append([]agUsage{*p}, r...)
		}
		return r
	}
	for i, s := range steps {
		if s.ts > 0 {
			seed(s.ts, []string{"step:" + session + ":" + strconv.FormatInt(stepRows[i].idx, 10)}, allUsages(s.usage, s.retries))
		}
	}
	allResponsesKnown := true
	hasUsage := false
	for i, g := range gens {
		ids := agGenerationIdentities(session, genRows[i].idx, g.stepIdx)
		usages := allUsages(g.usage, g.retries)
		if g.ts > 0 {
			seed(g.ts, ids, usages)
		}
		for _, u := range usages {
			if !u.tokenBearing() {
				continue
			}
			hasUsage = true
			if u.responseID == "" {
				allResponsesKnown = false
			}
		}
	}
	// Reserve shared IDs before matching by counters, even when the keyed
	// step comes later in the conversation.
	for i, s := range steps {
		if !stepRows[i].compaction {
			for _, u := range agAttempts(s.usage, s.retries) {
				mirrors.reserve(u)
			}
		}
	}
	copied := make([]bool, len(steps))
	copies := make([][]bool, len(steps))
	for i, s := range steps {
		copies[i] = make([]bool, len(s.retries))
		if !stepRows[i].compaction {
			var ambiguous int
			copied[i], copies[i], ambiguous = agStepCopies(s, links[stepRows[i].idx], named, mirrors, labels, typed)
			dropped += ambiguous
		}
	}
	// Name the generations after matching, which can give one its step's model.
	answers := make([]agContext, len(gens))
	var current, last string
	for i := range gens {
		g := &gens[i]
		if resolved := g.rowModel(labels); resolved != "" {
			current = resolved
		}
		c := agContext{labels: labels, model: current, modelID: g.modelID, trajectoryTS: trajectoryTS, session: session}
		if g.ts > 0 {
			c.ts, c.hasTS = agStamp{g.ts, 3}, true
		}
		var u agUsage
		if g.usage != nil {
			u = *g.usage
		}
		answers[i] = c
		g.counted, _ = agEventModel(u, c)
		last = g.counted
	}
	for i, s := range steps {
		c := agContext{labels: labels, modelID: s.modelID, trajectoryTS: trajectoryTS, session: session}
		if stepRows[i].compaction {
			c.compactionModels = compactionModels
		} else {
			c.model = agRowModel(s.model, s.modelID, labels)
			c.last = last
			for _, g := range links[stepRows[i].idx] {
				c.listed = append(c.listed, g.counted)
			}
		}
		if s.ts > 0 {
			c.ts, c.hasTS = agStamp{s.ts, 3}, true
		}
		unlinked := len(gens) > 0 && len(links[stepRows[i].idx]) == 0 && !stepRows[i].compaction
		appendStep := func(u agUsage, fallback []string) {
			shared := slices.ContainsFunc(u.identityKeys(), func(id string) bool { return named[id] != nil })
			// An ambiguous primary leaves each retry to its own match above.
			if unlinked && u.tokenBearing() && (!hasUsage || (s.ts == 0 && !copied[i])) {
				// A response or message mirror must reach agDedupe to merge counter maxima and
				// aliases. Otherwise only a distinct response proves another call.
				mirror := (u.responseID != "" && named["response:"+u.responseID] != nil) ||
					(u.messageID != "" && named["message:"+u.messageID] != nil)
				if !mirror && (!allResponsesKnown || u.responseID == "" || shared) {
					dropped++
					return
				}
			}
			c.fallback = fallback
			if agAppend(&events, idTS, u, c) {
				dropped++
			}
		}
		if s.usage != nil && !copied[i] {
			stepID := "step:" + session + ":" + strconv.FormatInt(stepRows[i].idx, 10)
			appendStep(*s.usage, []string{stepID})
		}
		for n, r := range s.retries {
			if copies[i][n] {
				continue
			}
			appendStep(r, agRetryIdentity("step", session, stepRows[i].idx, n))
		}
	}
	for i, g := range gens {
		c := answers[i]
		if g.usage != nil {
			c.fallback = agGenerationIdentities(session, genRows[i].idx, g.stepIdx)
			if agAppend(&events, idTS, *g.usage, c) {
				dropped++
			}
		}
		for n, r := range g.retries {
			c.fallback = agRetryIdentity("gen", session, genRows[i].idx, n)
			if agAppend(&events, idTS, r, c) {
				dropped++
			}
		}
	}
	after, err := os.Lstat(path)
	if err != nil || !os.SameFile(before, after) {
		return nil, 0, errors.New("file_unreadable")
	}
	return events, dropped, nil
}

func agSeed(m map[string]agStamp, id string, ts int64) {
	if known, ok := m[id]; ok {
		if ts < known.ts {
			known.ts = ts
			m[id] = known
		}
		return
	}
	m[id] = agStamp{ts, 3}
}

// agRowModel ports row_model: a non-blank logged model, else the one the id names.
func agRowModel(model string, modelID uint64, labels map[string]string) string {
	if strings.TrimSpace(model) != "" {
		return model
	}
	return agModelFromID(modelID, labels)
}

// ---- public read ----

func agReason(err error) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return "timeout"
	}
	switch err.Error() {
	case "schema_changed", "parse_error", "file_unreadable", "limit_exceeded":
		return err.Error()
	}
	return "file_unreadable"
}

func agBlank(availability string) AntigravityResult {
	return AntigravityResult{HistoryResult: HistoryResult{Tool: antigravityTool, Measurement: "local-usage", Timezone: "UTC", Confidence: "exact", Beta: true, Freshness: "unknown",
		Availability: availability, NextStep: historyNext(antigravityTool, availability), Rows: []HistoryRow{}, Unallocated: []HistoryRow{}}, Sessions: []AntigravitySession{}}
}

// ReadAntigravityUsage reads the given conversation databases (see AntigravityDatabases)
// and returns per-day, per-model token use and per-conversation sessions for the last 35
// days. It needs explicit access (the antigravity.local_history scope) and launches
// nothing, makes no network call and reads no credential. A database that cannot be read
// is skipped with a fixed reason; the rest still count and the result is "partial".
func ReadAntigravityUsage(ctx context.Context, paths []string, a HistoryAccess, now time.Time) AntigravityResult {
	return readAntigravityUsage(ctx, paths, a, now, 35)
}

func readAntigravityUsage(ctx context.Context, paths []string, a HistoryAccess, now time.Time, days int) AntigravityResult {
	if blocked := historyAdmission(antigravityTool, a); blocked != "" {
		return agBlank(blocked)
	}
	if a.Admission != nil && !historyCaptureAllowed(antigravityTool, a, a.Admission) {
		return agBlank("consent_required")
	}
	if len(paths) == 0 {
		return agBlank("not_detected")
	}
	r := agBlank("")
	limited := len(paths) > agMaxDatabases
	if limited {
		paths = paths[:agMaxDatabases]
	}
	ctx, cancel := context.WithTimeout(ctx, agDeadline)
	defer cancel()
	var events []agEvent
	dropped := 0
	reasons := map[string]int{}
	if limited {
		reasons["limit_exceeded"]++
	}
	for _, p := range paths {
		if a.StillValid != nil && !a.StillValid() {
			return agBlank("consent_required")
		}
		if ctx.Err() != nil {
			reasons["timeout"]++
			r.FilesSkipped++
			continue
		}
		ev, d, err := agReadDatabase(ctx, p, a.agLabels)
		if err != nil {
			reasons[agReason(err)]++
			r.FilesSkipped++
			continue
		}
		r.FilesRead++
		dropped += d
		events = append(events, ev...)
		if len(events) > agMaxEvents {
			reasons["limit_exceeded"]++
			events = events[:agMaxEvents]
			break
		}
	}
	// Consent withdrawn during the read: nothing from this read may be returned.
	if a.StillValid != nil && !a.StillValid() {
		return agBlank("consent_required")
	}
	events = agDedupe(events)
	sort.SliceStable(events, func(i, j int) bool { return events[i].ts < events[j].ts })
	by := map[string]*HistoryRow{}
	localBy := map[string]*HistoryRow{}
	sessions := map[string]*AntigravitySession{}
	cutoff := now.AddDate(0, 0, -days)
	for _, e := range events {
		at := time.UnixMilli(e.ts).UTC()
		if at.After(now) || at.Before(cutoff) {
			continue
		}
		counts := agCounts(e)
		e.model = agReportedModel(e.model)
		if at.After(r.ObservedAt) {
			r.ObservedAt = at
		}
		day := at.Format("2006-01-02")
		k := day + "\x00" + e.model
		if row := by[k]; row != nil {
			row.HistoryCounts.add(counts)
		} else {
			by[k] = &HistoryRow{Day: day, Model: e.model, HistoryCounts: counts}
		}
		localDay := at.In(time.Local).Format(time.DateOnly)
		localKey := localDay + "\x00" + e.model
		if row := localBy[localKey]; row != nil {
			row.HistoryCounts.add(counts)
		} else {
			localBy[localKey] = &HistoryRow{Day: localDay, Model: e.model, HistoryCounts: counts}
		}
		ref := historyHash(a.Key, "antigravity/session/"+a.ProfileRef, e.session)
		if s := sessions[ref]; s != nil {
			s.HistoryCounts.add(counts)
			s.Model, s.ObservedAt = e.model, at
		} else if len(sessions) < agMaxSessions {
			sessions[ref] = &AntigravitySession{SessionRef: ref, Model: e.model, FirstAt: at, ObservedAt: at, HistoryCounts: counts}
		}
	}
	for _, row := range by {
		r.Rows = append(r.Rows, *row)
	}
	for _, row := range localBy {
		r.localRows = append(r.localRows, *row)
	}
	for _, s := range sessions {
		r.Sessions = append(r.Sessions, *s)
	}
	sort.Slice(r.localRows, func(i, j int) bool {
		if r.localRows[i].Day != r.localRows[j].Day {
			return r.localRows[i].Day > r.localRows[j].Day
		}
		return r.localRows[i].Model < r.localRows[j].Model
	})
	sort.Slice(r.Rows, func(i, j int) bool {
		if r.Rows[i].Day != r.Rows[j].Day {
			return r.Rows[i].Day > r.Rows[j].Day
		}
		return r.Rows[i].Model < r.Rows[j].Model
	})
	sort.Slice(r.Sessions, func(i, j int) bool { return r.Sessions[i].SessionRef < r.Sessions[j].SessionRef })
	r.Availability = "ok"
	if r.FilesSkipped > 0 || dropped > 0 || len(reasons) > 0 {
		r.Availability = "partial"
	}
	if r.FilesRead == 0 && r.FilesSkipped > 0 {
		r.Availability = "denied"
		switch {
		case reasons["schema_changed"] > 0 || reasons["parse_error"] > 0:
			r.Availability = "not_supported_yet"
		case reasons["timeout"] > 0:
			r.Availability = "stale"
		}
	}
	for _, code := range []string{"timeout", "limit_exceeded", "schema_changed", "parse_error", "file_unreadable"} {
		if reasons[code] > 0 {
			r.Reason = code
			break
		}
	}
	if !r.ObservedAt.IsZero() {
		r.Freshness = "fresh"
		if now.Sub(r.ObservedAt) > 24*time.Hour || r.Availability != "ok" {
			r.Freshness = "stale"
		}
	}
	r.NextStep = historyNext(antigravityTool, r.Availability)
	return r
}

// agCounts keeps Antigravity's native buckets: input without cache, visible output, cache
// write/read and reasoning; the total is their sum. Values above the shared bound are
// dropped to unknown like every other history reader.
func agCounts(e agEvent) HistoryCounts {
	n := func(v uint64) *int64 {
		if v > 1e15 {
			return nil
		}
		x := int64(v)
		return &x
	}
	total := agSat(agSat(agSat(e.input, e.cacheCreate), e.cacheRead), e.totalOut)
	return HistoryCounts{Input: n(e.input), Output: n(e.output), CacheRead: n(e.cacheRead), CacheWrite: n(e.cacheCreate), Reasoning: n(e.reasoning), Total: n(total)}
}

type agCache struct {
	LocalRows     []HistoryRow          `json:"localRows,omitempty"`
	LocalZone     string                `json:"localZone,omitempty"`
	LocalAsOf     *time.Time            `json:"localAsOf,omitempty"`
	SchemaVersion int                   `json:"schemaVersion"`
	Admission     *consent.CaptureStamp `json:"admission,omitempty"`
	Availability  string                `json:"availability"`
	Reason        string                `json:"reason,omitempty"`
	ObservedAt    time.Time             `json:"observedAt,omitempty"`
	Rows          []HistoryRow          `json:"rows"`
	Sessions      []AntigravitySession  `json:"sessions"`
	FilesRead     int                   `json:"filesRead"`
	FilesSkipped  int                   `json:"filesSkipped"`
}

func loadAntigravityCache(path string) (agCache, bool) {
	var s agCache
	ok := historyLoad(path, &s, 8<<20) && s.SchemaVersion == 1 &&
		len(s.Rows) <= 20000 && len(s.Sessions) <= agMaxSessions
	return s, ok
}

// ReadAntigravityCache opens only ModelPlan's sanitised cache: no Antigravity file is
// touched, no key is created and no gate is advanced.
func ReadAntigravityCache(cache string, a HistoryAccess, now time.Time) AntigravityResult {
	return readAntigravityCacheInLocation(cache, a, now, time.UTC)
}

func readAntigravityCacheInLocation(cache string, a HistoryAccess, now time.Time, loc *time.Location) AntigravityResult {
	if blocked := historyAdmission(antigravityTool, a); blocked != "" {
		return agBlank(blocked)
	}
	r := agBlank("stale")
	r.Timezone = loc.String()
	labels := agLoadPublishedLabels(cache)
	if cache == "" {
		return r
	}
	if s, ok := loadAntigravityCache(historyPath(cache, antigravityTool, a)); ok && historyCaptureAllowed(antigravityTool, a, s.Admission) {
		cutoff := now.AddDate(0, 0, -35).Format("2006-01-02")
		rows := s.Rows
		if loc != time.UTC && agLocalZone(now, loc) != agLocalZone(now, time.UTC) {
			if s.LocalAsOf == nil || len(s.LocalRows) > 20000 || s.LocalZone != agLocalZone(*s.LocalAsOf, loc) {
				return r
			}
			rows = s.LocalRows
		}
		for _, row := range rows {
			if row.Day >= cutoff {
				row.Model = agSafePublishedModel(row.Model, labels)
				r.Rows = append(r.Rows, row)
			}
		}
		for _, x := range s.Sessions {
			if !x.ObservedAt.Before(now.AddDate(0, 0, -35)) {
				x.Model = agSafePublishedModel(x.Model, labels)
				r.Sessions = append(r.Sessions, x)
			}
		}
		r.Availability, r.Reason, r.ObservedAt, r.FilesRead, r.FilesSkipped = s.Availability, s.Reason, s.ObservedAt, s.FilesRead, s.FilesSkipped
		if r.Availability == "" {
			r.Availability = "stale"
		}
	}
	if r.Rows == nil {
		r.Rows = []HistoryRow{}
	}
	if r.Sessions == nil {
		r.Sessions = []AntigravitySession{}
	}
	if !r.ObservedAt.IsZero() {
		r.Freshness = "fresh"
		if now.Sub(r.ObservedAt) > 24*time.Hour || r.Availability != "ok" {
			r.Freshness = "stale"
		}
	}
	gatePath, _ := historyGatePaths(cache, antigravityTool)
	var g historyGate
	if cache != "" {
		historyLoad(gatePath, &g, 4096)
	}
	r.NextAttemptAt, r.OwnWait = g.Next, g.Own
	r.NextStep = historyNext(antigravityTool, r.Availability)
	return r
}

// refreshAntigravity is the production read: it shares the five-minute attempt floor and
// the 10/20/40/60-minute failure backoff of the other history readers, reads the
// databases below home only after admission, and publishes the sanitised result through
// the live revocation fence. Local only: no network, process or credential.
func refreshAntigravity(ctx context.Context, home, cache string, a HistoryAccess, now time.Time) AntigravityResult {
	if historyAdmission(antigravityTool, a) != "" || cache == "" || ctx.Err() != nil {
		return ReadAntigravityCache(cache, a, now)
	}
	gatePath, lockPath := historyGatePaths(cache, antigravityTool)
	unlock, ok := consent.TryCacheLock(lockPath)
	if !ok {
		return ReadAntigravityCache(cache, a, now)
	}
	defer unlock()
	g := historyGate{SchemaVersion: 1}
	if _, err := os.Lstat(gatePath); err == nil {
		if !historyLoad(gatePath, &g, 4096) || g.SchemaVersion != 1 {
			return ReadAntigravityCache(cache, a, now)
		}
	} else if !os.IsNotExist(err) {
		return ReadAntigravityCache(cache, a, now)
	}
	attemptKey := cache + "/" + antigravityTool
	if g.holds(ctx) {
		if last, ok := historyAttempts.Load(attemptKey); ok && now.Sub(last.(time.Time)) < 5*time.Minute {
			return ReadAntigravityCache(cache, a, now)
		}
		if now.Before(g.Next) || now.Before(g.At.Add(5*time.Minute)) {
			return ReadAntigravityCache(cache, a, now)
		}
	}
	g.At, g.Next, g.Own = now.UTC(), now.Add(5*time.Minute).UTC(), ownRead(ctx)
	if !historySave(gatePath, g) {
		return ReadAntigravityCache(cache, a, now)
	}
	historyAttempts.Store(attemptKey, now)
	a.agLabels = agLoadPublishedLabels(cache)
	res := ReadAntigravityUsage(ctx, antigravityDatabases(home, a.StillValid), a, now)
	if ctx.Err() != nil || res.Availability == "consent_required" || res.Availability == "off" || res.Availability == "privacy_blocked" || res.Availability == "denied" && res.FilesSkipped == 0 {
		return ReadAntigravityCache(cache, a, now)
	}
	if res.Availability == "ok" || res.Availability == "not_detected" {
		g.Failures = 0
	} else {
		g.Failures = min(g.Failures+1, 4)
		wait := time.Duration(10*(1<<(g.Failures-1))) * time.Minute
		if g.Failures == 4 {
			wait = time.Hour
		}
		g.Next = now.Add(wait).UTC()
	}
	stamp := a.Admission
	if stamp == nil {
		state, _ := consent.Current()
		stamp = state.CaptureStamp(consent.ScopeAntigravityLocalHistory)
	}
	s := agCache{SchemaVersion: 1, Admission: stamp, Availability: res.Availability, Reason: res.Reason, ObservedAt: res.ObservedAt, Rows: res.Rows, LocalRows: res.localRows, LocalZone: agLocalZone(now, time.Local), LocalAsOf: &now, Sessions: res.Sessions, FilesRead: res.FilesRead, FilesSkipped: res.FilesSkipped}
	// Retain the established cache byte bound. A large optional projection must
	// never displace the previously supported UTC view.
	if encoded, err := json.Marshal(s); err != nil || len(encoded) > 8<<20 || len(s.LocalRows) > 20000 {
		s.LocalRows, s.LocalZone, s.LocalAsOf = nil, "", nil
	}
	save := func() error {
		if !historySave(historyPath(cache, antigravityTool, a), s) || !historySave(gatePath, g) {
			return errors.New("file_unreadable")
		}
		return nil
	}
	if a.Publish != nil {
		_ = a.Publish(save)
	} else {
		_ = save()
	}
	return ReadAntigravityCache(cache, a, now)
}

func agLocalZone(now time.Time, loc *time.Location) string {
	// The UTC instants of every local day boundary identify the grouping
	// rules for the captured range, including daylight-saving transitions.
	// Compare against the original capture time, so normal clock advancement
	// does not invalidate an otherwise compatible projection.
	hash := sha256.New()
	y, m, d := now.In(loc).Date()
	for back := 36; back >= -1; back-- {
		boundary := time.Date(y, m, d-back, 0, 0, 0, 0, loc).UTC()
		hash.Write([]byte(boundary.Format(time.RFC3339) + "\n"))
	}
	return hex.EncodeToString(hash.Sum(nil))
}
