// SPDX-License-Identifier: MIT
package speed

import (
	"slices"
	"time"
)

// SessionRequest is a session's newest request of one model, dated exactly: the only recorded proof of which effort
// the model ran at last (a day's sums date nothing). Effort is "" when the harness reported none.
//
// It lives on its session, so whatever removes or withholds the session (a withdrawn or forgotten source, a clear, a
// new grant, the age and size limits) does the same to it, also when an older engine does it.
type SessionRequest struct {
	Model  string    `json:"model"`
	Effort string    `json:"effort,omitempty"`
	Speed  string    `json:"speed,omitempty"` // the harness's fast mode; "" for the standard one, or in an entry from before it was kept
	At     time.Time `json:"at"`              // the request's end in UTC
	Exact  bool      `json:"exact,omitempty"` // distinguishes a new request at :00 from a rounded legacy entry
}

// MinuteOnly reports whether an older engine rounded the request's end down to the minute.
func (r SessionRequest) MinuteOnly() bool {
	return !r.Exact && r.At.Equal(r.At.Truncate(time.Minute))
}

// maxSessionRequests bounds the request records a session keeps.
const maxSessionRequests = 16

// noteRequest records q when it is as new as what the session holds of its model.
func (s *PerfSession) noteRequest(q request) {
	if q.end.IsZero() {
		return
	}
	next := SessionRequest{Model: q.cfg.model, Effort: q.cfg.effort, Speed: q.cfg.speed, At: q.end.UTC(), Exact: true}
	minute := next.At.Truncate(time.Minute)
	legacy := slices.IndexFunc(s.LastRequests, func(r SessionRequest) bool {
		return r.Model == next.Model && r.MinuteOnly()
	})
	if legacy >= 0 {
		at := s.LastRequests[legacy].At
		if at.After(minute) {
			return
		}
		// A request within the legacy minute may have ended before or after the rounded one.
		if at.Before(minute) {
			s.LastRequests = slices.Delete(s.LastRequests, legacy, legacy+1)
		}
	}
	i := slices.IndexFunc(s.LastRequests, func(r SessionRequest) bool {
		return r.Model == next.Model && !r.MinuteOnly()
	})
	switch {
	case i < 0:
		s.LastRequests = append(s.LastRequests, next)
	case next.At.Before(s.LastRequests[i].At):
		return
	default:
		if next.At.Equal(s.LastRequests[i].At) && next.Effort != s.LastRequests[i].Effort {
			next.Effort = ""
		}
		if next.At.Equal(s.LastRequests[i].At) && next.Speed != s.LastRequests[i].Speed {
			next.Speed = ""
		}
		s.LastRequests[i] = next
	}
	if len(s.LastRequests) > maxSessionRequests {
		slices.SortStableFunc(s.LastRequests, func(a, b SessionRequest) int { return b.At.Compare(a.At) })
		s.LastRequests = s.LastRequests[:maxSessionRequests]
	}
}

// dropRequest takes out the record of a request that turned out to be another source's. What the session ran before it
// is not known any more.
func (s *PerfSession) dropRequest(q request) {
	s.LastRequests = slices.DeleteFunc(s.LastRequests, func(r SessionRequest) bool {
		at := q.end.UTC()
		if r.MinuteOnly() {
			at = at.Truncate(time.Minute)
		}
		return r.Model == q.cfg.model && r.Effort == q.cfg.effort && r.At.Equal(at)
	})
}
