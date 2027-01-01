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
	if !d.Available || d.LimitingWindowID != "s" || d.Cells[1].WindowID != "w" || len(d.Windows) != 3 {
		t.Fatalf("MCP belongs in the details only: %+v", d)
	}
	account.Windows[1].RemainingPercent = ptr(0.0)
	month := q2Window("month", RoleMonthly, 2592000, 0, 9*24*time.Hour)
	account.Windows = append(account.Windows, month)
	d = decideQuota(row, account, q2Now)
	if d.Available || d.LimitingWindowID != month.ID || d.Cells[1].WindowID != month.ID {
		t.Fatalf("the last blocking reset must also own the long cell: %+v", d)
	}
	account.Windows = []Window{count}
	d = decideQuota(row, account, q2Now)
	if d.Available || d.ReadingUsable || d.LimitingWindowID != "" || d.Cells[1].WindowID != "" || len(d.Windows) != 1 {
		t.Fatalf("expected the engine to retain the count alone: %+v", d)
	}
}
