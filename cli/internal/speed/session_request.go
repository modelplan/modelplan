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
	At     time.Time `json:"at"` // the request's end, UTC, to the minute like every other time in the ledger
}

// maxSessionRequests: the models one session keeps a newest request of.
const maxSessionRequests = 16

// noteRequest records q when it is as new as what the session holds of its model.
func (s *PerfSession) noteRequest(q request) {
	if q.end.IsZero() {
		return
	}
	next := SessionRequest{Model: q.cfg.model, Effort: q.cfg.effort, At: q.end.UTC().Truncate(time.Minute)}
	i := slices.IndexFunc(s.LastRequests, func(r SessionRequest) bool { return r.Model == next.Model })
	switch {
	case i < 0:
		s.LastRequests = append(s.LastRequests, next)
	case next.At.Before(s.LastRequests[i].At):
		return
	default:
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
	at := q.end.UTC().Truncate(time.Minute)
	s.LastRequests = slices.DeleteFunc(s.LastRequests, func(r SessionRequest) bool {
		return r.Model == q.cfg.model && r.Effort == q.cfg.effort && r.At.Equal(at)
	})
}
