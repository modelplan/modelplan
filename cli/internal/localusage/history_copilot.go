// SPDX-License-Identifier: MIT
package localusage

import (
	"encoding/json"
	"errors"
	"math"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

// The receipt and span rules match ccusage@cb29be0f, @97da84e9, @3f1c6fea
// and @174d0c6c (rust/adapters/copilot). Only the bounded, keyed evidence
// below survives a refresh. The exporter is never started by this reader.
type copilotRecord struct {
	Snapshot   string           `json:"snapshot,omitempty"`
	Kind       string           `json:"kind"`
	At         time.Time        `json:"at"`
	StartAt    *time.Time       `json:"startAt,omitempty"`
	Session    string           `json:"session,omitempty"`
	Trace      string           `json:"trace,omitempty"`
	Span       string           `json:"span,omitempty"`
	Service    string           `json:"service,omitempty"`
	Response   string           `json:"response,omitempty"`
	Sequence   int64            `json:"sequence,omitempty"`
	Credits    *int64           `json:"nanoAiu,omitempty"`
	Calls      *int64           `json:"calls,omitempty"`
	Watermarks map[string]int64 `json:"watermarks,omitempty"`
}

// copilotResidual marks recovered credits that no call accounts for. Such an
// entry carries a cost and a placeholder zero total, not a token observation.
const copilotResidual = "residual"

func (c copilotRecord) keyed(a HistoryAccess) *copilotRecord {
	key := func(domain, raw string) string {
		if raw == "" || len(raw) > 256 {
			return ""
		}
		return historyHash(a.Key, "history/copilot/"+a.ProfileRef+"/"+domain, raw)
	}
	c.Session = key("session", c.Session)
	c.Trace = key("trace", c.Trace)
	c.Span = key("span", c.Span)
	c.Service = key("service", c.Service)
	c.Response = key("response", c.Response)
	if len(c.Watermarks) > 0 {
		watermarks := make(map[string]int64, len(c.Watermarks))
		for raw, n := range c.Watermarks {
			if id := key("session", raw); id != "" && n > 0 {
				watermarks[id] = n
			}
		}
		c.Watermarks = watermarks
	}
	return &c
}

func copilotModel(id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	return historyModel(strings.TrimSuffix(strings.TrimSuffix(id, "-1m-internal"), "-1m"))
}

type copilotTokens struct {
	Input     *int64 `json:"inputTokens"`
	Output    *int64 `json:"outputTokens"`
	Read      *int64 `json:"cacheReadTokens"`
	Write     *int64 `json:"cacheWriteTokens"`
	Reasoning *int64 `json:"reasoningTokens"`
	Total     *int64 `json:"totalTokens"`
}

func (t copilotTokens) counts() HistoryCounts {
	// This history API exposes the source counters, including overlapping
	// cache and reasoning fields. The recorded cost already accounts for them.
	return HistoryCounts{Input: t.Input, Output: t.Output, CacheRead: t.Read, CacheWrite: t.Write, Reasoning: t.Reasoning, Total: t.Total}
}

func copilotNum(n *int64) int64 {
	if n == nil {
		return 0
	}
	return *n
}

func copilotNonnegative(n *int64) *int64 {
	if n == nil || *n < 0 {
		return nil
	}
	return n
}

func decodeCopilotEvent(data []byte, state *historyDecodeState, session string) ([]historyDatum, error) {
	var head struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(data, &head) != nil {
		return nil, errors.New("unsupported history")
	}
	switch head.Type {
	case "session.start", "session.usage_record", "session.shutdown", "session.usage_checkpoint":
	default:
		return nil, nil
	}
	var event struct {
		ID   string          `json:"id"`
		Type string          `json:"type"`
		At   json.RawMessage `json:"timestamp"`
		Data struct {
			// The CLI leaves usage.apiCallId out when it equals
			// usage.accounting.usageId (session-events schema, 1.0.129).
			FromUsageID bool `json:"apiCallIdFromUsageId"`
			Usage       *struct {
				copilotTokens
				Model      string `json:"model"`
				Service    string `json:"serviceRequestId"`
				Response   string `json:"apiCallId"`
				Accounting struct {
					Session  string `json:"sourceSessionId"`
					Sequence int64  `json:"sequence"`
					ID       string `json:"usageId"`
				} `json:"accounting"`
				Billing struct {
					Credits *int64 `json:"totalNanoAiu"`
				} `json:"copilotUsage"`
			} `json:"usage"`
			Models map[string]struct {
				Tokens   copilotTokens `json:"usage"`
				Credits  *int64        `json:"totalNanoAiu"`
				Requests struct {
					Count *int64 `json:"count"`
				} `json:"requests"`
			} `json:"modelMetrics"`
			Credits    *int64           `json:"totalNanoAiu"`
			Watermarks map[string]int64 `json:"usageAccountingWatermarks"`
		} `json:"data"`
	}
	if json.Unmarshal(data, &event) != nil || len(event.Data.Models) > 256 || len(event.Data.Watermarks) > 256 {
		return nil, errors.New("unsupported history")
	}
	at := historyStamp(event.At)
	switch event.Type {
	case "session.start":
		state.StartAt = &at
	case "session.usage_record":
		u := event.Data.Usage
		if u == nil || copilotModel(u.Model) == "" || (event.ID == "" && u.Accounting.Sequence <= 0) {
			return nil, nil
		}
		source := u.Accounting.Session
		seq := u.Accounting.Sequence
		if source == "" || len(source) > 256 || seq <= 0 {
			source, seq = session, 0
		}
		response := u.Response
		if response == "" && event.Data.FromUsageID {
			response = u.Accounting.ID
		}
		one := int64(1)
		return []historyDatum{{ID: event.ID, At: at, Model: copilotModel(u.Model), Counts: u.counts(),
			Copilot: &copilotRecord{Kind: "receipt", At: at, Session: source, Sequence: seq, Service: u.Service, Response: response, Credits: copilotNonnegative(u.Billing.Credits), Calls: &one}}}, nil
	case "session.shutdown", "session.usage_checkpoint":
		kind := "checkpoint"
		if event.Type == "session.shutdown" {
			kind = "shutdown"
		}
		record := copilotRecord{Kind: kind, Session: session, At: at, Credits: copilotNonnegative(event.Data.Credits), Watermarks: event.Data.Watermarks}
		rows := []historyDatum{{ID: event.ID + "/snapshot", At: at, Copilot: &record}}
		for id, m := range event.Data.Models {
			if kind != "shutdown" {
				break
			}
			model := copilotModel(id)
			if model == "" {
				continue
			}
			r := copilotRecord{Kind: "model", At: at, StartAt: state.StartAt, Session: session, Credits: copilotNonnegative(m.Credits), Calls: copilotNonnegative(m.Requests.Count)}
			d := historyDatum{ID: event.ID + "/model/" + id, At: at, Model: model, Counts: m.Tokens.counts(), Copilot: &r}
			rows = append(rows, d)
		}
		return rows, nil
	}
	return nil, nil
}

func decodeCopilotSpan(data []byte) ([]historyDatum, error) {
	var span struct {
		Type       string                     `json:"type"`
		Name       string                     `json:"name"`
		Trace      string                     `json:"traceId"`
		Span       string                     `json:"spanId"`
		Start      []int64                    `json:"startTime"`
		End        []int64                    `json:"endTime"`
		Attributes map[string]json.RawMessage `json:"attributes"`
	}
	if json.Unmarshal(data, &span) != nil {
		return nil, errors.New("unsupported history")
	}
	if span.Type != "span" {
		return nil, nil
	}
	attr := func(key string) string {
		var s string
		_ = json.Unmarshal(span.Attributes[key], &s)
		return s
	}
	number := func(keys ...string) *int64 {
		for _, key := range keys {
			var n *int64
			if json.Unmarshal(span.Attributes[key], &n) == nil && copilotNonnegative(n) != nil {
				return n
			}
		}
		return nil
	}
	op := attr("gen_ai.operation.name")
	if op != "chat" && (op != "" || !strings.HasPrefix(span.Name, "chat ")) {
		return nil, nil
	}
	model := copilotModel(attr("gen_ai.response.model"))
	if model == "" {
		model = copilotModel(attr("gen_ai.request.model"))
	}
	clock := span.End
	if len(clock) != 2 {
		clock = span.Start
	}
	if len(clock) != 2 || clock[0] <= 0 || clock[1] < 0 || clock[1] >= 1e9 {
		return nil, nil
	}
	at := time.Unix(clock[0], clock[1]).UTC()
	one := int64(1)
	tokens := copilotTokens{
		Input: number("gen_ai.usage.input_tokens"), Output: number("gen_ai.usage.output_tokens"),
		Read:      number("gen_ai.usage.cache_read.input_tokens"),
		Write:     number("gen_ai.usage.cache_creation.input_tokens", "gen_ai.usage.cache_creation_input_tokens"),
		Reasoning: number("gen_ai.usage.reasoning_tokens", "gen_ai.usage.reasoning.output_tokens"),
	}
	counts := tokens.counts()
	if total := number("gen_ai.usage.total_tokens", "gen_ai.usage.total"); total != nil {
		counts.Total = total
	}
	r := copilotRecord{Kind: "otel", At: at, Trace: span.Trace, Span: span.Span, Session: attr("gen_ai.conversation.id"),
		Service: attr("github.copilot.service_request_id"), Response: attr("gen_ai.response.id"), Calls: &one}
	if !counts.known() {
		if model == "" || r.Trace == "" {
			return nil, nil
		}
		r.Kind, r.Calls = "trace", nil
	}
	return []historyDatum{{At: at, Model: model, Counts: counts, Copilot: &r}}, nil
}

func copilotOTelPath(rel string) bool {
	return strings.HasPrefix(filepath.ToSlash(rel), "../otel/")
}

type copilotSnapshot struct {
	at     time.Time
	record *copilotRecord
	models []historyStored
}

func reconcileCopilot(entries map[string]historyStored) []historyStored {
	// Iterate in stable timestamp order so a later copy may enrich a record
	// while the earliest copy still supplies the counts and date.
	keys := make([]string, 0, len(entries))
	for key := range entries {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool {
		a, b := entries[keys[i]], entries[keys[j]]
		if a.Copilot != nil && b.Copilot != nil && !a.Copilot.At.Equal(b.Copilot.At) {
			return a.Copilot.At.Before(b.Copilot.At)
		}
		if (a.Copilot == nil) != (b.Copilot == nil) {
			return a.Copilot == nil
		}
		return keys[i] < keys[j]
	})

	modelByTrace, sessionByTrace := map[string]string{}, map[string]string{}
	addTraceValue := func(index map[string]string, trace, value string) {
		if trace != "" && value != "" {
			if prior, seen := index[trace]; seen && prior != value {
				index[trace] = ""
			} else {
				index[trace] = value
			}
		}
	}
	for _, key := range keys {
		e := entries[key]
		if r := e.Copilot; r != nil && (r.Kind == "otel" || r.Kind == "trace") {
			addTraceValue(modelByTrace, r.Trace, e.Model)
			addTraceValue(sessionByTrace, r.Trace, r.Session)
		}
	}
	var out, receipts, spans []historyStored
	seenReceipts := map[string]int{}
	seenSpans := map[string]int{}
	seenCalls := map[string]bool{}
	newFiles := map[string]bool{}
	models := map[string][]historyStored{}
	snapshots := map[string][]copilotSnapshot{}
	for _, key := range keys {
		e := entries[key]
		if e.Copilot != nil {
			newFiles[e.File] = true
		}
	}
	for _, key := range keys {
		e := entries[key]
		r := e.Copilot
		if r == nil {
			if !newFiles[e.File] {
				out = append(out, e)
			}
			continue
		}
		switch r.Kind {
		case "receipt":
			if r.Session != "" && r.Sequence > 0 {
				id := r.Session + "/" + strconv.FormatInt(r.Sequence, 10)
				if i, found := seenReceipts[id]; found {
					old := &receipts[i]
					c := *old.Copilot
					if c.Credits != nil && r.Credits != nil && *c.Credits != *r.Credits {
						c.Credits = nil
					}
					if c.Service == "" {
						c.Service = r.Service
					}
					if c.Response == "" {
						c.Response = r.Response
					}
					old.Copilot = &c
					continue
				}
				seenReceipts[id] = len(receipts)
			}
			receipts = append(receipts, e)
		case "otel":
			c := *r
			e.Copilot = &c
			if e.Model == "" {
				e.Model = modelByTrace[r.Trace]
			}
			if c.Session == "" {
				c.Session = sessionByTrace[r.Trace]
			}
			if c.Trace != "" && c.Span != "" {
				id := c.Trace + "/" + c.Span
				if i, found := seenSpans[id]; found {
					old := spans[i].Copilot
					if old.Service == "" {
						old.Service = c.Service
					}
					if old.Response == "" {
						old.Response = c.Response
					}
					if spans[i].Model == "" {
						spans[i].Model = e.Model
					}
					continue
				}
				seenSpans[id] = len(spans)
			}
			spans = append(spans, e)
		case "model":
			models[r.Snapshot] = append(models[r.Snapshot], e)
		case "shutdown", "checkpoint":
			snapshots[r.Session] = append(snapshots[r.Session], copilotSnapshot{at: r.At, record: r})
		}
	}
	for _, list := range snapshots {
		for i := range list {
			list[i].models = models[list[i].record.Snapshot]
		}
	}
	// Response IDs can denote a multi-call turn. Only matching model and
	// token buckets within the same trace identify a response-only re-export.
	callKey := func(e historyStored) string {
		r := e.Copilot
		if r.Service != "" && e.Model != "" {
			return "service/" + r.Service + "/" + e.Model
		}
		if r.Trace != "" && r.Response != "" && e.Model != "" {
			return "response/" + r.Trace + "/" + r.Response + "/" + e.Model + "/" + kimiSignature(0, e.HistoryCounts)
		}
		return ""
	}
	byService, byResponse := map[string][]int{}, map[string][]int{}
	used := make([]bool, len(spans))
	for i, e := range spans {
		if k := callKey(e); k != "" {
			if seenCalls[k] {
				used[i] = true
				continue
			}
			seenCalls[k] = true
		}
		r := e.Copilot
		if r.Service != "" {
			byService[e.Model+"/"+r.Service] = append(byService[e.Model+"/"+r.Service], i)
		}
		if r.Response != "" {
			byResponse[e.Model+"/"+r.Response] = append(byResponse[e.Model+"/"+r.Response], i)
		}
	}
	nearest := func(matches []int, receipt historyStored) bool {
		best, distance := -1, time.Duration(math.MaxInt64)
		receiptService := receipt.Copilot.Service
		for _, i := range matches {
			spanService := spans[i].Copilot.Service
			// A response can cover several calls, each with its own service ID.
			if used[i] || (receiptService != "" && spanService != "" && receiptService != spanService) {
				continue
			}
			d := spans[i].At.Sub(receipt.At).Abs()
			if best < 0 || d < distance {
				best, distance = i, d
			}
		}
		if best < 0 {
			return false
		}
		used[best] = true
		return true
	}
	unmatched := make([]historyStored, 0, len(receipts))
	receiptBySession := map[string][]historyStored{}
	for _, e := range receipts {
		r := e.Copilot
		receiptBySession[r.Session] = append(receiptBySession[r.Session], e)
		if r.Service == "" || !nearest(byService[e.Model+"/"+r.Service], e) {
			unmatched = append(unmatched, e)
		}
		out = append(out, e)
	}
	for _, e := range unmatched {
		r := e.Copilot
		if r.Response != "" {
			nearest(byResponse[e.Model+"/"+r.Response], e)
		}
	}
	otelBySession := map[string][]historyStored{}
	for i, e := range spans {
		if !used[i] {
			otelBySession[e.Copilot.Session] = append(otelBySession[e.Copilot.Session], e)
			out = append(out, e)
		}
	}
	creditIndex := copilotCreditIndex(receiptBySession)
	for session, list := range snapshots {
		out = append(out, copilotSnapshots(list, session, receiptBySession, creditIndex, otelBySession[session])...)
	}
	return out
}

func copilotSnapshots(list []copilotSnapshot, session string, calls map[string][]historyStored, credits map[string][]copilotCreditPrefix, unmatched []historyStored) []historyStored {
	var out []historyStored
	previous := map[string]historyStored{}
	var accounted int64
	var boundaries []struct {
		at   time.Time
		left int64
	}
	complete, hasCheckpoint, recordsStarted := len(unmatched) == 0, false, false
	var firstReceipt time.Time
	if rs := calls[session]; len(rs) > 0 {
		firstReceipt = rs[0].Copilot.At
	}
	for _, snap := range list {
		if snap.at.IsZero() {
			continue
		}
		r := snap.record
		hasCheckpoint = hasCheckpoint || r.Kind == "checkpoint"
		recordsStarted = recordsStarted || len(r.Watermarks) > 0 || (!firstReceipt.IsZero() && !snap.at.Before(firstReceipt))
		if r.Credits == nil {
			complete = false
		}
		for _, model := range snap.models {
			if model.Copilot.Credits == nil {
				complete = false
			}
		}
		if r.Kind == "shutdown" && !recordsStarted {
			for _, e := range snap.models {
				// When there is a matching exporter series, its per-call
				// observations supply the tokens. Keep the recorded credit
				// delta, since the exporter contains no billed credits.
				prior, seen := previous[e.Model]
				previous[e.Model] = e
				current := *e.Copilot
				e.Copilot = &current
				if seen {
					e.HistoryCounts = copilotDelta(e.HistoryCounts, prior.HistoryCounts)
					current.Credits = copilotDeltaCount(current.Credits, prior.Copilot.Credits)
					current.Calls = copilotDeltaCount(current.Calls, prior.Copilot.Calls)
				}
				for _, span := range unmatched {
					if span.Model == e.Model && !span.At.After(snap.at) && (!seen || span.At.After(prior.Copilot.At)) {
						e.HistoryCounts = copilotSubtractSpan(e.HistoryCounts, span.HistoryCounts)
						current.Calls = copilotSubtractCount(current.Calls, span.Copilot.Calls)
					}
				}
				if current.Credits != nil && *current.Credits <= math.MaxInt64-accounted {
					accounted += *current.Credits
				} else {
					complete = false
				}
				if e.HistoryCounts.known() || current.Credits != nil || current.Calls != nil {
					out = append(out, e)
				}
			}
		}
		if !complete {
			continue
		}
		covered, valid := copilotCoveredCredits(r, calls[session], credits)
		if !valid || accounted > *r.Credits || covered > *r.Credits-accounted {
			complete = false
			continue
		}
		boundaries = append(boundaries, struct {
			at   time.Time
			left int64
		}{snap.at, *r.Credits - accounted - covered})
	}
	if !complete || !hasCheckpoint {
		return out
	}
	// A later snapshot may account for credits whose first model data was
	// missing. Only the residual that persists at every later boundary counts.
	for i := len(boundaries) - 2; i >= 0; i-- {
		boundaries[i].left = min(boundaries[i].left, boundaries[i+1].left)
	}
	var prior int64
	for _, b := range boundaries {
		if b.left <= prior {
			continue
		}
		n, zero := b.left-prior, int64(0)
		out = append(out, historyStored{At: b.at, Model: "unknown", HistoryCounts: HistoryCounts{Total: &zero}, Copilot: &copilotRecord{Kind: copilotResidual, Credits: &n}})
		prior = b.left
	}
	return out
}

type copilotCreditPrefix struct {
	latest time.Time
	total  int64
}

func copilotCreditIndex(calls map[string][]historyStored) map[string][]copilotCreditPrefix {
	out := make(map[string][]copilotCreditPrefix, len(calls))
	for source, entries := range calls {
		bySequence := make(map[int64]*copilotRecord, len(entries))
		for _, e := range entries {
			if e.Copilot.Sequence > 0 {
				bySequence[e.Copilot.Sequence] = e.Copilot
			}
		}
		var prefix copilotCreditPrefix
		for seq := int64(1); seq <= int64(len(bySequence)); seq++ {
			call := bySequence[seq]
			if call == nil || call.At.IsZero() || call.Credits == nil || *call.Credits > math.MaxInt64-prefix.total {
				break
			}
			if call.At.After(prefix.latest) {
				prefix.latest = call.At
			}
			prefix.total += *call.Credits
			out[source] = append(out[source], prefix)
		}
	}
	return out
}

func copilotCoveredCredits(snapshot *copilotRecord, own []historyStored, credits map[string][]copilotCreditPrefix) (int64, bool) {
	var sum int64
	for source, watermark := range snapshot.Watermarks {
		history := credits[source]
		if watermark > int64(len(history)) {
			return 0, false
		}
		p := history[watermark-1]
		if p.latest.After(snapshot.At) || p.total > math.MaxInt64-sum {
			return 0, false
		}
		sum += p.total
	}
	// Every receipt of this session before the boundary must be included.
	// This also rejects missing watermarks and receipts with no sequence.
	known := sort.Search(len(own), func(i int) bool { return own[i].Copilot.At.After(snapshot.At) })
	if known == 0 {
		return sum, true
	}
	session := own[0].Copilot.Session
	return sum, int64(known) == snapshot.Watermarks[session]
}

func copilotDeltaCount(current, previous *int64) *int64 {
	if current == nil || previous == nil {
		return nil
	}
	n := *current
	if n >= *previous {
		n -= *previous
	}
	return &n
}

func copilotDelta(c, p HistoryCounts) HistoryCounts {
	delta := func(a, b *int64) *int64 {
		if b == nil {
			return a
		}
		return copilotDeltaCount(a, b)
	}
	return copilotAdjust(c, p, delta)
}

func copilotSubtractCount(a, b *int64) *int64 {
	if a == nil || b == nil {
		return a
	}
	n := max(0, *a-*b)
	return &n
}

func copilotSubtractSpan(c, p HistoryCounts) HistoryCounts {
	return copilotAdjust(c, p, copilotSubtractCount)
}

func copilotAdjust(c, p HistoryCounts, f func(*int64, *int64) *int64) HistoryCounts {
	return HistoryCounts{
		Input: f(c.Input, p.Input), Output: f(c.Output, p.Output),
		CacheRead: f(c.CacheRead, p.CacheRead), CacheWrite: f(c.CacheWrite, p.CacheWrite),
		Reasoning: f(c.Reasoning, p.Reasoning), Total: f(c.Total, p.Total),
	}
}
