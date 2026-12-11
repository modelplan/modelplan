// SPDX-License-Identifier: MIT
package snapshot_test

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/render"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
)

func TestPlanNamesAgreeAcrossRowsSnapshotAndCLI(t *testing.T) {
	now := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	path := filepath.Join(t.TempDir(), "local.json")
	if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"plans":[
		{"planId":"zhipu-global-max"},{"planId":"future-plan-id"},{"planId":"my-plan-id","name":"My research plan"}]}`), 0600); err != nil {
		t.Fatal(err)
	}
	report := quota.ReadDeclared(quota.Paths{LocalFile: path}, now)
	in := rows.Input{Now: now}
	quota.AppendReportRows(&in, report, true)
	projected := rows.Build(in)
	if err := rows.Validate(in, projected); err != nil {
		t.Fatal(err)
	}
	if len(projected.Rows) != 3 {
		t.Fatalf("expected all three declared rows, got %d", len(projected.Rows))
	}
	rowNames := map[string]bool{}
	for _, row := range projected.Rows {
		rowNames[row.Name.ZH] = row.Name.UserAuthored
	}
	var stdout bytes.Buffer
	render.Style{T: render.ZH}.Quota(&stdout, report)
	out := snapshot.Build(snapshot.Input{Now: now, Report: report})
	if len(out.Accounts) != 3 {
		t.Fatalf("expected all three snapshot accounts, got %d", len(out.Accounts))
	}
	for i, want := range []string{"Z.ai Coding Max", "未知套餐", "My research plan"} {
		if custom, ok := rowNames[want]; !ok || custom != (i == 2) {
			t.Errorf("rows did not resolve %q with the right provenance: %v", want, rowNames)
		}
		if out.Accounts[i].Plan != want {
			t.Errorf("snapshot plan %d = %q, want %q", i, out.Accounts[i].Plan, want)
		}
		if !strings.Contains(stdout.String(), want) {
			t.Errorf("CLI did not show %q: %s", want, stdout.String())
		}
	}
	for _, id := range []string{"zhipu-global-max", "future-plan-id", "my-plan-id"} {
		if strings.Contains(stdout.String(), id) {
			t.Errorf("CLI exposed the machine ID %q", id)
		}
	}
}
