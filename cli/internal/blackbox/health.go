// SPDX-License-Identifier: MIT
package blackbox

import (
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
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

// summarizeHealth uses the same retained rounds as diagnostics. A previous day's
// final observation can supply both the field baseline and the first failed round.
func summarizeHealth(records []Record, at time.Time) []HealthReport {
	type answerKey struct{ route, label string }
	types := make(map[answerKey]map[string]uint8)
	previous := make(map[string]Record)
	reports := make(map[string]map[string]RouteHealth)
	day := at.Format(time.DateOnly)
	cut := at.Add(-KeepFor).Format(time.DateOnly)
	for _, r := range records {
		route := healthRoute(r)
		if !knownHealthRoute(route) || !healthRound(r) || r.At.After(at) {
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
		prior := previous[route]
		previous[route] = r
		date := r.At.In(at.Location()).Format(time.DateOnly)
		if date <= cut || date >= day {
			continue
		}
		states := reports[date]
		if states == nil {
			states = make(map[string]RouteHealth, len(healthRoutes))
			for _, route := range healthRoutes {
				states[route] = RouteHealth{}
			}
			reports[date] = states
		}
		stat := states[route]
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
		if stat.Notice == nil {
			switch {
			case r.Anomaly == "parse" && prior.Anomaly == "parse":
				stat.Notice = &Notice{Reason: parseNotice, Sample: r.ID}
			case staleOnly(r) && staleOnly(prior):
				stat.Notice = &Notice{Reason: staleNotice, Sample: r.ID}
			}
		}
		states[route] = stat
	}
	var out []HealthReport
	for date, states := range reports {
		out = append(out, HealthReport{Day: date, Routes: states})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Day < out[j].Day })
	return out
}

func knownHealthRoute(route string) bool {
	for _, allowed := range healthRoutes {
		if route == allowed {
			return true
		}
	}
	return false
}

// One diagnostic artifact is refreshed on the first maintenance or append of
// each local day under the ring lock. Only completed days enter the export.
type dailyHealthFile struct {
	Session string         `json:"session"`
	Through string         `json:"through"`
	Reports []HealthReport `json:"reports,omitempty"`
}

func dailyHealthPath(cache string) string { return filepath.Join(Dir(cache), "daily-health.json") }

func loadDailyHealth(cache, session string) dailyHealthFile {
	f, err := os.Open(dailyHealthPath(cache))
	if err != nil {
		return dailyHealthFile{}
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, maxLine+1))
	var stored dailyHealthFile
	if err != nil || len(b) > maxLine || json.Unmarshal(b, &stored) != nil || stored.Session != session ||
		!validHealthDate(stored.Through) || len(stored.Reports) > 7 {
		return dailyHealthFile{}
	}
	through, _ := time.Parse(time.DateOnly, stored.Through)
	first := through.Add(-KeepFor).Format(time.DateOnly)
	for i, day := range stored.Reports {
		if !validHealthDate(day.Day) || day.Day < first || day.Day >= stored.Through || i > 0 && stored.Reports[i-1].Day >= day.Day ||
			len(day.Routes) != len(healthRoutes) {
			return dailyHealthFile{}
		}
		for route, stat := range day.Routes {
			if !knownHealthRoute(route) || !validHealthStats(stat) {
				return dailyHealthFile{}
			}
		}
	}
	return stored
}

func validHealthDate(s string) bool {
	date, err := time.Parse(time.DateOnly, s)
	return err == nil && date.Format(time.DateOnly) == s
}

func validHealthStats(stat RouteHealth) bool {
	if stat.Rounds < 0 || stat.Rounds > MaxBytes {
		return false
	}
	for _, count := range []int{stat.ParseFailures, stat.StaleOnly, stat.FieldTypeDrift, stat.WindowCountDrift, stat.ValueRangeDrift} {
		if count < 0 || count > stat.Rounds {
			return false
		}
	}
	n := stat.Notice
	return n == nil || hexID.MatchString(n.Sample) && ((n.Reason == parseNotice && stat.ParseFailures > 0) ||
		(n.Reason == staleNotice && stat.StaleOnly > 0))
}

func maintainDailyHealth(cache, session string, at time.Time) {
	if session == "" || Session(cache) != session {
		return
	}
	stored := loadDailyHealth(cache, session)
	today := at.Format(time.DateOnly)
	if stored.Through == today {
		return
	}
	cut := at.Add(-KeepFor).Format(time.DateOnly)
	byDate := make(map[string]HealthReport)
	for _, day := range summarizeHealth(Records(cache, at), at) {
		byDate[day.Day] = day
	}
	for _, day := range stored.Reports {
		if day.Day > cut && day.Day < today {
			byDate[day.Day] = day // previously closed totals survive ring trimming
		}
	}
	stored = dailyHealthFile{Session: session, Through: today}
	for _, day := range byDate {
		stored.Reports = append(stored.Reports, day)
	}
	sort.Slice(stored.Reports, func(i, j int) bool { return stored.Reports[i].Day < stored.Reports[j].Day })
	b, err := json.Marshal(stored)
	if err != nil || Session(cache) != session {
		return
	}
	path := dailyHealthPath(cache)
	existing := map[string]bool{path: true}
	if folderBytes(cache, existing)+len(b) > MaxBytes {
		prune(cache, at, len(b))
	}
	if folderBytes(cache, existing)+len(b) <= MaxBytes {
		_ = writeAtomic(path, b)
	}
}

// exportedHealth uses only sample references that the export can resolve.
func exportedHealth(reports []HealthReport, records []Record) []HealthReport {
	samples := make(map[string]string, len(records))
	for _, r := range records {
		samples[r.ID] = healthRoute(r)
	}
	for _, day := range reports {
		for route, stat := range day.Routes {
			if stat.Notice != nil && samples[stat.Notice.Sample] != route {
				stat.Notice = nil
				day.Routes[route] = stat
			}
		}
	}
	return reports
}
