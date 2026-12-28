// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

func TestDeckPlanCells(t *testing.T) {
	row, account := q2Base()
	count := q2Window("calls", RoleMonthly, 2592000, 0, 12*24*time.Hour)
	count.LimitKey = "mcp"
	account.Windows = append(account.Windows, count)
	d := decideQuota(row, account, q2Now)
	if d.Available || d.LimitingWindowID != count.ID || d.Cells[1].WindowID != count.ID || len(d.Windows) != 3 {
		t.Fatalf("expected the raw engine verdict to include MCP: %+v", d)
	}
	account.Windows[1].RemainingPercent = ptr(0.0)
	month := q2Window("month", RoleMonthly, 2592000, 0, 9*24*time.Hour)
	account.Windows = append(account.Windows, month)
	d = decideQuota(row, account, q2Now)
	if d.Available || d.LimitingWindowID != count.ID || d.Cells[1].WindowID != "w" {
		t.Fatalf("expected the last blocking reset and first tied cell: %+v", d)
	}
	account.Windows = []Window{count}
	d = decideQuota(row, account, q2Now)
	if d.Available || !d.ReadingUsable || d.LimitingWindowID != count.ID || d.Cells[1].WindowID != count.ID {
		t.Fatalf("expected the engine to retain the count alone: %+v", d)
	}
}
