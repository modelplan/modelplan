// SPDX-License-Identifier: MIT
package localusage

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// Fixtures are handwritten protobuf blobs in fake homes, shaped like ccusage's Antigravity
// test data (parser/test_support.rs): no installed tool, real conversation or account.

type agFix struct {
	modelID                                                        uint64
	input, totalOut, cacheCreate, cacheRead, reasoning, visibleOut uint64
	message, response, provider                                    string
}

func agPutVarint(out []byte, v uint64) []byte {
	for v >= 0x80 {
		out = append(out, byte(v)|0x80)
		v >>= 7
	}
	return append(out, byte(v))
}
func agPutField(out []byte, n uint64, v uint64) []byte {
	return agPutVarint(agPutVarint(out, n<<3), v)
}
func agPutBytes(out []byte, n uint64, b []byte) []byte {
	out = agPutVarint(agPutVarint(out, n<<3|2), uint64(len(b)))
	return append(out, b...)
}
func (u agFix) blob() []byte {
	var o []byte
	if u.modelID != 0 {
		o = agPutField(o, 1, u.modelID)
	}
	for _, f := range [][2]uint64{{2, u.input}, {3, u.totalOut}, {4, u.cacheCreate}, {5, u.cacheRead}, {9, u.reasoning}, {10, u.visibleOut}} {
		if f[1] > 0 {
			o = agPutField(o, f[0], f[1])
		}
	}
	if u.message != "" {
		o = agPutBytes(o, 7, []byte(u.message))
	}
	if u.response != "" {
		o = agPutBytes(o, 11, []byte(u.response))
	}
	if u.provider != "" {
		o = agPutBytes(o, 12, []byte(u.provider))
	}
	return o
}
func agTS(sec, nanos uint64) []byte { return agPutField(agPutField(nil, 1, sec), 2, nanos) }
func agRetry(u agFix) []byte        { return agPutBytes(nil, 2, u.blob()) }

func agGenBlob(model string, usage *agFix, sec uint64, retries []agFix, steps []uint64) []byte {
	var chat []byte
	if usage != nil {
		if usage.modelID != 0 {
			chat = agPutField(chat, 3, usage.modelID)
		}
		chat = agPutBytes(chat, 4, usage.blob())
	}
	if sec != 0 {
		chat = agPutBytes(chat, 9, agPutBytes(nil, 4, agTS(sec, 0)))
	}
	for _, r := range retries {
		chat = agPutBytes(chat, 17, agRetry(r))
	}
	if model != "" {
		chat = agPutBytes(chat, 19, []byte(model))
	}
	root := agPutBytes(nil, 1, chat)
	for _, s := range steps {
		root = agPutField(root, 2, s)
	}
	return root
}

func agStepBlob(model string, usage *agFix, sec uint64) []byte {
	var m []byte
	if sec != 0 {
		m = agPutBytes(m, 8, agTS(sec, 0))
	}
	if usage != nil {
		m = agPutBytes(m, 9, usage.blob())
	}
	if model != "" {
		m = agPutBytes(m, 24, agPutBytes(nil, 12, []byte(model)))
	}
	return m
}

type agDB struct {
	gens  map[int64][]byte
	steps map[int64][]byte
	traj  [][]byte
}

func agWriteDB(t *testing.T, path string, d agDB) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	q := []string{"CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB NOT NULL)"}
	if d.steps != nil {
		q = append(q, "CREATE TABLE steps (idx INTEGER PRIMARY KEY, metadata BLOB)")
	}
	if d.traj != nil {
		q = append(q, "CREATE TABLE trajectory_metadata_blob (data BLOB NOT NULL)")
	}
	for _, s := range q {
		if _, err := db.Exec(s); err != nil {
			t.Fatal(err)
		}
	}
	for i, b := range d.gens {
		if _, err := db.Exec("INSERT INTO gen_metadata VALUES (?, ?)", i, b); err != nil {
			t.Fatal(err)
		}
	}
	for i, b := range d.steps {
		if _, err := db.Exec("INSERT INTO steps VALUES (?, ?)", i, b); err != nil {
			t.Fatal(err)
		}
	}
	for _, b := range d.traj {
		if _, err := db.Exec("INSERT INTO trajectory_metadata_blob VALUES (?)", b); err != nil {
			t.Fatal(err)
		}
	}
}

func agTypeSteps(t *testing.T, path string, compactions ...int64) {
	t.Helper()
	db, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err := db.Exec("ALTER TABLE steps ADD COLUMN step_type INTEGER DEFAULT 15"); err != nil {
		t.Fatal(err)
	}
	for _, idx := range compactions {
		if _, err := db.Exec("UPDATE steps SET step_type = 23 WHERE idx = ?", idx); err != nil {
			t.Fatal(err)
		}
	}
}

func agAccess(t *testing.T) HistoryAccess {
	a := historyTestAccess(t)
	a.CaptureAllowed = func(*consent.CaptureStamp) bool { return true }
	t.Setenv("MODELPLAN_READERS", "")
	t.Setenv("MODELPLAN_HISTORY", "")
	return a
}

func agBase() uint64 { return uint64(testNow.Add(-3 * time.Hour).Unix()) }

func agRead(t *testing.T, a HistoryAccess, dbs ...string) AntigravityResult {
	t.Helper()
	return ReadAntigravityUsage(context.Background(), dbs, a, testNow)
}

func agFindRow(r AntigravityResult, model string) *HistoryRow {
	for i := range r.Rows {
		if r.Rows[i].Model == model {
			return &r.Rows[i]
		}
	}
	return nil
}
func n64(p *int64) int64 {
	if p == nil {
		return -1
	}
	return *p
}

func TestAntigravityLoadsBucketsAndCarriesModelForward(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "session.db")
	first := agFix{input: 400, totalOut: 200, cacheCreate: 30, cacheRead: 500, reasoning: 50, visibleOut: 150, message: "m1", response: "r1", provider: "p1"}
	cont := agFix{input: 300, totalOut: 100, reasoning: 25, visibleOut: 75, message: "m2", response: "r2"}
	agWriteDB(t, path, agDB{gens: map[int64][]byte{
		2: agGenBlob("", &cont, agBase()+1, nil, nil),
		1: agGenBlob("Gemini 3 Pro", &first, agBase(), nil, nil),
	}})
	r := agRead(t, a, path)
	if r.Availability != "ok" || r.FilesRead != 1 || len(r.Rows) != 1 || len(r.Sessions) != 1 {
		t.Fatalf("%+v", r)
	}
	row := agFindRow(r, "gemini-3-pro")
	if row == nil || n64(row.Input) != 700 || n64(row.Output) != 225 || n64(row.CacheWrite) != 30 || n64(row.CacheRead) != 500 || n64(row.Reasoning) != 75 || n64(row.Total) != 700+30+500+300 {
		t.Fatalf("%+v", r.Rows)
	}
	if s := r.Sessions[0]; len(s.SessionRef) != 64 || s.Model != "gemini-3-pro" || !s.FirstAt.Before(s.ObservedAt) || n64(s.Input) != 700 {
		t.Fatalf("%+v", s)
	}
}

func TestAntigravityModelIDIsNotInputAndNamesAreProviderNames(t *testing.T) {
	a := agAccess(t)
	home := os.Getenv("HOME")
	path := filepath.Join(home, ".gemini", "antigravity-cli", "conversations", "ids.db")
	agWriteDB(t, path, agDB{gens: map[int64][]byte{
		1: agGenBlob("", &agFix{modelID: 246, input: 4, totalOut: 2, message: "a"}, agBase(), nil, nil),
		2: agGenBlob("", &agFix{modelID: 1318, input: 5, message: "b"}, agBase()+1, nil, nil),
		3: agGenBlob("", &agFix{modelID: 77, input: 6, message: "c"}, agBase()+2, nil, nil),
		4: agGenBlob("Gemini 3.7 Flash (High)", &agFix{input: 7, message: "d"}, agBase()+3, nil, nil),
		5: agGenBlob("/Users/someone/private path", &agFix{input: 8, message: "e"}, agBase()+4, nil, nil),
		6: agGenBlob("unknown", &agFix{input: 9, message: "f"}, agBase()+5, nil, nil),
	}})
	r := agRead(t, a, path)
	for model, input := range map[string]int64{"gemini-2.5-pro": 4, "gemini-3.8-flash-high": 11, "gemini-3.7-flash-high": 7, agDefaultModel: 8 + 9} {
		if row := agFindRow(r, model); row == nil || n64(row.Input) != input {
			t.Fatalf("%s: %+v", model, r.Rows)
		}
	}
	for _, row := range r.Rows {
		if row.Model == "" || strings.EqualFold(row.Model, "unknown") || strings.ContainsAny(row.Model, "/ \\") {
			t.Fatalf("unsafe or unknown model %q", row.Model)
		}
	}
}

func TestAntigravityStepIndexDedupesUnkeyedMirrorUsage(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "mirror.db")
	// The step row and the generation that lists it as step 7 carry the same unkeyed usage.
	u := agFix{input: 90, totalOut: 10, visibleOut: 10}
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &u, agBase(), nil, []uint64{7})},
		steps: map[int64][]byte{7: agStepBlob("Gemini 3 Pro", &u, agBase())},
	})
	for _, typed := range []bool{false, true} {
		if typed {
			agTypeSteps(t, path)
		}
		r := agRead(t, a, path)
		if row := agFindRow(r, "gemini-3-pro"); row == nil || n64(row.Input) != 90 || n64(row.Output) != 10 {
			t.Fatalf("typed %t, mirror counted twice: %+v", typed, r.Rows)
		}
	}
	// Unrelated generations without step indices are separate calls and both count.
	agWriteDB(t, filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "two.db"), agDB{
		gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &u, agBase(), nil, nil), 2: agGenBlob("", &u, agBase()+1, nil, nil)},
	})
	r := agRead(t, a, filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "two.db"))
	if row := agFindRow(r, "gemini-3-pro"); row == nil || n64(row.Input) != 180 {
		t.Fatalf("distinct calls merged: %+v", r.Rows)
	}
}

func TestAntigravityLinkedStepsKeepTheirGenerationAcrossModels(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "linked.db")
	pro := agFix{input: 100, totalOut: 10, response: "pro"}
	flash := agFix{input: 200, totalOut: 20, response: "flash"}
	// The steps name no model. Their own counters and retry must not show.
	agWriteDB(t, path, agDB{
		gens: map[int64][]byte{
			1: agGenBlob("Gemini 2.5 Pro", &pro, agBase(), nil, []uint64{7}),
			2: agGenBlob("Gemini 2.5 Flash", &flash, agBase()+1, nil, []uint64{8}),
		},
		steps: map[int64][]byte{
			7: agPutBytes(agStepBlob("", &agFix{input: 90, totalOut: 30}, agBase()), 28, agRetry(agFix{input: 3})),
			8: agStepBlob("", &agFix{input: 200, totalOut: 20}, agBase()+1),
		},
	})
	agTypeSteps(t, path)
	r := agRead(t, a, path)
	if len(r.Rows) != 2 {
		t.Fatalf("want one row per generation, got %+v", r.Rows)
	}
	for _, want := range []struct {
		model         string
		input, output int64
	}{{"gemini-2.5-pro", 100, 10}, {"gemini-2.5-flash", 200, 20}} {
		row := agFindRow(r, want.model)
		if row == nil || n64(row.Input) != want.input || n64(row.Output) != want.output {
			t.Fatalf("want %d input and %d output for %s, got %+v", want.input, want.output, want.model, r.Rows)
		}
	}
}

func TestAntigravityLegacyLinkedStepKeepsUncoveredRetry(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "legacy.db")
	answer := agFix{input: 100}
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{7})},
		steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &answer, agBase()), 28, agRetry(agFix{input: 5}))},
	})
	r := agRead(t, a, path)
	if got := agInput(r.HistoryResult); r.Availability != "ok" || got != 105 {
		t.Fatalf("want 105 input, got %d with availability %q", got, r.Availability)
	}
}

func TestAntigravityRetryMirrorDroppedDistinctRetryKept(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "retry.db")
	primary := agFix{input: 100, totalOut: 20, visibleOut: 20, response: "resp-a"}
	distinct := agFix{input: 60, totalOut: 5, visibleOut: 5, response: "resp-b"}
	agWriteDB(t, path, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &primary, agBase(), []agFix{primary, distinct}, nil)}})
	r := agRead(t, a, path)
	if row := agFindRow(r, "gemini-3-pro"); row == nil || n64(row.Input) != 160 || n64(row.Output) != 25 {
		t.Fatalf("%+v", r.Rows)
	}
}

