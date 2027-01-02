// SPDX-License-Identifier: MIT
package quota

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/surfaces"
)

// #4697: a later reply with the weekly quota only leaves the month's amount with its own reading time. The
// hover card and the Deck's verdict say that it is old, whatever the week says (widget#card-monthly-amount-old).
func TestCodexOldMonthlyAmountBesideAFreshWeek(t *testing.T) {
	// The reply a minute ago carries the week alone. The month was read with the week that long ago.
	for _, tc := range []struct {
		name   string
		age    time.Duration
		used   float64
		en, zh string
	}{
		{"within the hour", 25 * time.Minute, 12.5,
			"Monthly use was 12.5 credits; read 25 min ago", "本月上次已用 12.5 点数；25 分钟前读到"},
		{"one credit", 25 * time.Minute, 1,
			"Monthly use was 1 credit; read 25 min ago", "本月上次已用 1 点数；25 分钟前读到"},
		{"from an hour on", 2 * time.Hour, 12.5,
			"Monthly use was 12.5 credits; Last read 06:00", "本月上次已用 12.5 点数；上次读数 06:00"},
		{"yesterday", 20 * time.Hour, 12.5,
			"Monthly use was 12.5 credits; Last read yesterday", "本月上次已用 12.5 点数；上次读数 昨天"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			account, card := oldMonthlyCard(t, tc.age, tc.used, acctNow.Add(12*24*time.Hour))
			// The Deck draws each window from this verdict, so both surfaces say the same of both.
			state := verdictStates(account)
			if state["monthly"] != rows.QuotaStateStale || state["weekly"] != rows.QuotaStateNormal {
				t.Fatalf("the Deck's verdict: %v", state)
			}
			got := oldMonthlyWords(t, card)
			if got.EN != tc.en || got.ZH != tc.zh {
				t.Errorf("hover card says %q / %q, want %q / %q", got.EN, got.ZH, tc.en, tc.zh)
			}
			if card.Dimmed || len(card.Windows) != 1 || card.ReadingState != "ok" {
				t.Errorf("the week stays as it is read now: %+v", card)
			}
		})
	}
	t.Run("read now", func(t *testing.T) {
		_, card := oldMonthlyCard(t, time.Minute, 12.5, acctNow.Add(12*24*time.Hour))
		if got := oldMonthlyWords(t, card); got != (rows.Text{}) {
			t.Errorf("an amount read now is not old: %+v", got)
		}
	})
	t.Run("after its reset", func(t *testing.T) {
		_, card := oldMonthlyCard(t, 25*time.Minute, 12.5, acctNow.Add(-time.Minute))
		if got := oldMonthlyWords(t, card); got != (rows.Text{}) {
			t.Errorf("a reset month has no amount: %+v", got)
		}
	})
}

// oldMonthlyCard takes a month's amount and a week from one reply, then the week alone from a later one, and draws
// what the app server would a minute after that.
func oldMonthlyCard(t *testing.T, age time.Duration, used float64, monthReset time.Time) (rows.Account, wire.SurfaceCard) {
	t.Helper()
	isolateHome(t)
	cache := t.TempDir()
	read := func(at time.Time, month string) {
		body := fmt.Sprintf(`{"rateLimits":{"primary":{"usedPercent":30,"windowDurationMins":10080,"resetsAt":%d}%s}}`,
			acctNow.Add(3*24*time.Hour).Unix(), month)
		var reply rlResponse
		if err := json.Unmarshal([]byte(body), &reply); err != nil {
			t.Fatal(err)
		}
		snap := snapFrom(&reply, at)
		reconcileCodexWindows(loadAccount(cache), snap, at, true)
		if err := save(cache, snap); err != nil {
			t.Fatal(err)
		}
	}
	read(acctNow.Add(-age), fmt.Sprintf(`,"individualLimit":{"used":%v,"resetsAt":%d}`, used, monthReset.Unix()))
	if age > time.Minute {
		read(acctNow.Add(-time.Minute), "")
	}
	report := Report{}
	applyAccount(&report, cache, acctNow)
	for i := range report.Accounts {
		Evaluate(&report.Accounts[i], acctNow)
	}
	in := consent.Capture().RowsInput(acctNow)
	in.Catalogue = []rows.CatalogueEntry{{ToolID: "codex", Detected: true, ReaderExists: true, Status: "detected"}}
	in.Consents = []rows.ConsentRecord{{ToolID: "codex", State: rows.ConsentAllowed}}
	AppendReportRows(&in, report, false)
	projection := rows.Build(in)
	if err := rows.Validate(in, projection); err != nil {
		t.Fatalf("projection invalid: %v", err)
	}
	out := surfaces.Build(surfaces.Input{Projection: projection, Now: acctNow, Zone: time.UTC,
		Params: wire.SurfacesQueryParams{Basis: wire.SurfaceBasisUsed}})
	for _, row := range out.Widget.Rows {
		if row.Card != nil && len(projection.Rows) == 1 && len(projection.Rows[0].Accounts) == 1 {
			return projection.Rows[0].Accounts[0], *row.Card
		}
	}
	t.Fatalf("no hover card: %+v", out.Widget.Rows)
	return rows.Account{}, wire.SurfaceCard{}
}

// verdictStates is each window's state in the account's verdict for the present instant: the month is the one
// with an amount of credits, the other window is the week.
func verdictStates(account rows.Account) map[string]rows.QuotaState {
	kind := map[string]string{}
	for _, w := range account.Windows {
		kind[w.ID] = "weekly"
		if w.UsedCredits != nil {
			kind[w.ID] = "monthly"
		}
	}
	states := map[string]rows.QuotaState{}
	for _, verdict := range account.QuotaDisplay {
		if verdict.From == nil || !verdict.From.After(acctNow) {
			for _, w := range verdict.Windows {
				states[kind[w.ID]] = w.State
			}
		}
	}
	return states
}

// oldMonthlyWords is the card's line for an old month as it is sent.
func oldMonthlyWords(t *testing.T, card wire.SurfaceCard) rows.Text {
	t.Helper()
	data, err := json.Marshal(card)
	if err != nil {
		t.Fatal(err)
	}
	var sent struct {
		OldMonthly struct {
			Text rows.Text `json:"text"`
		} `json:"oldMonthly"`
	}
	if err := json.Unmarshal(data, &sent); err != nil {
		t.Fatal(err)
	}
	return sent.OldMonthly.Text
}
