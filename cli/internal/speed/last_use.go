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
// names the model that day lists last, as the recent sessions do, and no effort: a day's sums date nothing. A time an
// older engine rounded down can be anywhere in its minute, so what the requests that may have ended last disagree on is
// not reported, and nothing at all when they name different models.
func (s PerfSession) LastUse(now time.Time) LastUse {
	var lastDay SessionDay
	for _, d := range s.Days {
		if d.Day >= lastDay.Day && d.Day <= day(now) {
			lastDay = d
		}
	}
	var dated []SessionRequest
	var last SessionRequest // the one that begins last; of several that begin together, an exact one
	for _, r := range s.LastRequests {
		if r.Model == "" || r.At.IsZero() || r.At.After(now) || day(r.At) < lastDay.Day {
			continue
		}
		dated = append(dated, r)
		if r.At.After(last.At) || r.At.Equal(last.At) && !r.MinuteOnly() {
			last = r
		}
	}
	model, effort, mode := lastDay.Model, last.Effort, last.Speed
	if len(dated) > 0 {
		model = last.Model
	}
	for _, r := range dated {
		end := r.At
		if r.MinuteOnly() {
			end = end.Add(time.Minute - time.Nanosecond)
		}
		if end.Before(last.At) {
			continue // surely older than the last one
		}
		if r.Model != last.Model {
			return LastUse{}
		}
		if r.Effort != last.Effort {
			effort = ""
		}
		if r.Speed != last.Speed {
			mode = ""
		}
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