func TestAntigravityUnlinkedStepResponses(t *testing.T) {
	a := agAccess(t)
	for _, tc := range []struct {
		name                 string
		generation, step     agFix
		retries, stepRetries []agFix
		input                int64
		availability         string
	}{
		{"distinct", agFix{input: 100, response: "a"}, agFix{input: 100, response: "b"}, nil, nil, 200, "ok"},
		{"same", agFix{input: 100, response: "a"}, agFix{input: 100, response: "a"}, nil, nil, 100, "ok"},
		{"unkeyed", agFix{input: 100}, agFix{input: 100}, nil, nil, 100, "partial"},
		{"missing generation ID", agFix{input: 100}, agFix{input: 100, response: "b"}, nil, nil, 100, "partial"},
		{"matches retry", agFix{input: 100, response: "a"}, agFix{input: 100, response: "b"},
			[]agFix{{input: 100, response: "b"}}, nil, 200, "ok"},
		{"unkeyed retry", agFix{input: 100, response: "a"}, agFix{input: 100, response: "b"},
			[]agFix{{input: 5}}, nil, 105, "partial"},
		{"distinct step retry", agFix{input: 100, response: "a"}, agFix{input: 100, response: "a"},
			nil, []agFix{{input: 5, response: "b"}}, 105, "ok"},
		// Synthetic case. ccusage fa4fdc22 loader/tests.rs shows primary
		// mirrors, but no unlinked pair with primary and retry swapped.
		{"reversed", agFix{input: 100}, agFix{input: 5}, []agFix{{input: 5}}, []agFix{{input: 100}}, 105, "partial"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			blob := agStepBlob("", &tc.step, 0)
			for _, retry := range tc.stepRetries {
				blob = agPutBytes(blob, 28, agRetry(retry))
			}
			agWriteDB(t, path, agDB{
				gens:  map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &tc.generation, agBase(), tc.retries, nil)},
				steps: map[int64][]byte{7: blob},
				traj:  [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))},
			})
			for _, typed := range []bool{false, true} {
				if typed {
					agTypeSteps(t, path)
				}
				r := agRead(t, a, path)
				if r.Availability != tc.availability || len(r.Rows) != 1 || n64(r.Rows[0].Input) != tc.input {
					t.Fatalf("typed %t: want %d input and %s, got %+v", typed, tc.input, tc.availability, r)
				}
			}
		})
	}
}

// Each example has attempts that carry no model name. Matching then ignores models for the whole
// group, so the total is what the reader counted before it compared models. With the same attempts
// named, every call counts once under its own model.
func TestAntigravityNamelessGroupsMatchWithoutModels(t *testing.T) {
	a := agAccess(t)
	const pro, flash = 246, 312
	use := func(model, input uint64) *agFix { return &agFix{modelID: model, input: input} }
	gen := func(u *agFix, retries ...agFix) []byte { return agGenBlob("", u, agBase(), retries, nil) }
	step := func(u *agFix, retries ...agFix) []byte {
		b := agStepBlob("", u, agBase())
		for _, r := range retries {
			b = agPutBytes(b, 28, agRetry(r))
		}
		return b
	}
	reply := func(model, input uint64) *agFix { return &agFix{modelID: model, input: input, response: "X"} }
	for _, tc := range []struct {
		name  string
		model uint64                                // names the attempts that have none
		db    func(m uint64) (gens, steps [][]byte) // m is 0 or model
		total int64                                 // without names
		named map[string]int64
	}{
		{"nameless step before a named one", flash, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{gen(use(pro, 100)), gen(use(flash, 100))}, [][]byte{step(use(m, 100)), step(use(pro, 100))}
		}, 200, map[string]int64{"gemini-2.5-pro": 100, "gemini-2.5-flash": 100}},
		{"retry with its own enum", flash, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{agGenBlob("Gemini 2.5 Pro", &agFix{input: 10}, agBase(), []agFix{*use(flash, 100)}, nil)}, [][]byte{step(use(m, 100))}
		}, 110, map[string]int64{"gemini-2.5-pro": 10, "gemini-2.5-flash": 100}},
		{"nameless generation beside one with a response", flash, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{gen(use(m, 100)), gen(reply(pro, 100))}, [][]byte{step(use(pro, 100)), step(use(flash, 100))}
		}, 200, map[string]int64{"gemini-2.5-pro": 100, "gemini-2.5-flash": 100}},
		{"nameless retry before a named step", flash, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{gen(use(pro, 100)), gen(use(flash, 100))}, [][]byte{step(use(pro, 10), *use(m, 100)), step(use(pro, 100))}
		}, 210, map[string]int64{"gemini-2.5-pro": 110, "gemini-2.5-flash": 100}},
		{"nameless primary with two equal retries", pro, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{gen(use(pro, 10), *use(flash, 100))}, [][]byte{step(use(m, 10), *use(flash, 100), *use(m, 100))}
		}, 210, map[string]int64{"gemini-2.5-pro": 110, "gemini-2.5-flash": 100}},
		{"retry that shares the response of a nameless primary", pro, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{gen(use(pro, 10))}, [][]byte{step(reply(m, 10), *reply(m, 5))}
		}, 10, map[string]int64{"gemini-2.5-pro": 10}},
		{"nameless retry before a covered one", pro, func(m uint64) ([][]byte, [][]byte) {
			return [][]byte{gen(use(pro, 10), *use(flash, 100))}, [][]byte{step(use(pro, 10), *use(m, 100), *use(flash, 100))}
		}, 210, map[string]int64{"gemini-2.5-pro": 110, "gemini-2.5-flash": 100}},
	} {
		read := func(m uint64) AntigravityResult {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", fmt.Sprintf("%s-%d.db", tc.name, m))
			d := agDB{gens: map[int64][]byte{}, steps: map[int64][]byte{}}
			gens, steps := tc.db(m)
			for i, b := range gens {
				d.gens[int64(i+1)] = b
			}
			for i, b := range steps {
				d.steps[int64(i+7)] = b
			}
			agWriteDB(t, path, d)
			return agRead(t, a, path)
		}
		t.Run(tc.name+"/nameless", func(t *testing.T) {
			if r := read(0); agInput(r.HistoryResult) != tc.total {
				t.Fatalf("want %d input tokens, got %+v", tc.total, r.Rows)
			}
		})
		t.Run(tc.name+"/named", func(t *testing.T) {
			r := read(tc.model)
			got := map[string]int64{}
			for _, row := range r.Rows {
				got[row.Model] += n64(row.Input)
			}
			if !maps.Equal(got, tc.named) {
				t.Fatalf("want %v, got %v", tc.named, got)
			}
		})
	}
}

func TestAntigravityRetryMirrorUsesAttemptModel(t *testing.T) {
	a := agAccess(t)
	for i, stepModel := range []string{"", "Gemini 2.5 Pro"} {
		path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", fmt.Sprintf("flash-retry-%d.db", i))
		retry := agFix{modelID: 312, input: 60, totalOut: 5}
		agWriteDB(t, path, agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100}, agBase(), []agFix{retry}, nil)},
			steps: map[int64][]byte{7: agStepBlob(stepModel, &retry, agBase())},
		})
		r := agRead(t, a, path)
		pro, flash := agFindRow(r, "gemini-2.5-pro"), agFindRow(r, "gemini-2.5-flash")
		if len(r.Rows) != 2 || pro == nil || n64(pro.Input) != 100 || flash == nil || n64(flash.Input) != 60 || n64(flash.Output) != 5 {
			t.Fatalf("step model %q: want one Pro call and one Flash retry, got %d total input: %+v", stepModel, agInput(r.HistoryResult), r.Rows)
		}
	}
}

func TestAntigravitySameCountersDifferentModels(t *testing.T) {
	a := agAccess(t)
	for i, tc := range []struct {
		gen, step string
		want      int
	}{
		{"Gemini 3 Pro", "Gemini 3 Flash", 2},
		{"Gemini 3 Pro", "Gemini 3 Pro", 1},
		{"Gemini 3 Pro", "", 1},
		{"", "Gemini 3 Pro", 1},
	} {
		t.Run(tc.gen+"/"+tc.step, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", fmt.Sprintf("models-%d.db", i))
			usage := &agFix{input: 100, totalOut: 20}
			agWriteDB(t, path, agDB{
				gens:  map[int64][]byte{1: agGenBlob(tc.gen, usage, agBase(), nil, nil)},
				steps: map[int64][]byte{7: agStepBlob(tc.step, usage, agBase())},
			})
			r := agRead(t, a, path)
			pro := agFindRow(r, "gemini-3-pro")
			if len(r.Rows) != tc.want || pro == nil || n64(pro.Input) != 100 {
				t.Fatalf("got %+v, want %d model rows including one Pro call", r.Rows, tc.want)
			}
			if tc.want == 2 {
				flash := agFindRow(r, "gemini-3.6-flash")
				if flash == nil || n64(flash.Input) != 100 {
					t.Fatalf("missing Flash call: %+v", r.Rows)
				}
			}
		})
	}
}

// The two other fallbacks compare known models too: a generation without a time, and one listed for
// a step that is not there.
func TestAntigravityOtherFallbacksCompareKnownModels(t *testing.T) {
	a := agAccess(t)
	for _, tc := range []struct {
		name   string
		genSec uint64
		listed []uint64
		step   uint64
		want   int64
	}{
		{"undated-other-model", 0, nil, 312, 200},
		{"undated-same-model", 0, nil, 246, 100},
		{"undated-nameless", 0, nil, 0, 100},
		{"listed-other-model", agBase(), []uint64{9}, 312, 200},
		{"listed-same-model", agBase(), []uint64{9}, 246, 100},
		{"listed-nameless", agBase(), []uint64{9}, 0, 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			agWriteDB(t, path, agDB{
				gens:  map[int64][]byte{1: agGenBlob("", &agFix{modelID: 246, input: 100}, tc.genSec, nil, tc.listed)},
				steps: map[int64][]byte{7: agStepBlob("", &agFix{modelID: tc.step, input: 100}, agBase())},
				traj:  [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))},
			})
			if r := agRead(t, a, path); agInput(r.HistoryResult) != tc.want {
				t.Fatalf("want %d input tokens, got %+v", tc.want, r.Rows)
			}
		})
	}
}

func TestAntigravityLegacyUnlinkedMirrorMerges(t *testing.T) {
	a := agAccess(t)
	for _, tc := range []struct {
		name string
		step agFix
	}{
		{"cache read", agFix{input: 100, response: "a", cacheRead: 50}},
		{"identity bridge", agFix{input: 100, response: "a", message: "alias", cacheRead: 50}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			gens := map[int64][]byte{
				1: agGenBlob("Gemini 3 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, nil),
			}
			if tc.step.message != "" {
				// Only the step ties this generation's message ID to response a.
				gens[2] = agGenBlob("Gemini 3 Pro", &agFix{input: 100, message: "alias"}, agBase(), nil, nil)
			}
			agWriteDB(t, path, agDB{
				gens:  gens,
				steps: map[int64][]byte{7: agStepBlob("", &tc.step, 0)},
			})
			r := agRead(t, a, path)
			row := agFindRow(r, "gemini-3-pro")
			if r.Availability != "ok" || len(r.Rows) != 1 || row == nil {
				t.Fatalf("expected one complete row, got %s and %d rows", r.Availability, len(r.Rows))
			}
			if n64(row.Input) != 100 || n64(row.CacheRead) != 50 {
				t.Fatalf("want 100 input and 50 cache read, got %d and %d", n64(row.Input), n64(row.CacheRead))
			}
		})
	}
}

func TestAntigravityStepsStayOutBesideGenerations(t *testing.T) {
	a := agAccess(t)
	answer := agFix{input: 100}
	for _, tc := range []struct {
		name string
		db   agDB
		want int64
	}{
		// The step repeats only the second of the answer's two retries.
		{"retry subset", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &answer, agBase(), []agFix{{input: 3}, {input: 5}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &answer, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 108},
		{"generation without usage", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 3 Pro", nil, agBase(), nil, nil)},
			steps: map[int64][]byte{7: agStepBlob("Gemini 3 Pro", &answer, agBase())},
		}, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			agWriteDB(t, path, tc.db)
			agTypeSteps(t, path)
			r := agRead(t, a, path)
			var got int64
			for _, row := range r.Rows {
				got += n64(row.Input)
			}
			if r.FilesRead != 1 || got != tc.want {
				t.Fatalf("want %d input, got %d in %+v", tc.want, got, r.Rows)
			}
		})
	}
}

