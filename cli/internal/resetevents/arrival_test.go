// SPDX-License-Identifier: MIT
package resetevents

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestAccountResetArrival(t *testing.T) {
	now := time.Date(2026, 12, 26, 23, 0, 0, 0, time.UTC)
	week := 7 * 24 * time.Hour
	first := now.Add(-90 * time.Minute)
	second := now.Add(-5 * time.Minute)
	recordOf := func(id, kind, status, confirms string, post time.Time) json.RawMessage {
		data, err := json.Marshal(record{ID: id, Provider: "openai", EventType: kind, Status: status, PublishedAt: post, Confirms: confirms})
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	ann := func(id string, post time.Time) json.RawMessage {
		return recordOf(id, "direct_reset_announced", "upstream-announced", "", post)
	}
	a := ann("first", now.Add(-23*time.Hour))
	b := ann("second", now.Add(-10*time.Minute))
	confirm := func(at time.Time) json.RawMessage {
		return recordOf("confirmation", "direct_reset_reported_complete", "upstream-confirmed", "first", at)
	}
	credit := recordOf("voucher", "reset_credit_issued", "upstream-announced", "", now.Add(-24*time.Hour))
	ref := "account-one"
	projection := rows.Projection{Rows: []rows.Row{{ID: "codex", Kind: rows.KindTool, Accounts: []rows.Account{{SubscriptionRef: &ref}}}}}
	read := func(at, reset time.Time) quota.ResetReading {
		return quota.ResetReading{Kind: "weekly", At: at, Reset: reset, Minutes: 10080}
	}
	accountFor := func(readings []quota.ResetReading) quota.Account {
		last := readings[len(readings)-1]
		used := 20.0
		return quota.Account{
			Source: "codex", Subscription: &quota.Binding{Status: "verified", Ref: ref}, ResetReadings: readings,
			Windows: []quota.Window{{Kind: "weekly", WindowMinutes: 10080, ResetMode: "fixed", ObservedAt: last.At, ResetsAt: &last.Reset, UsedPercent: &used}},
		}
	}
	old := read(now.Add(-2*time.Hour), now.Add(3*24*time.Hour))
	landed := read(now, first.Add(week))
	regular := read(now.Add(-2*time.Hour), first)
	middle := read(now.Add(-time.Hour), first.Add(week))
	again := read(now, second.Add(week))
	unchanged := read(now, old.Reset)
	for _, tc := range []struct {
		name        string
		records     []json.RawMessage
		readings    []quota.ResetReading
		change      func(*quota.Account)
		state       string
		at          time.Time
		secondState string
	}{
		{"unconfirmed", []json.RawMessage{a}, []quota.ResetReading{old, landed}, nil, Arrived, first, ""},
		{"confirmation later", []json.RawMessage{a, confirm(now)}, []quota.ResetReading{old, landed}, nil, Arrived, first, ""},
		{"confirmation first", []json.RawMessage{a, confirm(now.Add(-2 * time.Hour))}, []quota.ResetReading{old, landed}, nil, Arrived, first, ""},
		{"regular", []json.RawMessage{a}, []quota.ResetReading{regular, landed}, nil, NotArrived, time.Time{}, ""},
		{"one restart", []json.RawMessage{b, a}, []quota.ResetReading{old, landed}, nil, Arrived, first, NotArrived},
		{"second early", []json.RawMessage{b, a}, []quota.ResetReading{old, middle, again}, nil, Arrived, first, Arrived},
		{"post-reset baseline", []json.RawMessage{a}, []quota.ResetReading{middle, landed}, nil, CannotTell, time.Time{}, ""},
		{"post-reset baseline before a later restart", []json.RawMessage{a}, []quota.ResetReading{middle, again}, nil, Arrived, second, ""},
		{"unchanged", []json.RawMessage{a}, []quota.ResetReading{old, unchanged}, nil, NotArrived, time.Time{}, ""},
		{"no comparison", []json.RawMessage{a}, []quota.ResetReading{landed}, nil, CannotTell, time.Time{}, ""},
		{"missing", []json.RawMessage{a}, []quota.ResetReading{old, landed}, func(a *quota.Account) { a.Windows = nil }, CannotTell, time.Time{}, ""},
		{"stale", []json.RawMessage{a}, []quota.ResetReading{old, middle}, func(a *quota.Account) { a.Windows[0].Stale = true }, CannotTell, time.Time{}, ""},
		{"five hours", []json.RawMessage{a}, []quota.ResetReading{old, landed}, func(a *quota.Account) {
			a.Windows[0].WindowMinutes = 300
			for i := range a.ResetReadings {
				a.ResetReadings[i].Minutes = 300
			}
		}, CannotTell, time.Time{}, ""},
		{"banked", []json.RawMessage{credit, a}, []quota.ResetReading{old, landed}, nil, Arrived, first, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			account := accountFor(tc.readings)
			if tc.change != nil {
				tc.change(&account)
			}
			other := "account-two"
			local := projection
			local.Rows = slices.Clone(projection.Rows)
			local.Rows[0].Accounts = []rows.Account{{SubscriptionRef: &ref}, {SubscriptionRef: &other}}
			d := &digest.Digest{PublicationID: "0123456789abcdef01234567", Resets: tc.records}
			events, _ := Project(d, local, now)
			AttachArrivals(events, d.Resets, local, quota.Report{Accounts: []quota.Account{account}}, now)
			if len(events) == 0 || events[0].ID != "first" || len(events[0].Arrivals) != 2 {
				t.Fatalf("events: %+v", events)
			}
			if unknown := events[0].Arrivals[1]; unknown.SubscriptionRef != other || unknown.State != CannotTell || unknown.ArrivedAt != nil {
				t.Fatalf("second account: %+v", unknown)
			}
			got := events[0].Arrivals[0]
			if got.State != tc.state || got.SubscriptionRef != ref || (got.ArrivedAt != nil) != (!tc.at.IsZero()) || got.ArrivedAt != nil && !got.ArrivedAt.Equal(tc.at) {
				t.Fatalf("arrival: %+v", got)
			}
			if tc.secondState != "" {
				next := events[1].Arrivals[0]
				if next.State != tc.secondState || next.State == Arrived && !next.ArrivedAt.Equal(second) {
					t.Fatalf("second: %+v", next)
				}
			}
			if tc.name == "banked" && (events[1].Kind != KindResetCredit || len(events[1].Arrivals) != 0) {
				t.Fatal("banked credit got a direct arrival")
			}
			if tc.name == "unconfirmed" && events[0].Status != "announced" {
				t.Fatal("local arrival changed public state")
			}
		})
	}

	// The fallback has a later post for the same identity. The publication
	// must win even when the fallback also contains a second reset.
	duplicate := ann("first", now.Add(-time.Hour))
	published, _ := Project(&digest.Digest{PublicationID: "0123456789abcdef01234567", Resets: []json.RawMessage{a}}, projection, now)
	for _, tc := range []struct {
		name     string
		fallback []json.RawMessage
		readings []quota.ResetReading
		want     []time.Time
	}{
		{"fallback repeats publication", []json.RawMessage{duplicate}, []quota.ResetReading{old, landed}, []time.Time{first}},
		{"fallback repeats first of two", []json.RawMessage{duplicate, b}, []quota.ResetReading{old, middle, again}, []time.Time{first, second}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			account := accountFor(tc.readings)
			events := MergeFallback(published, ProjectFallback(tc.fallback, projection, now, NewMemo()), time.Time{})
			AttachArrivals(events, append([]json.RawMessage{a}, tc.fallback...), projection, quota.Report{Accounts: []quota.Account{account}}, now)
			if len(events) != len(tc.want) {
				t.Fatalf("events: %+v", events)
			}
			for i, at := range tc.want {
				answers := events[i].Arrivals
				if len(answers) != 1 || answers[0].State != Arrived || answers[0].ArrivedAt == nil || !answers[0].ArrivedAt.Equal(at) {
					t.Fatalf("event %s: %+v", events[i].ID, answers)
				}
			}
		})
	}
}
