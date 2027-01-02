package owndevices

import (
	"cmp"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"slices"
)

// Export takes a fresh admission and an explicit, local account mapping.
// A session's subscription may change over time. Returning "" omits unbound
// records instead of assigning old history to the currently active account.
func Export(device string, revision uint64, seen int64, view speed.PerfView, admission consent.Admission, alias func(session string, response speed.SessionResponse) string) (Snapshot, error) {
	if !view.OK || alias == nil {
		return Snapshot{}, ErrInvalid
	}
	s := Snapshot{Version: 1, Device: device, Revision: revision, Seen: seen, Records: []Record{}}
	for session, rows := range view.Admitted(admission).Ledger.UsageSessions {
		for _, row := range rows {
			sub := alias(session, row)
			if sub == "" || row.Buckets.Zero() {
				continue
			}
			if len(s.Records) >= MaxRecords {
				return Snapshot{}, ErrInvalid
			}
			r := Record{Subscription: sub, Tool: row.Source, Request: row.RequestKey, Tokens: row.Buckets.Sum()}
			if !row.At.IsZero() {
				r.At = row.At.Unix()
				if r.At <= 0 {
					return Snapshot{}, ErrInvalid
				}
			}
			s.Records = append(s.Records, r)
		}
	}
	slices.SortFunc(s.Records, func(a, b Record) int {
		return cmp.Or(cmp.Compare(a.Subscription, b.Subscription), cmp.Compare(a.Tool, b.Tool), cmp.Compare(a.At, b.At), cmp.Compare(a.Request, b.Request), cmp.Compare(a.Tokens, b.Tokens))
	})
	s.From, s.Through = bounds(s.Records)
	if err := s.Validate(); err != nil {
		return Snapshot{}, err
	}
	return s, nil
}