func TestAntigravityStepsBesideGenerations(t *testing.T) {
	a := agAccess(t)
	answer := agFix{input: 100}
	mirror := agStepBlob("", &agFix{modelID: 246, input: 100}, agBase())
	mirror = agPutBytes(mirror, 28, agRetry(agFix{input: 5}))
	mirror = agPutBytes(mirror, 28, agRetry(agFix{input: 2}))
	for _, tc := range []struct {
		name string
		db   agDB
		want int64
	}{
		// The step repeats only the second of the answer's two retries.
		{"retry subset", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &answer, agBase(), []agFix{{input: 3}, {input: 5}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &answer, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 108},
		{"generation without usage", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 3 Pro", nil, agBase(), nil, []uint64{7})},
			steps: map[int64][]byte{7: agStepBlob("Gemini 3 Pro", &answer, agBase())},
		}, 100},
		{"mixed steps and retries", agDB{
			gens: map[int64][]byte{
				1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), []agFix{{input: 3}, {input: 5}}, nil),
			},
			steps: map[int64][]byte{
				7: mirror,
				8: agPutBytes(agStepBlob("Gemini 3 Pro", &agFix{input: 10}, agBase()+1), 28, agRetry(agFix{input: 3})),
			},
		}, 123},
		{"distinct responses", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, nil)},
			steps: map[int64][]byte{7: agStepBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "b"}, agBase())},
		}, 200},
		{"shared response and distinct retries", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(),
				[]agFix{{input: 3, response: "b"}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &agFix{input: 100, response: "a"}, agBase()), 28,
				agRetry(agFix{input: 3, response: "c"}))},
		}, 106},
		// A generation and its step that share an identity merge: the larger counter wins.
		{"larger linked step", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{7})},
			steps: map[int64][]byte{7: agStepBlob("", &agFix{input: 150}, agBase())},
		}, 150},
		{"larger linked response", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, []uint64{7})},
			steps: map[int64][]byte{7: agStepBlob("", &agFix{input: 150, response: "a"}, agBase())},
		}, 150},
		{"larger unlinked response", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, nil)},
			steps: map[int64][]byte{7: agStepBlob("", &agFix{input: 150, response: "a"}, agBase())},
		}, 150},
		{"larger retry response", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(),
				[]agFix{{input: 3, response: "c"}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &agFix{input: 100, response: "a"}, agBase()), 28,
				agRetry(agFix{input: 5, response: "c"}))},
		}, 105},
		// A generation without primary usage still covers the retries it kept.
		{"linked retry without primary", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", nil, agBase(), []agFix{{input: 5}}, []uint64{7})},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", nil, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 5},
		{"linked retry beside the step's own answer", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", nil, agBase(), []agFix{{input: 5}}, []uint64{7})},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &answer, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 105},
		{"linked retry kept as the step's primary", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", nil, agBase(), []agFix{{input: 5}}, []uint64{7})},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &agFix{input: 5}, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 5},
		{"unlinked retry without primary", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", nil, agBase(), []agFix{{input: 5}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", nil, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 5},
		{"unlinked retry kept as the step's primary", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", nil, agBase(), []agFix{{input: 5}}, nil)},
			steps: map[int64][]byte{7: agStepBlob("", &agFix{input: 5}, agBase())},
		}, 5},
		{"unlinked retry of an answered generation", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), []agFix{{input: 5}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", nil, agBase()), 28, agRetry(agFix{input: 5}))},
		}, 105},
		{"unlinked retry and answer swapped in the step", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), []agFix{{input: 5}}, nil)},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &agFix{input: 5}, agBase()), 28, agRetry(answer))},
		}, 105},
		// A retry with an ID that no generation has is a call of its own, linked or not.
		{"linked retry with its own response", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, []uint64{7})},
			steps: map[int64][]byte{7: agPutBytes(agStepBlob("", &agFix{input: 100, response: "a"}, agBase()), 28,
				agRetry(agFix{input: 3, response: "c"}))},
		}, 103},
		// The step's own primary is covered, and so is its repeat under the same ID.
		{"repeated covered response", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{7})},
			steps: map[int64][]byte{7: agPutBytes(agPutBytes(agStepBlob("", &agFix{input: 100, response: "b"}, agBase()), 28,
				agRetry(agFix{input: 100, response: "b"})), 28, agRetry(agFix{input: 100, response: "b"}))},
		}, 100},
		{"different listed step", agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{7: agStepBlob("", &answer, agBase())},
		}, 100},
		// The unkeyed step mirrors the listed answer. A different message ID
		// proves a second call even at the same instant with identical counters.
		{"listed mirror beside another message", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, message: "a"}, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{
				7: agStepBlob("", &answer, agBase()),
				8: agStepBlob("", &agFix{input: 100, message: "b"}, agBase()),
			},
		}, 200},
		{"different listed step with distinct calls", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{
				7:  agStepBlob("", &answer, agBase()),
				8:  agStepBlob("", &agFix{input: 100, response: "b"}, agBase()),
				10: agStepBlob("", &answer, agBase()+1),
			},
		}, 300},
		{"one listed generation covers only one unlinked step", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{
				7: agStepBlob("", &answer, agBase()),
				8: agStepBlob("", &answer, agBase()),
			},
		}, 200},
		{"listed mirror already counted", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{
				7: agStepBlob("", &answer, agBase()),
				9: agStepBlob("", &answer, agBase()),
			},
		}, 200},
		{"listed retry already counted", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{
				7: agStepBlob("", &answer, agBase()),
				9: agPutBytes(agStepBlob("", nil, agBase()), 28, agRetry(answer)),
			},
		}, 200},
		{"listed retry of another call", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, []uint64{9})},
			steps: map[int64][]byte{
				7: agStepBlob("", &answer, agBase()),
				9: agPutBytes(agStepBlob("", nil, agBase()), 28, agRetry(agFix{input: 40, response: "b"})),
			},
		}, 140},
		{"one generation covers one step", agDB{
			gens: map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &answer, agBase(), nil, nil)},
			steps: map[int64][]byte{
				7: agStepBlob("", &agFix{modelID: 246, input: 100}, agBase()),
				8: agStepBlob("", &agFix{modelID: 246, input: 100}, agBase()),
			},
		}, 200},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			agWriteDB(t, path, tc.db)
			for _, typed := range []bool{false, true} {
				if typed {
					agTypeSteps(t, path)
				}
				r := agRead(t, a, path)
				if got := agInput(r.HistoryResult); r.Availability != "ok" || got != tc.want {
					t.Errorf("typed %t, want %d input, got %d in %+v", typed, tc.want, got, r.Rows)
				}
			}
		})
	}
}

func TestAntigravityIdentityMatchKeepsTheModel(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "named.db")
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("", &agFix{input: 100, response: "a"}, agBase(), nil, nil)},
		steps: map[int64][]byte{7: agStepBlob("Gemini 2.5 Pro", &agFix{input: 150, response: "a"}, agBase())},
	})
	for _, typed := range []bool{false, true} {
		if typed {
			agTypeSteps(t, path)
		}
		r := agRead(t, a, path)
		if row := agFindRow(r, "gemini-2.5-pro"); row == nil || n64(row.Input) != 150 || len(r.Rows) != 1 {
			t.Errorf("typed %t, want 150 input for Gemini 2.5 Pro, got %+v", typed, r.Rows)
		}
	}
}

func TestAntigravityCounterMatchKeepsLegacyStepModel(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "legacy.db")
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("", &agFix{input: 100}, agBase(), nil, nil)},
		steps: map[int64][]byte{7: agStepBlob("", &agFix{modelID: 246, input: 100}, agBase())},
	})
	r := agRead(t, a, path)
	if row := agFindRow(r, "gemini-2.5-pro"); r.Availability != "ok" || len(r.Rows) != 1 || row == nil || n64(row.Input) != 100 {
		t.Fatalf("want one 100-input Gemini 2.5 Pro call, got %+v", r.Rows)
	}
}

func TestAntigravityMessageMirrorKeepsCounterMaxima(t *testing.T) {
	a := agAccess(t)
	for _, ts := range []uint64{agBase(), 0} {
		path := filepath.Join(t.TempDir(), "message.db")
		gen := agFix{message: "m", input: 100, cacheCreate: 7, cacheRead: 20, totalOut: 12, reasoning: 2}
		step := agFix{message: "m", input: 90, cacheCreate: 3, cacheRead: 50, totalOut: 11, reasoning: 5}
		agWriteDB(t, path, agDB{
			gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &gen, agBase(), nil, nil)},
			steps: map[int64][]byte{7: agStepBlob("", &step, ts)},
		})
		for _, typed := range []bool{false, true} {
			if typed {
				agTypeSteps(t, path)
			}
			r := agRead(t, a, path)
			row := agFindRow(r, "gemini-2.5-pro")
			if r.Availability != "ok" || len(r.Rows) != 1 || row == nil ||
				n64(row.Input) != 100 || n64(row.CacheWrite) != 7 || n64(row.CacheRead) != 50 ||
				n64(row.Output) != 10 || n64(row.Reasoning) != 5 || n64(row.Total) != 172 {
				t.Errorf("timestamp %d typed %t: got %s %+v", ts, typed, r.Availability, r.Rows)
			}
		}
	}
}

// A typed database merges an undated response mirror too: one call, both counter maxima.
func TestAntigravityUndatedResponseMirrorKeepsTheLargerCounters(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "larger.db")
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &agFix{input: 100, response: "a"}, agBase(), nil, nil)},
		steps: map[int64][]byte{7: agStepBlob("", &agFix{input: 150, cacheRead: 50, response: "a"}, 0)},
	})
	for _, typed := range []bool{false, true} {
		if typed {
			agTypeSteps(t, path)
		}
		r := agRead(t, a, path)
		if row := agFindRow(r, "gemini-2.5-pro"); r.Availability != "ok" || len(r.Rows) != 1 || row == nil || n64(row.Input) != 150 || n64(row.CacheRead) != 50 {
			t.Errorf("typed %t, want one call with 150 input and 50 cache read, got %s %+v", typed, r.Availability, r.Rows)
		}
	}
}

// The linked two-model conversation with an undated, nameless mirror of the first answer: a
// typed step borrows no later model, so each generation keeps its own total.
func TestAntigravityUndatedMirrorKeepsItsGenerationsModel(t *testing.T) {
	a := agAccess(t)
	for _, tc := range []struct {
		name, response string
		step           int64
	}{
		{"unlisted response", "pro", 9},
		{"listed response", "pro", 7},
		{"listed without ID", "", 7},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			pro := agFix{input: 100, response: tc.response}
			flash := agFix{input: 200, response: "flash"}
			agWriteDB(t, path, agDB{
				gens: map[int64][]byte{
					1: agGenBlob("Gemini 2.5 Pro", &pro, agBase(), nil, []uint64{7}),
					2: agGenBlob("Gemini 2.5 Flash", &flash, agBase()+1, nil, []uint64{8}),
				},
				steps: map[int64][]byte{tc.step: agStepBlob("", &pro, 0)},
			})
			agTypeSteps(t, path)
			r := agRead(t, a, path)
			first, second := agFindRow(r, "gemini-2.5-pro"), agFindRow(r, "gemini-2.5-flash")
			if r.Availability != "ok" || len(r.Rows) != 2 || first == nil || second == nil || n64(first.Input) != 100 || n64(second.Input) != 200 {
				t.Fatalf("want 100 Pro and 200 Flash input, got %s %+v", r.Availability, r.Rows)
			}
		})
	}
}

