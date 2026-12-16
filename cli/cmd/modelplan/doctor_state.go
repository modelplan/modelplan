// SPDX-License-Identifier: MIT
package main

import (
	"encoding/json"
	"regexp"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/store"
)

var doctorPublicationID = regexp.MustCompile(`^[0-9a-f]{24}$`)

// doctorState is the publication state modelplan doctor prints (output users copy into reports). Every base is
// reduced to DisplayBase and every stored error to a generic line, for the displayed source and for each other
// source the cache keeps (macrevb-1515-1); other sources show only their schedule, never their raw key or ETag.
func doctorState(s store.State) map[string]any {
	top := s
	top.Sources = nil
	top.OtherBase, top.OtherAttemptAt, top.OtherNextCheckAt, top.OtherFailures = "", time.Time{}, time.Time{}, 0
	top.Base = publication.DisplayBase(top.Base)
	if top.LastError != "" {
		top.LastError = store.CleanLastError(top.LastError) // a fixed class, never saved text
	}
	out := map[string]any{}
	b, _ := json.Marshal(top)
	_ = json.Unmarshal(b, &out)

	others := map[string]store.State{}
	for k, v := range s.Sources {
		others[k] = v
	}
	if s.OtherBase != "" {
		if _, ok := others[s.OtherBase]; !ok {
			others[s.OtherBase] = publication.StateFor(s, s.OtherBase)
		}
	}
	var sources []map[string]any
	for k, o := range others {
		e := map[string]any{"base": publication.DisplayBase(k)}
		if doctorPublicationID.MatchString(o.PublicationID) {
			e["publicationId"] = o.PublicationID
		}
		for name, t := range map[string]time.Time{"checkedAt": o.CheckedAt, "nextCheckAt": o.NextCheckAt, "lastAttemptAt": o.LastAttemptAt} {
			if !t.IsZero() {
				e[name] = t
			}
		}
		if o.Failures > 0 {
			e["failures"] = o.Failures
		}
		if o.LastError != "" {
			e["lastError"] = "previous sync failed"
		}
		sources = append(sources, e)
	}
	sort.Slice(sources, func(i, j int) bool { return sources[i]["base"].(string) < sources[j]["base"].(string) })
	if len(sources) > 0 {
		out["sources"] = sources
	}
	return out
}
