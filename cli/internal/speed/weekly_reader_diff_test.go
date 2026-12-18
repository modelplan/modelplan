// SPDX-License-Identifier: MIT
package speed

import (
	"bufio"
	"encoding/json"
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"os"
	"sort"
	"testing"
)

// The weekly job invokes the same accounting decoder and fork reconciliation
// as history import, with fixture paths supplied through an out-of-tree checkout.
func TestWeeklyReaderFixture(t *testing.T) {
	if os.Getenv("WEEKLY_READER_FILES") == "" {
		t.Skip("weekly fixture checkout required")
	}
	var paths []string
	if err := json.Unmarshal([]byte(os.Getenv("WEEKLY_READER_FILES")), &paths); err != nil {
		t.Fatal(err)
	}
	source := toolid.LedgerSource(os.Getenv("WEEKLY_READER_PROVIDER"))
	if source == "" {
		t.Fatal("unknown usage provider")
	}
	ledger := accountingLedger{Files: map[string]usageFile{}}
	for _, path := range paths {
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		p := newAccountingParser(source, path)
		scan := bufio.NewScanner(f)
		scan.Buffer(make([]byte, 4096), maxLine)
		for scan.Scan() {
			p.line(0, 0, scan.Bytes())
		}
		f.Close()
		if err := scan.Err(); err != nil {
			t.Fatal(err)
		}
		p.finish()
		ledger.Files[path] = usageFile{Source: source, Session: usageHash(p.session), Parent: p.parent, Started: p.started, Records: p.records}
	}
	models := map[string]bool{}
	sessions := 0
	var total, input, output int64
	for _, f := range ledger.Files {
		records := withoutForkReplay(f, ledger)
		if len(records) > 0 {
			sessions++
		}
		for _, r := range records {
			models[r.Model] = true
			total += r.usageBuckets.Sum()
			input += r.Input
			output += r.Output
		}
	}
	ids := []string{}
	for id := range models {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	out, err := json.Marshal(map[string]any{"sessions": sessions, "models": ids, "tokens": map[string]int64{"total": total, "input": input, "output": output}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(os.Getenv("WEEKLY_READER_OUTPUT"), out, 0600); err != nil {
		t.Fatal(err)
	}
}