// One table names every event: both step schemas, each with and without a step time. A cell
// lists input tokens by model, cache reads after a plus, and "partial" for a partial read.
func TestAntigravityStepModelNames(t *testing.T) {
	a := agAccess(t)
	const pro, flash = "gemini-2.5-pro", "gemini-2.5-flash"
	gen := func(model string, usage *agFix, steps []uint64, retries ...agFix) []byte {
		return agGenBlob(model, usage, agBase(), retries, steps)
	}
	keyed := func(input uint64, id string) *agFix { return &agFix{input: input, response: id} }
	plain := agFix{input: 100}
	two := func(response string, steps ...uint64) map[int64][]byte {
		return map[int64][]byte{
			1: gen("Gemini 2.5 Pro", keyed(100, response), steps),
			2: gen("Gemini 2.5 Flash", keyed(200, "flash"), []uint64{8}),
		}
	}
	one := func(usage *agFix, steps ...uint64) map[int64][]byte {
		return map[int64][]byte{1: gen("Gemini 2.5 Pro", usage, steps)}
	}
	all := func(cell string) [4]string { return [4]string{cell, cell, cell, cell} }
	for _, tc := range []struct {
		name       string
		gens       map[int64][]byte
		idx        int64
		step       agFix
		retries    []agFix
		compaction bool
		next       *agFix // a second step, at idx+1
		// legacy dated, legacy undated, typed dated, typed undated
		want [4]string
	}{
		{"D listed response", two("pro", 7), 7, *keyed(100, "pro"), nil, false, nil, all(flash + "=200 " + pro + "=100")},
		{"D listed without ID", two("", 7), 7, plain, nil, false, nil, all(flash + "=200 " + pro + "=100")},
		{"D unlisted response", two("pro", 7), 9, *keyed(100, "pro"), nil, false, nil, all(flash + "=200 " + pro + "=100")},
		// The first step reaches the generation only through the second one's two IDs.
		{"D mirror of a mirror", two("pro", 7), 9, agFix{input: 100, provider: "p"}, nil, false,
			&agFix{input: 100, response: "pro", provider: "p"},
			[4]string{flash + "=200 " + pro + "=100", flash + "=200 " + pro + "=100 partial",
				flash + "=200 " + pro + "=100", flash + "=200 " + pro + "=100 partial"}},
		// The first generation has no name, and none comes before it: its mirror gives it none.
		{"mirror of a nameless generation", map[int64][]byte{
			1: gen("", keyed(100, "a"), []uint64{7}),
			2: gen("Gemini 2.5 Flash", keyed(200, "b"), []uint64{8}),
		}, 9, *keyed(100, "a"), nil, false, nil, all(agDefaultModel + "=100 " + flash + "=200")},
		{"E listed distinct retry", one(keyed(100, "a"), 7), 7, *keyed(100, "a"), []agFix{*keyed(3, "c")}, false, nil, all(pro + "=103")},
		{"listed by two models", map[int64][]byte{
			1: gen("Gemini 2.5 Pro", keyed(100, "a"), []uint64{7}),
			2: gen("Gemini 2.5 Flash", keyed(200, "b"), []uint64{7}),
		}, 7, *keyed(100, "a"), []agFix{*keyed(3, "c")}, false, nil, all(agDefaultModel + "=3 " + flash + "=200 " + pro + "=100")},
		{"105 linked retry", one(&plain, 7), 7, plain, []agFix{{input: 5}}, false, nil,
			[4]string{pro + "=105", pro + "=105", pro + "=100", pro + "=100"}},
		{"108 retry beside a listed generation", map[int64][]byte{
			1: gen("Gemini 2.5 Pro", &plain, nil, agFix{input: 5}),
			2: gen("Gemini 2.5 Pro", nil, []uint64{7}, agFix{input: 3}),
		}, 7, plain, []agFix{{input: 5}}, false, nil,
			[4]string{pro + "=108", pro + "=108 partial", pro + "=108", pro + "=108 partial"}},
		{"150 and 50 cache read", one(keyed(100, "a")), 7, agFix{input: 150, cacheRead: 50, response: "a"}, nil, false, nil, all(pro + "=150+50")},
		{"distinct ID", one(keyed(100, "a")), 7, *keyed(100, "b"), nil, false, nil, all(pro + "=200")},
		{"without ID", one(&plain), 7, plain, nil, false, nil,
			[4]string{pro + "=100", pro + "=100 partial", pro + "=100", pro + "=100 partial"}},
		// Without step_type the step is an ordinary one, and an undated one proves no second call.
		{"44 compaction", map[int64][]byte{1: gen("", &agFix{modelID: 246, input: 4}, nil)}, 7, agFix{modelID: 246, input: 40}, nil, true, nil,
			[4]string{pro + "=44", pro + "=4 partial", pro + "=44", pro + "=44"}},
	} {
		for i, cell := range []string{"legacy dated", "legacy undated", "typed dated", "typed undated"} {
			t.Run(tc.name+" "+cell, func(t *testing.T) {
				path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+" "+cell+".db")
				sec := agBase()
				if i%2 == 1 {
					sec = 0
				}
				step := agStepBlob("", &tc.step, sec)
				for _, r := range tc.retries {
					step = agPutBytes(step, 28, agRetry(r))
				}
				steps := map[int64][]byte{tc.idx: step}
				if tc.next != nil {
					steps[tc.idx+1] = agStepBlob("", tc.next, sec)
				}
				agWriteDB(t, path, agDB{gens: tc.gens, steps: steps,
					traj: [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))}})
				if i >= 2 {
					var compactions []int64
					if tc.compaction {
						compactions = []int64{tc.idx}
					}
					agTypeSteps(t, path, compactions...)
				}
				r := agRead(t, a, path)
				var got []string
				for _, row := range r.Rows {
					part := row.Model + "=" + fmt.Sprint(n64(row.Input))
					if cached := n64(row.CacheRead); cached > 0 {
						part += "+" + fmt.Sprint(cached)
					}
					got = append(got, part)
				}
				slices.Sort(got)
				if r.Availability == "partial" {
					got = append(got, "partial")
				}
				if text := strings.Join(got, " "); text != tc.want[i] || (r.Availability != "ok" && r.Availability != "partial") {
					t.Errorf("want %q, got %q (%s)", tc.want[i], text, r.Availability)
				}
			})
		}
	}
}

func TestAntigravityUnlinkedMirrorWithoutTimestampIsPartial(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "undated.db")
	u := agFix{input: 100}
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &u, agBase(), nil, nil)},
		steps: map[int64][]byte{7: agStepBlob("", &u, 0)},
		traj:  [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))},
	})
	agTypeSteps(t, path)
	r := agRead(t, a, path)
	if got := agInput(r.HistoryResult); r.Availability != "partial" || got != 100 {
		t.Fatalf("want partial with 100 input, got %s with %d", r.Availability, got)
	}
}

// An undated step primary that may mirror a generation is left out alone: each retry is judged
// by its own identity and counters.
func TestAntigravityRetriesBesideAnAmbiguousPrimary(t *testing.T) {
	a := agAccess(t)
	u := agFix{input: 100}
	step := func(retry agFix) map[int64][]byte {
		return map[int64][]byte{7: agPutBytes(agStepBlob("", &u, 0), 28, agRetry(retry))}
	}
	gen := func(retries ...agFix) []byte { return agGenBlob("Gemini 2.5 Pro", &u, agBase(), retries, nil) }
	for _, tc := range []struct {
		name  string
		gens  map[int64][]byte
		steps map[int64][]byte
		want  int64
	}{
		{"distinct response", map[int64][]byte{1: gen()}, step(agFix{input: 5, response: "c"}), 105},
		{"distinct without ID", map[int64][]byte{1: gen()}, step(agFix{input: 5}), 105},
		{"recorded without ID", map[int64][]byte{1: gen(agFix{input: 5})}, step(agFix{input: 5}), 105},
		{"recorded response", map[int64][]byte{1: gen(agFix{input: 5, response: "c"})}, step(agFix{input: 5, response: "c"}), 105},
		{"recorded beside a listed generation", map[int64][]byte{
			1: gen(agFix{input: 5}),
			2: agGenBlob("Gemini 2.5 Pro", nil, agBase(), []agFix{{input: 3}}, []uint64{7}),
		}, step(agFix{input: 5}), 108},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			agWriteDB(t, path, agDB{gens: tc.gens, steps: tc.steps, traj: [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))}})
			for _, typed := range []bool{false, true} {
				if typed {
					agTypeSteps(t, path)
				}
				r := agRead(t, a, path)
				if got := agInput(r.HistoryResult); r.Availability != "partial" || got != tc.want {
					t.Errorf("typed %t, want partial with %d input, got %s with %d", typed, tc.want, r.Availability, got)
				}
			}
		})
	}
}

// Two calls with different response IDs stay two without a step timestamp.
func TestAntigravityUndatedStepWithItsOwnResponse(t *testing.T) {
	a := agAccess(t)
	gen := agFix{input: 100, response: "a"}
	for _, tc := range []struct {
		name, response, availability string
		want                         int64
	}{
		{"own response", "b", "ok", 200},
		{"no ID", "", "partial", 100},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", tc.name+".db")
			agWriteDB(t, path, agDB{
				gens:  map[int64][]byte{1: agGenBlob("Gemini 2.5 Pro", &gen, agBase(), nil, nil)},
				steps: map[int64][]byte{7: agStepBlob("", &agFix{input: 100, response: tc.response}, 0)},
				traj:  [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))},
			})
			for _, typed := range []bool{false, true} {
				if typed {
					agTypeSteps(t, path)
				}
				r := agRead(t, a, path)
				if got := agInput(r.HistoryResult); r.Availability != tc.availability || got != tc.want {
					t.Errorf("typed %t, want %s with %d input, got %s with %d", typed, tc.availability, tc.want, r.Availability, got)
				}
			}
		})
	}
}

func TestAntigravityCompactionUsesReviewedID(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "reviewed.db")
	agWriteDB(t, path, agDB{
		gens:  map[int64][]byte{1: agGenBlob("", &agFix{modelID: 246, input: 4}, agBase(), nil, nil)},
		steps: map[int64][]byte{7: agStepBlob("", &agFix{modelID: 246, input: 40}, agBase()+1)},
	})
	agTypeSteps(t, path, 7)
	r := agRead(t, a, path)
	if row := agFindRow(r, "gemini-2.5-pro"); row == nil || n64(row.Input) != 44 || len(r.Rows) != 1 {
		t.Fatalf("want 44 input for Gemini 2.5 Pro, got %+v", r.Rows)
	}
}

func TestAntigravityCompactionConflictingNamesStayUnpriced(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "conflicting.db")
	gens := map[int64][]byte{}
	for i, name := range []string{"Gemini 2.5 Pro", "Gemini 3 Pro", ""} {
		gens[int64(i)] = agGenBlob(name, &agFix{modelID: 246, input: 4}, agBase()+uint64(i), nil, nil)
	}
	agWriteDB(t, path, agDB{gens: gens, steps: map[int64][]byte{
		7: agStepBlob("", &agFix{modelID: 246, input: 40}, agBase()+5),
	}})
	agTypeSteps(t, path, 7)
	r := agRead(t, a, path)
	row := agFindRow(r, agDefaultModel)
	if row == nil || n64(row.Input) != 40 || row.RecordedCostUSD != nil {
		t.Fatalf("want 40 unpriced input, got %+v", r.Rows)
	}
}

func TestAntigravityCompactionUsageAcrossForks(t *testing.T) {
	a := agAccess(t)
	dir := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations")
	parent, fork := filepath.Join(dir, "parent.db"), filepath.Join(dir, "fork.db")
	answer := agFix{modelID: 1535, input: 100, totalOut: 20, response: "answer"}
	compact := agFix{modelID: 1535, input: 40, cacheRead: 10, totalOut: 6, reasoning: 2, response: "compact"}
	retry := agFix{modelID: 1535, input: 7, totalOut: 3, provider: "retry"}
	unknown := agFix{modelID: 9999, input: 30, totalOut: 5, message: "unknown"}
	metadata := agStepBlob("", &compact, agBase()+1)
	metadata = agPutBytes(metadata, 28, agRetry(compact))
	metadata = agPutBytes(metadata, 28, agRetry(retry))
	metadata = agPutBytes(metadata, 28, agRetry(agFix{input: 7, totalOut: 3}))
	agWriteDB(t, parent, agDB{
		gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &answer, agBase(), nil, nil)},
		steps: map[int64][]byte{
			1: agStepBlob("", &agFix{input: 100, totalOut: 20}, agBase()),
			2: metadata,
			3: agStepBlob("", &unknown, agBase()+2),
		},
	})
	agTypeSteps(t, parent, 2, 3)
	data, err := os.ReadFile(parent)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(fork, data, 0600); err != nil {
		t.Fatal(err)
	}
	for _, paths := range [][]string{{parent}, {parent, fork}} {
		r := agRead(t, a, paths...)
		known, missing := agFindRow(r, "gemini-3-pro"), agFindRow(r, agDefaultModel)
		if r.FilesRead != len(paths) || len(r.Rows) != 2 || known == nil ||
			n64(known.Input) != 147 || n64(known.CacheRead) != 10 || n64(known.Output) != 27 ||
			n64(known.Reasoning) != 2 || n64(known.Total) != 186 {
			t.Fatalf("answer, compaction and retry over %d files: %+v", len(paths), r.Rows)
		}
		if missing == nil || n64(missing.Total) != 35 || missing.RecordedCostUSD != nil {
			t.Fatalf("unpriced compaction over %d files: %+v", len(paths), r.Rows)
		}
	}
}

func TestAntigravityDedupesAcrossRootsAndKeepsBetterModel(t *testing.T) {
	a := agAccess(t)
	home := os.Getenv("HOME")
	u := agFix{input: 50, totalOut: 5, visibleOut: 5, response: "shared-response"}
	live := filepath.Join(home, ".gemini", "antigravity", "conversations", "same.db")
	backup := filepath.Join(home, ".gemini", "antigravity-backup", "conversations", "same.db")
	agWriteDB(t, live, agDB{gens: map[int64][]byte{1: agGenBlob("", &u, agBase(), nil, nil)}})
	agWriteDB(t, backup, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &u, agBase(), nil, nil)}})
	r := agRead(t, a, AntigravityDatabases(home)...)
	if r.FilesRead != 2 || len(r.Rows) != 1 || r.Rows[0].Model != "gemini-3-pro" || n64(r.Rows[0].Input) != 50 {
		t.Fatalf("%+v", r)
	}
}

func TestAntigravityTimestampFallbackAndDroppedRecords(t *testing.T) {
	a := agAccess(t)
	home := os.Getenv("HOME")
	withTraj := filepath.Join(home, ".gemini", "antigravity", "conversations", "traj.db")
	agWriteDB(t, withTraj, agDB{
		gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 11, message: "x"}, 0, nil, nil)},
		traj: [][]byte{agPutBytes(nil, 2, agTS(agBase(), 0))},
	})
	r := agRead(t, a, withTraj)
	if r.Availability != "ok" || len(r.Rows) != 1 || n64(r.Rows[0].Input) != 11 {
		t.Fatalf("%+v", r)
	}
	none := filepath.Join(home, ".gemini", "antigravity", "conversations", "none.db")
	agWriteDB(t, none, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 11, message: "x"}, 0, nil, nil)}})
	r = agRead(t, a, none)
	if len(r.Rows) != 0 || r.Availability != "partial" {
		t.Fatalf("undated usage must not be invented: %+v", r)
	}
}

