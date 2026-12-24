// SPDX-License-Identifier: MIT
package render

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// #2866: `modelplan quota` and the status line say that a bonus grant expires; ↻ and "month" belong to windows that reset.
func TestGrantExpiresInCLIAndStatusLine(t *testing.T) {
	now := time.Date(2026, 12, 14, 8, 0, 0, 0, time.UTC)
	used, expires := 20.0, now.Add(3*time.Hour)
	a := quota.Account{Source: "native:kiro", ObservedAt: now, Windows: []quota.Window{
		{Kind: "monthly", Limit: "Welcome", UsedPercent: &used, ResetMode: "none", ExpiresAt: &expires, DurationUnreported: true, ObservedAt: now}}}
	quota.Evaluate(&a, now)
	for _, c := range []struct {
		style Style
		want  []string
	}{{Style{T: EN}, []string{"one-time", "80%", "expires in 3h"}}, {Style{T: ZH}, []string{"一次性", "80%", "3时后到期"}}} {
		var table bytes.Buffer
		c.style.Quota(&table, quota.Report{Accounts: []quota.Account{a}})
		narrow := c.style
		narrow.Narrow = true
		for name, got := range map[string]string{"table": table.String(), "status line": c.style.QuotaSegment(&a, ""), "narrow status line": narrow.QuotaSegment(&a, "")} {
			for _, want := range c.want {
				if !strings.Contains(got, want) {
					t.Errorf("%s: %q lacks %q", name, got, want)
				}
			}
			for _, wrong := range []string{"↻", "month", "每月", "reset", "重置", "  expires", "  3时"} {
				if name == "table" && strings.HasPrefix(wrong, "  ") {
					continue // columns
				}
				if strings.Contains(got, wrong) {
					t.Errorf("%s: %q contains %q", name, got, wrong)
				}
			}
		}
	}
}
