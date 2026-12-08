// SPDX-License-Identifier: MIT
package rows

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

// G8 (D516 glossary): a per-model quota without a reviewed model name is "Other model" / 其他模型, numbered only when the
// account has two or more; desktop/tests/shared/reader-causes.json `otherModel` holds the same words for the cockpit and
// the native card.
func TestOtherModelLabels(t *testing.T) {
	_, file, _, _ := runtime.Caller(0)
	b, err := os.ReadFile(filepath.Join(filepath.Dir(file), "../../..", "desktop/tests/shared/reader-causes.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		OtherModel []struct {
			Count, N int
			EN       string `json:"en"`
			ZH       string `json:"zh"`
		} `json:"otherModel"`
	}
	if err := json.Unmarshal(b, &f); err != nil || len(f.OtherModel) < 3 {
		t.Fatalf("fixture: %v %+v", err, f)
	}
	for _, c := range f.OtherModel {
		if got := otherModelLabel(c.N, c.Count); got != (Text{EN: c.EN, ZH: c.ZH}) {
			t.Errorf("%d of %d: %+v, want %s / %s", c.N, c.Count, got, c.EN, c.ZH)
		}
	}
	for count := 1; count <= 2; count++ {
		in := sampleInput()
		w := in.Accounts[0].Windows[0]
		for i := 0; i < count; i++ {
			in.Accounts[0].Windows = append(in.Accounts[0].Windows, WindowInput{Kind: "unknown", Limit: "MODEL_PLACEHOLDER_X" + string(rune('A'+i)), ModelIDs: []string{"unknown"}, OtherModel: true,
				ResetMode: "fixed", RemainingPercent: ptr(50.0), ResetsAt: ptr(testNow.Add(time.Hour)), ObservedAt: w.ObservedAt})
		}
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%d other models: %v", count, err)
		}
		var labels []string
		for _, x := range rowByID(t, out, "codex").Accounts[0].Windows {
			if x.LimitKey == "other" {
				labels = append(labels, x.Label.EN+"|"+x.Label.ZH)
			}
		}
		want := map[int][]string{1: {"Other model|其他模型"}, 2: {"Other model 1|其他模型 1", "Other model 2|其他模型 2"}}[count]
		if len(labels) != len(want) || labels[0] != want[0] || (count == 2 && labels[1] != want[1]) {
			t.Fatalf("%d other models: labels %v, want %v", count, labels, want)
		}
	}
}