func TestAntigravityWindowExcludesOldAndFuture(t *testing.T) {
	a := agAccess(t)
	path := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations", "win.db")
	old := uint64(testNow.AddDate(0, 0, -40).Unix())
	future := uint64(testNow.Add(48 * time.Hour).Unix())
	agWriteDB(t, path, agDB{gens: map[int64][]byte{
		1: agGenBlob("Gemini 3 Pro", &agFix{input: 1, message: "o"}, old, nil, nil),
		2: agGenBlob("Gemini 3 Pro", &agFix{input: 2, message: "f"}, future, nil, nil),
		3: agGenBlob("Gemini 3 Pro", &agFix{input: 4, message: "n"}, agBase(), nil, nil),
	}})
	r := agRead(t, a, path)
	if len(r.Rows) != 1 || n64(r.Rows[0].Input) != 4 {
		t.Fatalf("%+v", r.Rows)
	}
}

func TestAntigravityBadDatabasesAreSkippedWithFixedReasons(t *testing.T) {
	a := agAccess(t)
	home := os.Getenv("HOME")
	good := filepath.Join(home, ".gemini", "antigravity", "conversations", "good.db")
	agWriteDB(t, good, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 3, message: "g"}, agBase(), nil, nil)}})
	corrupt := filepath.Join(home, ".gemini", "antigravity", "conversations", "corrupt.db")
	agWriteDB(t, corrupt, agDB{gens: map[int64][]byte{1: {0xff, 0xff, 0xff}}})
	notDB := filepath.Join(home, ".gemini", "antigravity", "conversations", "notadb.db")
	if err := os.WriteFile(notDB, []byte("sensitive-canary not sqlite"), 0600); err != nil {
		t.Fatal(err)
	}
	r := agRead(t, a, corrupt, good, notDB)
	if r.Availability != "partial" || r.FilesRead != 1 || r.FilesSkipped != 2 || len(r.Rows) != 1 {
		t.Fatalf("%+v", r)
	}
	b, _ := json.Marshal(r)
	if strings.Contains(string(b), "canary") || strings.Contains(string(b), home) {
		t.Fatalf("output leaks: %s", b)
	}
	// A newer schema (steps without gen_metadata) is unsupported, not empty.
	db, _ := sql.Open("sqlite", filepath.Join(home, "newer.db"))
	db.Exec("CREATE TABLE steps (idx INTEGER, metadata BLOB)")
	db.Close()
	r = agRead(t, a, filepath.Join(home, "newer.db"))
	if r.Availability != "not_supported_yet" || r.Reason != "schema_changed" {
		t.Fatalf("%+v", r)
	}
}

func TestAntigravityRequiresConsentAndLeaksNothing(t *testing.T) {
	a := agAccess(t)
	home := os.Getenv("HOME")
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "private-session-canary.db")
	agWriteDB(t, path, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 3, message: "message-canary", response: "response-canary"}, agBase(), nil, nil)}})
	denied := a
	denied.Allowed = false
	if r := agRead(t, denied, path); r.Availability != "consent_required" || len(r.Rows) != 0 {
		t.Fatalf("read without consent: %+v", r)
	}
	revoked := a
	revoked.StillValid = func() bool { return false }
	if r := agRead(t, revoked, path); r.Availability != "consent_required" || len(r.Rows) != 0 {
		t.Fatalf("read after revoke: %+v", r)
	}
	t.Setenv("MODELPLAN_HISTORY", "off")
	if r := agRead(t, a, path); r.Availability != "off" || len(r.Rows) != 0 {
		t.Fatalf("history off ignored: %+v", r)
	}
	t.Setenv("MODELPLAN_HISTORY", "")
	r := agRead(t, a, path)
	b, _ := json.Marshal(r)
	for _, canary := range []string{"private-session-canary", "message-canary", "response-canary", home} {
		if strings.Contains(string(b), canary) {
			t.Fatalf("output contains %q: %s", canary, b)
		}
	}
	// The keyed reference is isolated per installation key.
	other := a
	other.Key = append([]byte{9}, a.Key[1:]...)
	if r2 := agRead(t, other, path); r2.Sessions[0].SessionRef == r.Sessions[0].SessionRef {
		t.Fatal("session reference not keyed")
	}
}

func TestAntigravityScopeIsOfferedLikeOtherLocalHistoryButNotInherited(t *testing.T) {
	d, ok := consent.Definition(consent.ScopeAntigravityLocalHistory)
	if !ok || !d.DefaultCheck || d.Class != consent.Local || d.Route != "local_log" {
		t.Fatalf("%+v", d)
	}
	s := consent.State{Tools: map[string]consent.Record{}, RequireConsent: true}
	if s.AllowsScope(d.ID, consent.Automatic) {
		t.Fatal("scope allowed before the first-run decision")
	}
	// The quota route's grant does not stand for the local database.
	if err := consent.Set(&s, "antigravity", true, "native:antigravity", "native", testNow); err != nil {
		t.Fatal(err)
	}
	if s.AllowsScope(d.ID, consent.Automatic) {
		t.Fatal("runtime grant enabled local history")
	}
	found := false
	for _, tool := range HistoryProviders() {
		found = found || tool == antigravityTool
	}
	if !found {
		t.Fatal("Antigravity missing from the production history inventory")
	}
}

func TestAntigravityProductionConsentOffReadsNothingOnShowsRowsInSnapshot(t *testing.T) {
	a := agAccess(t)
	_ = a
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "prod.db")
	agWriteDB(t, path, agDB{gens: map[int64][]byte{
		1: agGenBlob("Gemini 3 Pro", &agFix{input: 12, totalOut: 3, visibleOut: 3, message: "m"}, uint64(testNow.Add(-time.Hour).Unix()), nil, nil),
		2: agGenBlob("", &agFix{modelID: 1318, input: 5, message: "n"}, uint64(testNow.Add(-30*time.Minute).Unix()), nil, nil),
	}})
	before := ProductionHistory(home, cache, antigravityTool, false, testNow)
	if before.Availability != "consent_required" || len(before.Rows) != 0 {
		t.Fatalf("read without consent: %+v", before)
	}
	if entries, _ := os.ReadDir(filepath.Join(cache, "observed")); len(entries) != 0 {
		t.Fatalf("cache written without consent: %v", entries)
	}
	snap := ProductionHistoriesWithAdmission(home, cache, true, testNow, consent.Capture())
	for _, r := range snap {
		if r.Tool == antigravityTool && len(r.Rows) != 0 {
			t.Fatalf("snapshot rows without consent: %+v", r)
		}
	}
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeAntigravityLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if !ProductionHistoryDue(home, cache, testNow) {
		t.Fatal("consented Antigravity usage never due")
	}
	scope := consent.ScopeAntigravityLocalHistory
	if SavedUsage(cache, consent.Capture())[scope] {
		t.Fatal("permission alone reported saved Antigravity usage")
	}
	r := ProductionHistory(home, cache, antigravityTool, false, testNow)
	if r.Availability != "ok" || len(r.Rows) != 2 {
		t.Fatalf("%+v", r)
	}
	var names []string
	for _, row := range r.Rows {
		names = append(names, row.Model)
	}
	if strings.Join(names, ",") != "gemini-3-pro,gemini-3.8-flash-high" && strings.Join(names, ",") != "gemini-3.8-flash-high,gemini-3-pro" {
		t.Fatalf("D541 names: %v", names)
	}
	snap = ProductionHistoriesWithAdmission(home, cache, true, testNow.Add(time.Minute), consent.Capture())
	got := false
	for _, h := range snap {
		if h.Tool == antigravityTool && len(h.Rows) == 2 && h.Availability == "ok" {
			got = true
		}
	}
	if !got {
		t.Fatalf("snapshot lacks Antigravity rows: %+v", snap)
	}
	if !SavedUsage(cache, consent.Capture())[scope] {
		t.Fatal("recorded Antigravity rows missing from saved usage")
	}
	_, acc := ProductionHistoryAccess(home, antigravityTool, false)
	sess := ReadAntigravityCache(cache, acc, testNow.Add(time.Minute)).Sessions
	if len(sess) != 1 || len(sess[0].SessionRef) != 64 {
		t.Fatalf("sessions: %+v", sess)
	}
	b, _ := json.Marshal(snap)
	if strings.Contains(string(b), "prod.db") || strings.Contains(string(b), home) {
		t.Fatal("snapshot leaks a path")
	}
	state := consent.Capture().State()
	_, err := consent.ApplyGrant(consent.Path(), consent.Grant{
		RequestID: "stop-history", ExpectStoreEpoch: state.StoreEpoch, ExpectGeneration: state.Generation,
		ConsentTextVersion: consent.TextVersion, StopHistory: []string{scope},
	}, consent.GrantHooks{Cleanup: func(string, bool) error { return nil }})
	if err != nil {
		t.Fatal(err)
	}
	stopped := consent.Capture()
	if stopped.State().AllowsScope(scope, stopped.Mode()) || !SavedUsage(cache, stopped)[scope] {
		t.Fatal("stopped Antigravity history should retain usage without read permission")
	}
	// Revocation removes the cached view.
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeAntigravityLocalHistory] = consent.Record{Allowed: false, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	after := ProductionHistory(home, cache, antigravityTool, true, testNow.Add(2*time.Minute))
	if len(after.Rows) != 0 {
		t.Fatalf("rows survived revocation: %+v", after)
	}
	if SavedUsage(cache, consent.Capture())[scope] {
		t.Fatal("revoked Antigravity history reported saved usage")
	}
}

func TestAntigravityDatabasesDiscoveryNeverFollowsSymlinks(t *testing.T) {
	a := agAccess(t)
	_ = a
	home := os.Getenv("HOME")
	for _, root := range []string{".gemini/antigravity", ".gemini/antigravity-cli", ".gemini/antigravity-ide", ".gemini/antigravity-backup", ".gemini/antigravity-acp", ".config/antigravity"} {
		agWriteDB(t, filepath.Join(home, filepath.FromSlash(root), "conversations", "s.db"), agDB{gens: map[int64][]byte{}})
	}
	outside := t.TempDir()
	agWriteDB(t, filepath.Join(outside, "x.db"), agDB{gens: map[int64][]byte{}})
	if err := os.Symlink(filepath.Join(outside, "x.db"), filepath.Join(home, ".gemini", "antigravity", "conversations", "link.db")); err != nil {
		t.Fatal(err)
	}
	if got := AntigravityDatabases(home); len(got) != 6 {
		t.Fatalf("%v", got)
	}
	r := agRead(t, agAccess(t), filepath.Join(home, ".gemini", "antigravity", "conversations", "link.db"))
	if r.FilesRead != 0 || r.Availability == "ok" {
		t.Fatalf("symlinked database read: %+v", r)
	}
	if r := agRead(t, agAccess(t)); r.Availability != "not_detected" {
		t.Fatalf("%+v", r)
	}
}

// One conversation folder per root the reader claims, written out here so that dropping or
// misspelling one in the reader fails. profile is the path of the folder a host creates.
var agRootFixtures = []struct{ name, profile, dir string }{
	{name: "ide", dir: ".gemini/antigravity/conversations"},
	{name: "cli", dir: ".gemini/antigravity-cli/conversations"},
	{name: "ide-fork", dir: ".gemini/antigravity-ide/conversations"},
	{name: "backup", dir: ".gemini/antigravity-backup/conversations"},
	{name: "acp", dir: ".gemini/antigravity-acp/conversations"},
	{name: "xdg-default", dir: ".config/antigravity/conversations"},
	{name: "gemini-sessions", profile: ".gemini/sessions/p1", dir: ".gemini/sessions/p1/conversations"},
	{name: "orca-linux", profile: ".config/orca/agy-sessions/p2", dir: ".config/orca/agy-sessions/p2/conversations"},
	{name: "orca-macos", profile: "Library/Application Support/orca/agy-sessions/p3", dir: "Library/Application Support/orca/agy-sessions/p3/conversations"},
	{name: "orca-windows", profile: "AppData/Roaming/orca/agy-sessions/p4", dir: "AppData/Roaming/orca/agy-sessions/p4/conversations"},
	{name: "t3-userdata", profile: ".t3/userdata/providers/antigravity/p5", dir: ".t3/userdata/providers/antigravity/p5/antigravity-acp/conversations"},
	{name: "t3-dev", profile: ".t3/dev/providers/antigravity/p6", dir: ".t3/dev/providers/antigravity/p6/antigravity-acp/conversations"},
	{name: "orca-chat-linux", profile: ".config/orca/antigravity-chat/p7", dir: ".config/orca/antigravity-chat/p7/conversations"},
	{name: "orca-chat-macos", profile: "Library/Application Support/orca/antigravity-chat/p8", dir: "Library/Application Support/orca/antigravity-chat/p8/conversations"},
	{name: "orca-chat-windows", profile: "AppData/Roaming/orca/antigravity-chat/p9", dir: "AppData/Roaming/orca/antigravity-chat/p9/conversations"},
}

