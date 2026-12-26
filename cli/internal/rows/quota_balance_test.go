// SPDX-License-Identifier: MIT
package rows

import (
	"testing"
	"time"
)

// #3289: the wallet of a pay-as-you-go account comes with its words, for a current reading and for a kept one.
func TestQuotaDisplayBalance(t *testing.T) {
	timeline := func(now time.Time, change func(*Row, *Account)) []QuotaDisplay {
		row, account := q2Base()
		account.Kind, account.Windows = AccountKindAPI, []Window{}
		account.Credits = &Credits{Balance: ptr(12.5), Unit: "money", Currency: "CNY", ObservedAt: account.ObservedAt}
		change(&row, &account)
		return quotaTimeline(row, account, now)
	}
	words := func(amount, en, zh string) QuotaBalance {
		return QuotaBalance{Label: Text{EN: "Wallet balance", ZH: "钱包余额"}, Amount: Text{EN: amount, ZH: amount}, Read: Text{EN: en, ZH: zh}}
	}
	read := words("¥12.50", "last read 07:59", "上次成功 07:59")
	for name, c := range map[string]struct {
		change func(*Row, *Account)
		want   QuotaBalance
	}{
		"current": {func(*Row, *Account) {}, read},
		"kept after a failed read": {func(r *Row, a *Account) {
			r.State, a.ValueState, a.LastFailure = StateFailed, ValueStateRetained, &Failure{Code: CodeNetwork, At: q2Now}
		}, read},
		"read on an earlier day": {func(_ *Row, a *Account) { a.Credits.ObservedAt = q2In(-5 * 24 * time.Hour) },
			words("¥12.50", "last read 12/10 08:00", "上次成功 12/10 08:00")},
		"the account's read time stands in": {func(_ *Row, a *Account) { a.Credits.ObservedAt = nil }, read},
		"no read time": {func(_ *Row, a *Account) { a.ObservedAt, a.Credits.ObservedAt = nil, nil },
			words("¥12.50", "read time unknown", "读取时间未知")},
		"dollars": {func(_ *Row, a *Account) { a.Credits.Currency = "USD" },
			words("$12.50", "last read 07:59", "上次成功 07:59")},
	} {
		if got := timeline(q2Now, c.change)[0].Balance; got == nil || *got != c.want {
			t.Errorf("%s: got %+v", name, got)
		}
	}
	for name, change := range map[string]func(*Row, *Account){
		"a subscription":   func(_ *Row, a *Account) { a.Kind = "" },
		"not money":        func(_ *Row, a *Account) { a.Credits.Unit = "credits" },
		"no balance":       func(_ *Row, a *Account) { a.Credits = nil },
		"waiting consent":  func(r *Row, _ *Account) { r.State, r.Consent = StateNeedsConsent, ConsentUnset },
		"past its ceiling": func(_ *Row, a *Account) { a.Credits.DisplayUntil = q2In(0) },
	} {
		if got := timeline(q2Now, change)[0].Balance; got != nil {
			t.Errorf("%s: got %+v", name, got)
		}
	}
	// The words are written in the engine's own time zone, and the day joins them at its midnight.
	zone := time.FixedZone("test", 8*60*60)
	entries := timeline(q2Now.In(zone), func(*Row, *Account) {})
	if got := *entries[0].Balance; got != words("¥12.50", "last read 15:59", "上次成功 15:59") {
		t.Errorf("zone: got %+v", got)
	}
	midnight := time.Date(2026, 12, 16, 0, 0, 0, 0, zone)
	dated := words("¥12.50", "last read 12/15 15:59", "上次成功 12/15 15:59")
	found := false
	for _, entry := range entries[1:] {
		if entry.From.Equal(midnight) {
			found = entry.Balance != nil && *entry.Balance == dated
		}
	}
	if !found {
		t.Errorf("no dated entry at local midnight: %+v", entries)
	}
}
