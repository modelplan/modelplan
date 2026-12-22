// SPDX-License-Identifier: MIT

package render

import (
	"bytes"
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// The quota table names a shared pool as the rows do (CodexBar@4f9045bfa: quota names follow the reported model list).
func TestQuotaTableNamesTheReportedPoolMember(t *testing.T) {
	used, left := 75.0, 25.0
	var out bytes.Buffer
	Style{T: EN}.Quota(&out, quota.Report{Accounts: []quota.Account{{Source: "native:antigravity", Windows: []quota.Window{
		{Kind: "weekly", Limit: "Claude/GPT", ScopeName: "Claude", UsedPercent: &used, RemainingPercent: &left},
	}}}})
	if got := out.String(); !strings.Contains(got, " Claude ") || strings.Contains(got, "Claude/GPT") {
		t.Fatalf("%q", got)
	}
}