// agRootDB writes the root's own conversation: ten input tokens under its own name and id.
func agRootDB(t *testing.T, home, name, dir string) {
	t.Helper()
	agSingleUsageFixture(t, filepath.Join(home, filepath.FromSlash(dir), name+".db"), "Gemini 3 Pro", agFix{input: 10, message: name}, agBase())
}

func agInput(r HistoryResult) int64 {
	var sum int64
	for _, row := range r.Rows {
		sum += n64(row.Input)
	}
	return sum
}

func TestAntigravityEveryRootIsReadOnItsOwn(t *testing.T) {
	for _, root := range agRootFixtures {
		t.Run(root.name, func(t *testing.T) {
			agAccess(t)
			home := os.Getenv("HOME")
			agRootDB(t, home, root.name, root.dir)
			agGrant(t, true)
			if !HistoryToolRootLive(antigravityTool, home) {
				t.Fatal("root is not live")
			}
			r := ProductionHistory(home, t.TempDir(), antigravityTool, false, testNow)
			if r.Availability != "ok" || agInput(r) != 10 {
				t.Fatalf("%+v", r)
			}
		})
	}
}

// A root that is absent, or present and unusable, costs only its own conversations.
func TestAntigravityOneRootNeverBlanksTheOthers(t *testing.T) {
	breaks := []struct {
		name, want string
		apply      func(t *testing.T, home, dir, profile string)
	}{
		{"absent", "ok", func(*testing.T, string, string, string) {}},
		{"folder is a file", "ok", func(t *testing.T, home, dir, _ string) {
			path := filepath.Join(home, filepath.FromSlash(dir))
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("x"), 0600); err != nil {
				t.Fatal(err)
			}
		}},
		{"symlinked folder", "ok", func(t *testing.T, home, dir, profile string) {
			// A host profile is linked at the profile, a plain root at its conversations folder.
			link, below := dir, ""
			if profile != "" {
				link, below = profile, strings.TrimPrefix(dir, profile+"/")
			}
			outside := t.TempDir()
			agRootDB(t, outside, "outside", below)
			path := filepath.Join(home, filepath.FromSlash(link))
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(outside, path); err != nil {
				t.Skip(err)
			}
		}},
		{"damaged database", "partial", func(t *testing.T, home, dir, _ string) {
			path := filepath.Join(home, filepath.FromSlash(dir), "damaged.db")
			if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(path, []byte("not a database, long enough to be read as one"), 0600); err != nil {
				t.Fatal(err)
			}
		}},
	}
	for _, broken := range breaks {
		for i, root := range agRootFixtures {
			t.Run(broken.name+"/"+root.name, func(t *testing.T) {
				agAccess(t)
				home := os.Getenv("HOME")
				for j, other := range agRootFixtures {
					if j != i {
						agRootDB(t, home, other.name, other.dir)
					}
				}
				broken.apply(t, home, root.dir, root.profile)
				agGrant(t, true)
				r := ProductionHistory(home, t.TempDir(), antigravityTool, false, testNow)
				if want := int64(10 * (len(agRootFixtures) - 1)); r.Availability != broken.want || agInput(r) != want {
					t.Fatalf("availability %q input %d, want %q %d", r.Availability, agInput(r), broken.want, want)
				}
			})
		}
	}
}

func TestAntigravityCrowdedRootDoesNotHideOthers(t *testing.T) {
	// The first plain root and the first host root, each holding more entries than one scan budget.
	for _, crowded := range []string{".gemini/antigravity/conversations", ".gemini/sessions/p1/conversations"} {
		t.Run(crowded, func(t *testing.T) {
			agAccess(t)
			home := os.Getenv("HOME")
			dir := filepath.Join(home, filepath.FromSlash(crowded))
			if err := os.MkdirAll(dir, 0700); err != nil {
				t.Fatal(err)
			}
			for i := 0; i < agMaxScan; i++ {
				if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("%05d.txt", i)), nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			last := agRootFixtures[len(agRootFixtures)-1]
			agRootDB(t, home, last.name, last.dir)
			if got := AntigravityDatabases(home); len(got) != 1 {
				t.Fatalf("the other root's conversation: %v", got)
			}
		})
	}
}

// The same conversation file held by several roots is one session and is counted once, also for
// usage that carries no id of its own (a primary record and a retry).
func TestAntigravitySameConversationInTwoRootsCountsOnce(t *testing.T) {
	for _, shape := range []struct {
		name string
		db   agDB
		want int64
	}{
		{"keyed", agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 10, message: "m"}, agBase(), nil, nil)}}, 10},
		{"no ids", agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 10}, agBase(), nil, nil)}}, 10},
		{"generation retries without ids", agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 10, message: "m"}, agBase(),
			[]agFix{{input: 3}, {input: 3}}, nil)}}, 16},
		{"step retry without ids", agDB{gens: map[int64][]byte{}, steps: map[int64][]byte{1: agPutBytes(
			agStepBlob("Gemini 3 Pro", &agFix{input: 10, message: "m"}, agBase()), 28, agRetry(agFix{input: 3}))}}, 13},
	} {
		schemas := []string{"legacy"}
		if shape.db.steps != nil {
			schemas = append(schemas, "typed")
		}
		for _, schema := range schemas {
			t.Run(shape.name+"/"+schema, func(t *testing.T) {
				agAccess(t)
				home := os.Getenv("HOME")
				agGrant(t, true)
				for _, root := range agRootFixtures {
					path := filepath.Join(home, filepath.FromSlash(root.dir), "conversation.db")
					agWriteDB(t, path, shape.db)
					if schema == "typed" {
						agTypeSteps(t, path)
					}
				}
				cache := t.TempDir()
				r := ProductionHistory(home, cache, antigravityTool, false, testNow)
				if r.Availability != "ok" || agInput(r) != shape.want {
					t.Fatalf("availability %q input %d, want %d", r.Availability, agInput(r), shape.want)
				}
				_, a := ProductionHistoryAccess(home, antigravityTool, false)
				cached := ReadAntigravityCache(cache, a, testNow)
				if cached.FilesRead != len(agRootFixtures) {
					t.Fatalf("read %d copies, want one from each of %d roots", cached.FilesRead, len(agRootFixtures))
				}
				if sessions := cached.Sessions; len(sessions) != 1 || n64(sessions[0].Input) != shape.want {
					t.Fatalf("sessions: %+v", sessions)
				}
			})
		}
	}
}

// Host and custom-folder overrides point the reader outside the folders the permission covers
// today, so none of them is read.
func TestAntigravityFolderOverridesAreNotRead(t *testing.T) {
	agAccess(t)
	home := os.Getenv("HOME")
	moved := t.TempDir()
	for env, dir := range map[string]string{
		"ORCA_USER_DATA_PATH":           "agy-sessions/p/conversations",
		"T3CODE_HOME":                   "userdata/providers/antigravity/p/antigravity-acp/conversations",
		"ANTIGRAVITY_DATA_DIR":          "conversations",
		"XDG_CONFIG_HOME":               "antigravity/conversations",
		"APPDATA":                       "orca/agy-sessions/p/conversations",
		"MODELPLAN_ANTIGRAVITY_FOLDERS": "conversations",
	} {
		base := filepath.Join(moved, env)
		agRootDB(t, base, env, dir)
		t.Setenv(env, base)
	}
	agGrant(t, true)
	if got := AntigravityDatabases(home); len(got) != 0 || HistoryToolRootLive(antigravityTool, home) {
		t.Fatalf("an override was read: %v", got)
	}
}

func TestAntigravityProfileRootsNeedConsentThroughoutDiscovery(t *testing.T) {
	agAccess(t)
	home := os.Getenv("HOME")
	for _, root := range agRootFixtures {
		if root.profile != "" {
			agRootDB(t, home, root.name, root.dir)
		}
	}
	listed := 0
	agListHook = func(string) { listed++ }
	t.Cleanup(func() { agListHook = nil })
	if r := ProductionHistory(home, t.TempDir(), antigravityTool, false, testNow); len(r.Rows) != 0 || listed != 0 {
		t.Fatalf("read before grant: %+v listed=%d", r, listed)
	}
	checks := 0
	if got := antigravityDatabases(home, func() bool { checks++; return true }); len(got) != 9 {
		t.Fatalf("%v", got)
	}
	// Withdrawal at any check during discovery returns no path at all.
	for at, total := 1, checks; at <= total; at++ {
		n := 0
		if got := antigravityDatabases(home, func() bool { n++; return n < at }); len(got) != 0 {
			t.Fatalf("withdrawn at check %d of %d: %v", at, total, got)
		}
	}
}

func agGrant(t *testing.T, allowed bool) {
	t.Helper()
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeAntigravityLocalHistory] = consent.Record{Allowed: allowed, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

// macrevb-1442-1: the conversation store is not listed, opened or read before the scope is granted.
func TestAntigravityNothingListedBeforeScopeGranted(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	agWriteDB(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "c.db"), agDB{gens: map[int64][]byte{
		1: agGenBlob("Gemini 3 Pro", &agFix{input: 1, message: "m"}, agBase(), nil, nil)}})
	listed := 0
	agListHook = func(string) { listed++ }
	t.Cleanup(func() { agListHook = nil })
	touch := func(label string) {
		t.Helper()
		ProductionHistory(home, cache, antigravityTool, false, testNow)
		ProductionHistory(home, cache, antigravityTool, true, testNow)
		ProductionHistories(home, cache, false, testNow)
		ProductionHistoriesWithAdmission(home, cache, true, testNow, consent.Capture())
		ProductionHistoryDue(home, cache, testNow)
		if _, a := ProductionHistoryAccess(home, antigravityTool, true); a.Allowed {
			t.Fatalf("%s: admitted", label)
		}
		if listed != 0 {
			t.Fatalf("%s: store listed %d times before consent", label, listed)
		}
	}
	touch("unset")
	// A quota-only grant of the tool (runtime scope) is not a decision about the local store.
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		return consent.Set(s, "antigravity", true, "native:antigravity", "native", testNow)
	}); err != nil {
		t.Fatal(err)
	}
	touch("quota-only")
	agGrant(t, false)
	touch("denied")
	agGrant(t, true)
	if r := ProductionHistory(home, cache, antigravityTool, false, testNow); r.Availability != "ok" || listed == 0 {
		t.Fatalf("admitted refresh did not list: %+v listed=%d", r, listed)
	}
}

// macrevb-1442-2: free text and "unknown" never become a model label.
func TestAntigravityModelLabelsAreProviderNamesOnly(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	agWriteDB(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "m.db"), agDB{gens: map[int64][]byte{
		1: agGenBlob("My Secret Project Notes", &agFix{input: 1, message: "a"}, agBase(), nil, nil),
		2: agGenBlob("unknown", &agFix{input: 2, message: "b"}, agBase()+1, nil, nil),
		3: agGenBlob("", &agFix{modelID: 246, input: 4, message: "c"}, agBase()+2, nil, nil),
		4: agGenBlob("gemini-3.7-pro", &agFix{input: 8, message: "d"}, agBase()+3, nil, nil),
		5: agGenBlob("", &agFix{modelID: 1999, input: 16, message: "e"}, agBase()+4, nil, nil),
		6: agGenBlob("Gemini Unknown Edition", &agFix{input: 32, message: "f"}, agBase()+5, nil, nil),
	}})
	agGrant(t, true)
	r := ProductionHistory(home, cache, antigravityTool, false, testNow)
	want := map[string]int64{agDefaultModel: 1 + 2 + 32, "gemini-2.5-pro": 4, "gemini-3.7-pro": 8 + 16}
	if len(r.Rows) != len(want) {
		t.Fatalf("%+v", r.Rows)
	}
	for _, row := range r.Rows {
		if n64(row.Input) != want[row.Model] {
			t.Fatalf("model %q input %d, want %v", row.Model, n64(row.Input), want)
		}
	}
	files, _ := filepath.Glob(filepath.Join(cache, "observed", "*"))
	all, _ := json.Marshal(ProductionHistoriesWithAdmission(home, cache, true, testNow, consent.Capture()))
	text := string(all)
	for _, f := range files {
		b, _ := os.ReadFile(f)
		text += string(b)
	}
	for _, bad := range []string{"Secret", "secret", "Notes", "unknown", "Unknown"} {
		if strings.Contains(text, bad) {
			t.Fatalf("%q reached the cache or snapshot: %s", bad, text)
		}
	}
	if agNormalizeModel("unknown") != "" || agNormalizeModel("My Secret Project Notes") != "" || agSafeModel("unknown") != agDefaultModel {
		t.Fatal("normalizer accepted free text")
	}
}

