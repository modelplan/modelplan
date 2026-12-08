// SPDX-License-Identifier: MIT
package render

import (
	"bytes"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

func TestQuotaNamesCodexProTiersByPrice(t *testing.T) {
	var out bytes.Buffer
	Style{T: EN}.Quota(&out, quota.Report{Accounts: []quota.Account{{Source: "codex", Plan: "promax"}}})
	if s := out.String(); !strings.Contains(s, "Pro 500") || strings.Contains(s, "promax") {
		t.Fatalf("%q", s)
	}
}

func TestQuotaFullPaceIsNotUsedUp(t *testing.T) {
	used, left := 100.0, 0.0
	for _, c := range []struct {
		t    Text
		full string
	}{{EN, "full · overage allowed"}, {ZH, "已满 · 可超额"}} {
		var out bytes.Buffer
		Style{T: c.t}.Quota(&out, quota.Report{Accounts: []quota.Account{{Source: "copilot", Windows: []quota.Window{{Kind: "monthly", UsedPercent: &used, RemainingPercent: &left, Pace: "full"}}}}})
		s := out.String()
		if !strings.Contains(s, c.full) || strings.Contains(s, "exhausted") || strings.Contains(s, "用完") {
			t.Fatalf("%q", s)
		}
	}
}
