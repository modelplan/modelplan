// SPDX-License-Identifier: MIT
package speed

import "time"

// LastUse is the model a session used last, with the effort and mode it ran at (#4252). Model is "" when nothing names
// one. Approx marks the dated fallback of a Codex session under no named model. Effort is "" when no dated request
// reports it. Fast is true only when the harness reported its fast mode; false says standard or not reported.
type LastUse struct {
	Model  string `json:"model"`
	Approx bool   `json:"approx"`
	Effort string `json:"effort"`
	Fast   bool   `json:"fast"`
}

// LastUse reads the session's newest dated request. A session without one on its last recorded day (an older ledger)
// names the model that day lists last, as the recent sessions do, and no effort: a day's sums date nothing.
func (s PerfSession) LastUse(now time.Time) LastUse {
	var lastDay SessionDay
	for _, d := range s.Days {
		if d.Day >= lastDay.Day && d.Day <= day(now) {
			lastDay = d
		}
	}
	model, effort, mode := lastDay.Model, "", ""
	var at time.Time
	for _, r := range s.LastRequests {
		if r.Model == "" || r.At.IsZero() || r.At.After(now) || r.At.Before(at) || day(r.At) < lastDay.Day {
			continue
		}
		at, model, effort, mode = r.At, r.Model, r.Effort, r.Speed
	}
	use := LastUse{Effort: effort, Fast: mode == "fast" || mode == "" && s.onlyFast(model)}
	use.Model, use.Approx = SessionModel(s.Source, model, lastDay.Day)
	return use
}

// onlyFast: every use of this model in the session was in fast mode, which settles the mode of a request recorded before
// its own was kept.
func (s PerfSession) onlyFast(model string) bool {
	found := false
	for _, d := range s.Days {
		if d.Model != model {
			continue
		}
		if d.Speed != "fast" {
			return false
		}
		found = true
	}
	return found
}