// macrevb-1442-2 (round 2): a provider family followed by vendor free text ("Gemini some free text")
// becomes provider-shaped once spaces turn into hyphens; it must not reach the cache or the projection.
func TestReview61148PrefixedFreeText(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	agWriteDB(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "m.db"), agDB{gens: map[int64][]byte{
		1: agGenBlob("Gemini some free text", &agFix{input: 1, message: "a"}, agBase(), nil, nil),
		2: agGenBlob("Claude Acme Corp Internal", &agFix{input: 2, message: "b"}, agBase()+1, nil, nil),
		3: agGenBlob("Gemini 3.7 Pro", &agFix{input: 4, message: "c"}, agBase()+2, nil, nil),
		4: agGenBlob("Gemini 2.5 Flash Lite", &agFix{input: 8, message: "d"}, agBase()+3, nil, nil),
	}})
	agGrant(t, true)
	r := ProductionHistory(home, cache, antigravityTool, false, testNow)
	want := map[string]int64{agDefaultModel: 1 + 2, "gemini-3.7-pro": 4, "gemini-2.5-flash-lite": 8}
	if len(r.Rows) != len(want) {
		t.Fatalf("%+v", r.Rows)
	}
	for _, row := range r.Rows {
		if n64(row.Input) != want[row.Model] {
			t.Fatalf("model %q input %d, want %v", row.Model, n64(row.Input), want)
		}
	}
	files, _ := filepath.Glob(filepath.Join(cache, "observed", "*"))
	all, _ := json.Marshal(ProductionHistoriesWithAdmission(home, cache, true, testNow, consent.Capture()))
	text := string(all)
	for _, f := range files {
		b, _ := os.ReadFile(f)
		text += string(b)
	}
	for _, bad := range []string{"free-text", "free text", "some-free", "acme", "Acme", "corp"} {
		if strings.Contains(text, bad) {
			t.Fatalf("%q reached the cache or snapshot: %s", bad, text)
		}
	}
	for _, raw := range []string{"Gemini some free text", "gemini some free text", "Claude Acme Corp Internal"} {
		if got := agNormalizeModel(raw); got != "" {
			t.Fatalf("%q normalised to %q", raw, got)
		}
	}
}

// macrevb-1442-2 (round 3): hyphenated prose and a provider-prefixed word plus a tier word are vendor
// text, not model names; only the allow-list reaches the cache.
func TestReview579ProviderShapedMetadata(t *testing.T) {
	for _, raw := range []string{"gemini-some-free-text", "Gemini-Acme-Corp-Internal", "claude-acme-pro", "gemini-secret-project-pro", "gemini-acmecorp", "gpt-private-notes", "gemini-3-pro-acme", "gemini-123456789012345678901234567890123456789012345678-pro", "Gemini 123456789012345678901234567890 Pro", "gemini-9.9-pro", "model_placeholder_m123456", "antigravity-model-7", "model_placeholder_mx"} {
		if got := agNormalizeModel(raw); got != "" {
			t.Fatalf("%q normalised to %q", raw, got)
		}
		if got := agSafeModel(strings.ToLower(raw)); got != agDefaultModel {
			t.Fatalf("%q survived the cache check as %q", raw, got)
		}
	}
	for raw, want := range map[string]string{"Gemini 3.7 Pro": "gemini-3.7-pro", "gemini-2.5-flash-lite": "gemini-2.5-flash-lite", "model_openai_gpt_oss_120b_medium": "gpt-oss-120b-medium", "model_placeholder_m417": "gemini-4-argon", "Gemini 2.5 Flash": "gemini-2.5-flash", "gemini-3.7-flash-high": "gemini-3.7-flash-high"} {
		if got := agNormalizeModel(raw); got != want {
			t.Fatalf("%q normalised to %q, want %q", raw, got, want)
		}
	}
}

// macrevb-1442-2 (final ruling): an opaque numeric component and both prose variants never reach refresh,
// cache or projection; a valid id, a display name and a recognised numeric tier survive.
func TestReview3bOpaqueNumericModelLabel(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	agWriteDB(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "m.db"), agDB{gens: map[int64][]byte{
		1: agGenBlob("gemini-481516234200000000000000000000000000000000000000-pro", &agFix{input: 1, message: "a"}, agBase(), nil, nil),
		2: agGenBlob("gemini-some-free-text", &agFix{input: 2, message: "b"}, agBase()+1, nil, nil),
		3: agGenBlob("claude-acme-pro", &agFix{input: 4, message: "c"}, agBase()+2, nil, nil),
		4: agGenBlob("Gemini 2.5 Flash Lite", &agFix{input: 8, message: "d"}, agBase()+3, nil, nil),
		5: agGenBlob("gemini-2.5-pro", &agFix{input: 16, message: "e"}, agBase()+4, nil, nil),
		6: agGenBlob("Gemini 3.7 Pro", &agFix{input: 32, message: "f"}, agBase()+5, nil, nil),
	}})
	agGrant(t, true)
	r := ProductionHistory(home, cache, antigravityTool, false, testNow)
	if agDefaultModel != "Antigravity" || agSafeModel("gemini-internal-model") != "Antigravity" || agSafeModel("Antigravity") != "Antigravity" {
		t.Fatalf("fallback label is %q", agDefaultModel)
	}
	want := map[string]int64{"Antigravity": 1 + 2 + 4, "gemini-2.5-flash-lite": 8, "gemini-2.5-pro": 16, "gemini-3.7-pro": 32}
	for _, row := range r.Rows {
		if n64(row.Input) != want[row.Model] {
			t.Fatalf("model %q input %d, want %v", row.Model, n64(row.Input), want)
		}
	}
	for _, row := range ProductionHistory(home, cache, antigravityTool, true, testNow).Rows {
		if _, ok := want[row.Model]; !ok {
			t.Fatalf("read-only projection model %q", row.Model)
		}
	}
	files, _ := filepath.Glob(filepath.Join(cache, "observed", "*"))
	all, _ := json.Marshal(ProductionHistoriesWithAdmission(home, cache, true, testNow, consent.Capture()))
	text := string(all)
	for _, f := range files {
		b, _ := os.ReadFile(f)
		text += string(b)
	}
	if !strings.Contains(text, `"Antigravity"`) || strings.Contains(text, "gemini-internal-model") {
		t.Fatalf("fallback literal missing from cache or snapshot: %s", text)
	}
	for _, bad := range []string{"4815162342", "free-text", "acme"} {
		if strings.Contains(text, bad) {
			t.Fatalf("%q reached the cache or snapshot: %s", bad, text)
		}
	}
}

// macrevb-1442-3: more than 64 databases keep the newest and say the read was bounded.
func TestAntigravityDiscoveryKeepsNewestAndReportsLimit(t *testing.T) {
	a := agAccess(t)
	home, _ := os.UserHomeDir()
	dir := filepath.Join(home, ".gemini", "antigravity", "conversations")
	if err := os.MkdirAll(dir, 0700); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 70; i++ {
		p := filepath.Join(dir, "a-old-"+strings.Repeat("x", 1)+string(rune('a'+i%26))+string(rune('a'+i/26))+".db")
		if err := os.WriteFile(p, nil, 0600); err != nil {
			t.Fatal(err)
		}
		old := testNow.Add(-time.Duration(100+i) * time.Hour)
		os.Chtimes(p, old, old)
	}
	recent := filepath.Join(dir, "zzz-current.db")
	agWriteDB(t, recent, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 21, message: "r"}, agBase(), nil, nil)}})
	os.Chtimes(recent, testNow.Add(-time.Minute), testNow.Add(-time.Minute))
	paths := AntigravityDatabases(home)
	if len(paths) != agMaxDatabases+1 || paths[0] != recent {
		t.Fatalf("%d paths, first %q", len(paths), paths[0])
	}
	r := ReadAntigravityUsage(context.Background(), paths, a, testNow)
	if r.Availability != "partial" || r.Reason != "limit_exceeded" || len(r.Rows) != 1 || n64(r.Rows[0].Input) != 21 {
		t.Fatalf("%+v", r)
	}
	// Exactly the budget is complete.
	if r := ReadAntigravityUsage(context.Background(), paths[:agMaxDatabases], a, testNow); r.Availability != "ok" || r.Reason != "" {
		t.Fatalf("%+v", r)
	}
}

func TestAntigravityPublishedModelInUsage(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	// Build a synthetic publication and its verified manifest in the normal cache layout.
	dependency := strings.Repeat("a", 64)
	client := []byte(strings.ReplaceAll(`{"schemaVersion":1,"kind":"client","dependencies":{"models":"HASH","registry":"HASH","rules":"HASH","calendar":"HASH"},"evidence":[],"data":{"units":{"ability":"websiteAbility","cost":"usdPerReferenceTask","time":"taskTimeCrossModel"},"models":[{"id":"gemini-synthetic-published","name":"Gemini Synthetic Published","developerId":"google","recommended":"medium","harnessIds":{"antigravity":["gemini-synthetic-route"]},"efforts":[{"effort":"medium","label":"Medium","ability":1,"cost":2,"time":null}]}],"lineups":[],"resets":[],"windows":[]}}`, "HASH", dependency))
	writeUsagePublication(t, cache, client, dependency)
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db")
	agSingleUsageFixture(t, path, "gemini-synthetic-route", agFix{input: 4, message: "a"}, agBase())
	agGrant(t, true)
	for _, readOnly := range []bool{false, true} {
		r := ProductionHistory(home, cache, antigravityTool, readOnly, testNow)
		if len(r.Rows) != 1 || r.Rows[0].Model != "gemini-synthetic-published" {
			t.Fatalf("readOnly=%v: published model missing: %+v", readOnly, r.Rows)
		}
	}
}

func TestAntigravityPublishedLabels(t *testing.T) {
	labels := agPublishedLabels([]digest.Model{
		{ID: "gemini-synthetic-published", Name: "Gemini Synthetic Published", HarnessIDs: map[string][]string{"antigravity": {"gemini-synthetic-route", "shared-route"}, "other": {"foreign-alias"}}},
		{ID: "gemini-synthetic-second", Name: "gemini-synthetic-published", HarnessIDs: map[string][]string{"antigravity": {"shared-route"}}},
	})
	for raw, want := range map[string]string{
		"gemini-synthetic-published":         "gemini-synthetic-published",
		"Gemini Synthetic Published":         "gemini-synthetic-published",
		"gemini-synthetic-route":             "gemini-synthetic-published",
		"gemini-synthetic-second":            "gemini-synthetic-second",
		"shared-route":                       "",
		"foreign-alias":                      "",
		"gemini-synthetic-published-private": "",
		"unknown":                            "",
		"gemini-4-hydrogen":                  "gemini-4-hydrogen",
		"gemini-4-hydrogen-tiered-high":      "gemini-4-hydrogen-tiered-high",
		"gemini-4-hydrogen-tiered-xhigh":     "gemini-4-hydrogen-tiered-xhigh",
		"Gemini 4 Hydrogen (High)":           "gemini-4-hydrogen-tiered-high",
		"model_placeholder_m501":             "gemini-4-hydrogen",
	} {
		if got := agNormalizePublishedModel(raw, labels); got != want {
			t.Errorf("%q: got %q, want %q", raw, got, want)
		}
	}
}

// Shared with the weekly comparison of ccusage generated conversation fixtures.
func agSingleUsageFixture(t *testing.T, path, model string, usage agFix, timestamp uint64) {
	t.Helper()
	agWriteDB(t, path, agDB{gens: map[int64][]byte{1: agGenBlob(model, &usage, timestamp, nil, nil)}})
}

func writeUsagePublication(t *testing.T, cache string, client []byte, dependency string) {
	t.Helper()
	hash := func(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }
	type component struct {
		SchemaVersion int    `json:"schemaVersion"`
		Hash          string `json:"hash"`
		Bytes         int    `json:"bytes"`
	}
	refs := map[string]component{}
	for _, name := range []string{"methods", "registry", "models", "plans", "rules", "news", "calendar"} {
		refs[name] = component{1, dependency, 2}
	}
	refs["client"] = component{1, hash(client), len(client)}
	core, err := json.Marshal(struct {
		SchemaVersion     int                  `json:"schemaVersion"`
		ComparisonVersion string               `json:"comparisonVersion"`
		Methods           map[string]string    `json:"methods"`
		Components        map[string]component `json:"components"`
	}{1, "synthetic", map[string]string{"index": "unified-v03-estimator-0.1.0-internal", "recommendation": "balanced-coding-absolute-v4"}, refs})
	if err != nil {
		t.Fatal(err)
	}
	id := hash(core)[:24]
	manifest := []byte(strings.TrimSuffix(string(core), "}") + `,"publicationId":"` + id + `","publishedAt":"2026-10-24T12:00:00Z"}`)
	t.Setenv("MODELPLAN_CACHE", cache)
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	if err := st.PutObject(hash(client), client); err != nil {
		t.Fatal(err)
	}
	if err := st.PutManifest(id, manifest); err != nil {
		t.Fatal(err)
	}
	if err := st.SaveState(store.State{PublicationID: id, ManifestHash: hash(manifest), Component: "client", ComponentHash: hash(client)}); err != nil {
		t.Fatal(err)
	}
}

