// SPDX-License-Identifier: MIT
package blackbox

import (
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

const (
	parseNotice = "parse_failures"
	staleNotice = "stale_only"
)

var healthRoutes = []string{
	"codex/app-server", "codex/oauth",
	"zai/detected-key", "zai/pasted-key", "zai/provider-file", "zai/saved-login",
}

type HealthReport struct {
	Day    string                 `json:"day"`
	Routes map[string]RouteHealth `json:"routes"`
}

type RouteHealth struct {
	Rounds           int     `json:"rounds"`
	ParseFailures    int     `json:"parseFailures"`
	StaleOnly        int     `json:"staleOnly"`
	FieldTypeDrift   int     `json:"fieldTypeDrift"`
	WindowCountDrift int     `json:"windowCountDrift"`
	ValueRangeDrift  int     `json:"valueRangeDrift"`
	Notice           *Notice `json:"notice,omitempty"`
}

type Notice struct {
	Reason string `json:"reason"`
	Sample string `json:"sample"`
}

func healthRoute(r Record) string { return r.Provider + "/" + r.Route }

func staleOnly(r Record) bool { return r.Card == "stale" && r.CardWindows > 0 }

// A skipped refresh adds no observation. A failed dispatch with an attempted result
// can still leave the card stale even when the vendor never sends a response.
func healthRound(r Record) bool {
	return r.Skip == "" && (r.Windows != nil || len(r.Responses) != 0 || len(r.HTTP) != 0)
}

// Round types stored in the ring are masks of the kinds seen for each allow-listed
// field. They can describe mixed arrays without retaining any vendor values.
const (
	typeNull uint8 = 1 << iota
	typeBool
	typeInt
	typeFloat
	typeString
	typeArray
	typeObject
	allFieldTypes = typeNull | typeBool | typeInt | typeFloat | typeString | typeArray | typeObject
)

type healthSignals struct {
	Types      map[string]uint8
	OutOfRange bool
}

func (h *healthSignals) observe(key string, v any) {
	var kind uint8
	switch x := v.(type) {
	case nil:
		kind = typeNull
	case bool:
		kind = typeBool
	case json.Number:
		kind = typeInt
		if _, err := x.Int64(); err != nil {
			kind = typeFloat
		}
		switch key {
		case "percentage", "used_percent", "usedPercent":
			percent, err := x.Float64()
			h.OutOfRange = h.OutOfRange || err != nil || percent < 0 || percent > 100
		}
	case string:
		kind = typeString
	case []any:
		kind = typeArray
	case map[string]any:
		kind = typeObject
	}
	if h.Types == nil {
		h.Types = make(map[string]uint8)
	}
	h.Types[key] |= kind
}

// DailyHealth summarizes recorded attempts for the local day of at. A route with
// zero rounds has no coverage. The previous retained day can supply a baseline.
func DailyHealth(cache string, at time.Time) HealthReport {
	date := at.Format(time.DateOnly)
	report := HealthReport{Day: date, Routes: make(map[string]RouteHealth)}
	for _, route := range healthRoutes {
		report.Routes[route] = RouteHealth{}
	}
	if !Enabled(cache) {
		return report
	}
	type answerKey struct{ route, label string }
	types := make(map[answerKey]map[string]uint8)
	for _, r := range Records(cache, at) {
		route := healthRoute(r)
		stat, known := report.Routes[route]
		if !known || !healthRound(r) || r.At.After(at) {
			continue
		}
		var typeDrift, valueDrift bool
		for _, answer := range r.Responses {
			key := answerKey{route, answer.Label}
			last := types[key]
			if last == nil {
				last = make(map[string]uint8)
				types[key] = last
			}
			for field, mask := range answer.FieldTypes {
				if former := last[field]; former != 0 && former != mask {
					typeDrift = true
				}
				last[field] = mask
			}
			valueDrift = valueDrift || answer.OutOfRange
		}
		if r.At.In(at.Location()).Format(time.DateOnly) != date {
			continue
		}
		stat.Rounds++
		if r.Anomaly == "parse" {
			stat.ParseFailures++
		}
		if staleOnly(r) {
			stat.StaleOnly++
		}
		if typeDrift {
			stat.FieldTypeDrift++
		}
		if r.Anomaly == "window_change" {
			stat.WindowCountDrift++
		}
		if valueDrift {
			stat.ValueRangeDrift++
		}
		if r.Notice != "" && stat.Notice == nil {
			stat.Notice = &Notice{Reason: r.Notice, Sample: r.ID}
		}
		report.Routes[route] = stat
	}
	return report
}

// noticeFor runs under the ring lock only for a qualifying round. The notice
// is stored on its sample line, so retention and recording consent apply to both.
func noticeFor(cache, session string, rec Record, at time.Time) string {
	if !healthRound(rec) || (rec.Anomaly != "parse" && !staleOnly(rec)) {
		return ""
	}
	route := healthRoute(rec)
	today := rec.At.In(at.Location()).Format(time.DateOnly)
	if noticeDays(cache, session)[route] == today {
		return ""
	}
	var previous *Record
	for _, r := range Records(cache, at) {
		if healthRoute(r) != route || !healthRound(r) || r.At.After(rec.At) {
			continue
		}
		if r.Notice != "" && r.At.In(at.Location()).Format(time.DateOnly) == today {
			return ""
		}
		previous = &r
	}
	if previous == nil {
		return ""
	}
	if rec.Anomaly == "parse" && previous.Anomaly == "parse" {
		return parseNotice
	}
	if staleOnly(rec) && staleOnly(*previous) {
		return staleNotice
	}
	return ""
}

// One date per known route survives ring trimming within that day. It contains
// no sample ids or readings and is removed with the same opt-in session.
func noticeDaysPath(cache string) string { return filepath.Join(Dir(cache), "notice-days.json") }

type noticeLedger struct {
	Session string            `json:"session"`
	Days    map[string]string `json:"days"`
}

func readNoticeLedger(cache string) noticeLedger {
	var stored noticeLedger
	if b, err := os.ReadFile(noticeDaysPath(cache)); err == nil {
		_ = json.Unmarshal(b, &stored)
	}
	return stored
}

func noticeDays(cache, session string) map[string]string {
	stored := readNoticeLedger(cache)
	out := make(map[string]string)
	if stored.Session == session {
		for _, route := range healthRoutes {
			if _, err := time.Parse(time.DateOnly, stored.Days[route]); err == nil {
				out[route] = stored.Days[route]
			}
		}
	}
	return out
}

func pruneNoticeDays(cache string, at time.Time) {
	stored := readNoticeLedger(cache)
	before := len(stored.Days)
	cut := at.Add(-KeepFor).Format(time.DateOnly)
	for route, day := range stored.Days {
		if day <= cut {
			delete(stored.Days, route)
		}
	}
	if before == len(stored.Days) {
		return
	}
	if len(stored.Days) == 0 {
		_ = os.Remove(noticeDaysPath(cache))
		return
	}
	b, _ := json.Marshal(stored)
	_ = writeAtomic(noticeDaysPath(cache), b)
}

func rememberNotice(cache, session string, rec Record, at time.Time) {
	days := noticeDays(cache, session)
	days[healthRoute(rec)] = rec.At.In(at.Location()).Format(time.DateOnly)
	b, _ := json.Marshal(noticeLedger{Session: session, Days: days})
	prune(cache, at, len(b))
	_ = writeAtomic(noticeDaysPath(cache), b)
}