func TestAntigravityCockpitLocalDayBoundary(t *testing.T) {
	agAccess(t)
	oldLocal := time.Local
	time.Local = time.FixedZone("fixture", -5*3600)
	t.Cleanup(func() { time.Local = oldLocal })
	now := time.Date(2026, 11, 4, 6, 0, 0, 0, time.UTC)
	at := now.Add(-4 * time.Hour) // UTC November 4 but locally November 3.
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	path := filepath.Join(home, ".gemini", "antigravity", "conversations", "fixture.db")
	agWriteDB(t, path, agDB{gens: map[int64][]byte{1: agGenBlob("Gemini 3 Pro", &agFix{input: 12, totalOut: 3, visibleOut: 3}, uint64(at.Unix()), nil, nil)}})
	if err := consent.Change(consent.Path(), func(s *consent.State) error {
		s.Scopes[consent.ScopeAntigravityLocalHistory] = consent.Record{Allowed: true, ConsentTextVersion: consent.TextVersion}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	original := ProductionHistory(home, cache, antigravityTool, false, now)
	if len(original.Rows) != 1 || original.Rows[0].Day != "2026-11-04" {
		t.Fatalf("UTC reader contract: %+v", original)
	}
	_, access := ProductionHistoryAccess(home, antigravityTool, false)
	local := ReadCockpitHistoryCache(cache, antigravityTool, access, now)
	if len(local.Rows) != 1 || local.Rows[0].Day != "2026-11-03" || local.Rows[0].Total == nil || *local.Rows[0].Total != 15 {
		t.Fatalf("local day projection: %+v", local)
	}
	time.Local = time.FixedZone("another-fixture", 3*3600)
	changed := ReadCockpitHistoryCache(cache, antigravityTool, access, now)
	if len(changed.Rows) != 0 || changed.Availability != "stale" {
		t.Fatal("old timezone cache relabelled as new local day")
	}
}

// #2112, reference note of 2026-12-21: three logged Claude effort ids are use of their base
// model. No other suffix is admitted, and a published exact spelling still wins.
func TestAntigravityClaudeEffortIDsCountAsTheBaseModel(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	gens := map[int64][]byte{}
	for i, model := range []string{"claude-sonnet-5-5-medium", "claude-sonnet-5-5-high", "claude-opus-5-5-high", "claude-sonnet-5-5", "claude-sonnet-5-5-private"} {
		gens[int64(i+1)] = agGenBlob(model, &agFix{input: 1 << i, message: model}, agBase()+uint64(i), nil, nil)
	}
	agWriteDB(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "m.db"), agDB{gens: gens})
	agGrant(t, true)
	want := map[string]int64{"claude-sonnet-5-5": 1 + 2 + 8, "claude-opus-5-5": 4, agDefaultModel: 16}
	for _, readOnly := range []bool{false, true} {
		r := ProductionHistory(home, cache, antigravityTool, readOnly, testNow)
		got := map[string]int64{}
		for _, row := range r.Rows {
			got[row.Model] += n64(row.Input)
		}
		if !maps.Equal(got, want) {
			t.Fatalf("readOnly=%v: input by model %v, want %v", readOnly, got, want)
		}
	}
	published := agPublishedLabels([]digest.Model{{ID: "claude-sonnet-5-5-high", Name: "Claude Sonnet 5.5 High"}})
	if got := agNormalizePublishedModel("claude-sonnet-5-5-high", published); got != "claude-sonnet-5-5-high" {
		t.Fatalf("published exact id lost to the fallback: %q", got)
	}
}

// #3118, ids from CodexBar's AntigravityLocalReaderTests at c61e99c47: every Claude effort or
// routing id counts as its base model, and only the exact recorded Helium id is Google's Helium.
func TestAntigravityCodexBarEffortAndHeliumIDs(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	gens := map[int64][]byte{}
	for i, model := range []string{
		"claude-opus-4-6-thinking", "claude-sonnet-4-6-thinking", "Claude-Opus-5-5-High", "claude-sonnet-5-5-low",
		"gemini-4-helium", "claude-opus-5-5-unknown", "gemini-4-helium-tiered", "gemini-4-helium-low",
	} {
		gens[int64(i+1)] = agGenBlob(model, &agFix{input: 1 << i, message: model}, agBase()+uint64(i), nil, nil)
	}
	agWriteDB(t, filepath.Join(home, ".gemini", "antigravity", "conversations", "m.db"), agDB{gens: gens})
	agGrant(t, true)
	want := map[string]int64{"claude-opus-4-6": 1, "claude-sonnet-4-6": 2, "claude-opus-5-5": 4, "claude-sonnet-5-5": 8,
		"gemini-helium": 16, agDefaultModel: 32 + 64 + 128}
	for _, readOnly := range []bool{false, true} {
		r := ProductionHistory(home, cache, antigravityTool, readOnly, testNow)
		got := map[string]int64{}
		for _, row := range r.Rows {
			got[row.Model] += n64(row.Input)
		}
		if !maps.Equal(got, want) {
			t.Fatalf("readOnly=%v: input by model %v, want %v", readOnly, got, want)
		}
	}
	// A base only the publication names, and one nobody names.
	published := agPublishedLabels([]digest.Model{{ID: "claude-opus-5-6", Name: "Claude Opus 5.6"}})
	for raw, want := range map[string]string{
		"claude-opus-5-6-medium": "claude-opus-5-6", "claude-opus-5-6-high": "claude-opus-5-6", "Claude-Opus-5-6-Low": "claude-opus-5-6",
		"claude-fixture-9-thinking": "", "claude-opus-5-6-high-low": "",
	} {
		if got := agNormalizePublishedModel(raw, published); got != want {
			t.Fatalf("%q normalised to %q, want %q", raw, got, want)
		}
	}
}

// #4283: the six logged route ids ccusage 32166bac prices at a Gemini base count as that model, and
// the gemini-3.5-flash effort words follow ccusage 85c78b89. Any other id stays "Antigravity".
func TestAntigravityLoggedRouteIDsAndFlash35(t *testing.T) {
	agAccess(t)
	home, _ := os.UserHomeDir()
	cache := t.TempDir()
	cases := []struct {
		model   string
		modelID uint64
		want    string
	}{
		{model: "gemini-4-hydrogen-r", want: "gemini-4-hydrogen"},
		{model: "gemini-flash-worker-agy", want: "gemini-4-hydrogen"},
		{model: "gemini-4-neon-c", want: "gemini-4-neon"},
		{model: "gemini-neon", want: "gemini-4-neon"},
		{model: "Gemini-Pro-Orchestrator-Neon", want: "gemini-4-neon"},
		{model: "MODEL_PLACEHOLDER_M533", want: "gemini-4-neon"},
		{modelID: 1533, want: "gemini-4-neon"},
		{model: "Gemini 3.5 Flash", want: "gemini-3.5-flash"},
		{model: "gemini-3.5-flash", want: "gemini-3.5-flash"},
		{model: "Gemini 3.5 Flash (High)", want: "gemini-3.5-flash-high"},
		{model: "Gemini 3.5 Flash (Medium)", want: "gemini-3.5-flash-medium"},
		// Antigravity's "low" route is the medium effort, as for the logged id.
		{model: "Gemini 3.5 Flash (Low)", want: "gemini-3.5-flash-medium"},
		{model: "Gemini 3.5 Flash (Extra Low)", want: "gemini-3.5-flash-extra-low"},
		{model: "gemini-3.5-flash-extra-low", want: "gemini-3.5-flash-extra-low"},
		// Only 3.5 Flash has an "extra low" effort.
		{model: "Gemini 3.6 Flash (Extra Low)", want: "gemini-3.6-flash"},
		{model: "gemini-neon-x", want: agDefaultModel},
		{model: "gemini-4-hydrogen-s", want: agDefaultModel},
		{model: "model_placeholder_m534", want: agDefaultModel},
		{modelID: 1534, want: agDefaultModel},
	}
	for i, tc := range cases {
		// One conversation and one input bit per case, so each row names its own case.
		path := filepath.Join(home, ".gemini", "antigravity", "conversations", fmt.Sprintf("%02d.db", i))
		agSingleUsageFixture(t, path, tc.model, agFix{modelID: tc.modelID, input: 1 << i, message: fmt.Sprint(i)}, agBase()+uint64(i))
	}
	agGrant(t, true)
	want := map[string]int64{}
	for i, tc := range cases {
		want[tc.want] += 1 << i
	}
	// The second read is the cache alone: every name must pass its allow-list.
	for _, readOnly := range []bool{false, true} {
		r := ProductionHistory(home, cache, antigravityTool, readOnly, testNow)
		got := map[string]int64{}
		for _, row := range r.Rows {
			got[row.Model] += n64(row.Input)
		}
		if !maps.Equal(got, want) {
			t.Errorf("readOnly=%v: input by model %v, want %v", readOnly, got, want)
			for i, tc := range cases {
				if got[tc.want]&(1<<i) == 0 {
					t.Errorf("%q (id %d) is not counted as %s", tc.model, tc.modelID, tc.want)
				}
			}
		}
	}
}

// ccusage 32166bac: model_placeholder_m533 is estimated as Neon but still ranks as a placeholder,
// so a name another record of the same call carries wins, and it proves no different call.
func TestAntigravityNeonPlaceholderRanksBelowAName(t *testing.T) {
	a := agAccess(t)
	dir := filepath.Join(os.Getenv("HOME"), ".gemini", "antigravity", "conversations")
	named := agFix{input: 100, totalOut: 20, response: "call"}
	numbered := agFix{modelID: 1533, input: 100, totalOut: 20, response: "call"}
	one := func(t *testing.T, r AntigravityResult, model string, input int64) {
		t.Helper()
		if len(r.Rows) != 1 || r.Rows[0].Model != model || n64(r.Rows[0].Input) != input {
			t.Fatalf("want %d input for %s alone, got %+v", input, model, r.Rows)
		}
		if len(r.Sessions) != 1 || r.Sessions[0].Model != model {
			t.Fatalf("session model: %+v", r.Sessions)
		}
	}
	t.Run("same response, placeholder first", func(t *testing.T) {
		path := filepath.Join(dir, "first.db")
		agWriteDB(t, path, agDB{gens: map[int64][]byte{
			1: agGenBlob("", &numbered, agBase(), nil, nil),
			2: agGenBlob("gemini-4-hydrogen", &named, agBase(), nil, nil),
		}})
		one(t, agRead(t, a, path), "gemini-4-hydrogen", 100)
	})
	t.Run("same response, placeholder last", func(t *testing.T) {
		path := filepath.Join(dir, "last.db")
		agWriteDB(t, path, agDB{gens: map[int64][]byte{
			1: agGenBlob("gemini-4-hydrogen", &named, agBase(), nil, nil),
			2: agGenBlob("", &numbered, agBase(), nil, nil),
		}})
		one(t, agRead(t, a, path), "gemini-4-hydrogen", 100)
	})
	t.Run("unkeyed step mirror", func(t *testing.T) {
		path := filepath.Join(dir, "mirror.db")
		usage := agFix{input: 100, totalOut: 20}
		agWriteDB(t, path, agDB{
			gens:  map[int64][]byte{1: agGenBlob("gemini-4-hydrogen", &usage, agBase(), nil, nil)},
			steps: map[int64][]byte{7: agStepBlob("model_placeholder_m533", &usage, agBase())},
		})
		one(t, agRead(t, a, path), "gemini-4-hydrogen", 100)
	})
	t.Run("compaction under the same enum", func(t *testing.T) {
		path := filepath.Join(dir, "compaction.db")
		agWriteDB(t, path, agDB{
			gens: map[int64][]byte{
				1: agGenBlob("gemini-4-hydrogen", &agFix{modelID: 1533, input: 1}, agBase(), nil, nil),
				2: agGenBlob("model_placeholder_m533", &agFix{modelID: 1533, input: 2}, agBase()+1, nil, nil),
			},
			steps: map[int64][]byte{7: agStepBlob("", &agFix{modelID: 1533, input: 40}, agBase()+2)},
		})
		agTypeSteps(t, path, 7)
		r := agRead(t, a, path)
		if row := agFindRow(r, agDefaultModel); row != nil {
			t.Fatalf("the placeholder made the enum's name ambiguous: %+v", r.Rows)
		}
		// Generation 1 and the compaction: the enum's one name. Generation 2: the estimate.
		if row := agFindRow(r, "gemini-4-hydrogen"); row == nil || n64(row.Input) != 41 {
			t.Fatalf("rows: %+v", r.Rows)
		}
	})
}
