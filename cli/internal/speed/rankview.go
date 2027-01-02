package speed

import (
	"github.com/modelplan/modelplan/cli/internal/toolid"
	"slices"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/tokenacct"
)

// Usage rankings (owner decision D470): every session and every project ranked by one measure, total tokens
// (input + output + cache, the ccusage definition), over today and the recent 7 and 30 local days. Each row
// carries its share of the window's total, an estimated ≈$ and its project kind. Nothing here is stored.

// RankCap: rows listed per window; the rest are summed into Other.
const RankCap = 200

// TokenSums is a row's tokens in a window. Total is the sum of every day whose parts are all known; Complete is
// false when some day was recorded before its input and cache sums were kept (that day then adds nothing to
// Total, never its output alone). Input, CacheRead and CacheWrite add only the days that have them.
type TokenSums struct {
	Total      int64 `json:"total"`
	Input      int64 `json:"input"`
	Output     int64 `json:"output"`
	CacheRead  int64 `json:"cacheRead"`
	CacheWrite int64 `json:"cacheWrite"`
	Complete   bool  `json:"complete"`
}

func (t *TokenSums) addDay(d SessionDay) {
	t.Output = sat(t.Output, max(0, d.ObservedOutputTokens))
	if total, ok := d.CompleteTotal(); ok {
		t.Total = sat(t.Total, total)
	} else {
		t.Complete = false
	}
	if d.Kinds != nil {
		for _, p := range []struct {
			from *int64
			to   *int64
		}{{d.Kinds.InputTokens, &t.Input}, {d.Kinds.CacheReadTokens, &t.CacheRead}, {d.Kinds.CacheWriteTokens, &t.CacheWrite}} {
			if p.from != nil && *p.from > 0 {
				*p.to = sat(*p.to, *p.from)
			}
		}
	}
}

func (t *TokenSums) merge(o TokenSums) {
	t.Total, t.Input, t.Output = sat(t.Total, o.Total), sat(t.Input, o.Input), sat(t.Output, o.Output)
	t.CacheRead, t.CacheWrite = sat(t.CacheRead, o.CacheRead), sat(t.CacheWrite, o.CacheWrite)
	t.Complete = t.Complete && o.Complete
}

func (t *TokenSums) addResponse(b tokenacct.Buckets) {
	t.Input = sat(t.Input, max(0, b.Input))
	t.CacheRead = sat(t.CacheRead, max(0, b.CacheRead))
	t.CacheWrite = sat(t.CacheWrite, max(0, b.CacheWrite))
	t.Output = sat(t.Output, sat(max(0, b.Output), max(0, b.Reasoning)))
	t.Total = sat(t.Total, b.Sum())
}

// Cost states: priced (every token has a price), partial (some do), unpriced (none; the cost is nil, never $0).
const (
	CostPriced   = "priced"
	CostPartial  = "partial"
	CostUnpriced = "unpriced"
)

// Cost is ≈USD for a row's window.
type Cost struct {
	USD            *float64 `json:"usd"`
	State          string   `json:"state"`
	approximate    bool
	pricedTokens   int64
	unpricedTokens int64
}

func (c *Cost) add(usd float64, tokens int64, priced bool) {
	if tokens <= 0 {
		return
	}
	if priced {
		c.pricedTokens = sat(c.pricedTokens, tokens)
		v := usd
		if c.USD != nil {
			v += *c.USD
		}
		c.USD = &v
	} else {
		c.unpricedTokens = sat(c.unpricedTokens, tokens)
	}
}

func (c Cost) PricedTokens() int64 { return c.pricedTokens }
func (c Cost) Approximate() bool   { return c.approximate }

func (c *Cost) merge(o Cost) {
	c.approximate = c.approximate || o.approximate
	c.pricedTokens, c.unpricedTokens = sat(c.pricedTokens, o.pricedTokens), sat(c.unpricedTokens, o.unpricedTokens)
	if o.USD != nil {
		v := *o.USD
		if c.USD != nil {
			v += *c.USD
		}
		c.USD = &v
	}
}

func (c *Cost) settle() {
	switch {
	case c.pricedTokens > 0 && c.unpricedTokens == 0:
		c.State = CostPriced
	case c.pricedTokens > 0:
		c.State = CostPartial
	default:
		c.State, c.USD = CostUnpriced, nil
	}
}

// UsageRow is one session or one project in a window.
type UsageRow struct {
	Ref    string `json:"ref"`
	Source string `json:"source"`
	// Sources: the tools of a project row's sessions, sorted; a session row has its own.
	Sources     []string `json:"sources"`
	ProjectRef  *string  `json:"projectRef"`
	ProjectKind string   `json:"projectKind"`
	Label       *string  `json:"label"`
	// Title: only one the person or the tool gave (TitleOrigin named).
	Title            *string     `json:"title"`
	TitleOrigin      TitleOrigin `json:"titleOrigin"`
	SubscriptionRef  *string     `json:"subscriptionRef"`
	SubscriptionRefs []string    `json:"subscriptionRefs"`
	FirstAt          time.Time   `json:"firstAt"`
	LastAt           time.Time   `json:"lastAt"`
	Sessions         int         `json:"sessions"`
	Running          bool        `json:"running"`
	Tokens           TokenSums   `json:"tokens"`
	// Share: of the window's total tokens, every row and the background reviews counted.
	Share float64 `json:"share"`
	// ShareOfAll and ShareOfSubscription (session rows only) state that share for display, taken before the list is
	// cut (token_share.go). ShareOfSubscription is nil for a session under no known account.
	ShareOfAll          TokenShare  `json:"shareOfAll"`
	ShareOfSubscription *TokenShare `json:"shareOfSubscription"`
	// LastUse: the model the session used last (session rows only).
	LastUse LastUse         `json:"lastUse"`
	Cost    Cost            `json:"cost"`
	Configs []SessionConfig `json:"configs"`
	// Model: the largest configuration's model, or the dated fallback with ModelApprox when it has none.
	Model       string `json:"model"`
	ModelApprox bool   `json:"modelApprox"`
}

// BackgroundReview folds the Codex background review runs (Auto Review) of a window into one row. They are a
// kind of session, never a model: their tokens count toward the window total, and their model is the dated
// fallback ccusage uses, shown approximate.
type BackgroundReview struct {
	Runs        int       `json:"runs"`
	Tokens      TokenSums `json:"tokens"`
	Share       float64   `json:"share"`
	Cost        Cost      `json:"cost"`
	Model       string    `json:"model"`
	ModelApprox bool      `json:"modelApprox"`
	LastAt      time.Time `json:"lastAt"`
}

// UsageWindow: the ranked sessions and projects of one window.
type UsageBinding struct {
	// Slots follow the same evidence as Tokens, before the session list is capped.
	Slots           []TokenSums
	Source          string
	SubscriptionRef string
	Reason          BindingReason
	Sessions        int
	Tokens          TokenSums
	Cost            Cost
}

type UsageWindow struct {
	// AllSessionRows are the window's sessions before the list is cut, in no particular order.
	AllSessionRows []UsageRow `json:"-"`

	Bindings []UsageBinding `json:"-"`
	Total    TokenSums      `json:"total"`
	Cost     Cost           `json:"cost"`
	Sessions int            `json:"sessions"`
	Projects int            `json:"projects"`
	// SessionRows and ProjectRows: at most RankCap rows each, by total tokens, largest first.
	// Running sessions have priority when selecting SessionRows. Other: the rest.
	SessionRows   []UsageRow                              `json:"sessionRows"`
	ProjectRows   []UsageRow                              `json:"projectRows"`
	OtherSessions UsageOther                              `json:"otherSessions"`
	OtherProjects UsageOther                              `json:"otherProjects"`
	Review        BackgroundReview                        `json:"review"`
	ProjectScopes []UsageProjectScope                     `json:"-"`
	UnboundModels map[UsageModelKey]UsageModelObservation `json:"-"`
}

// UsageProjectScope contains a subscription's projects and model observations before the listing cap.
type UsageProjectScope struct {
	SubscriptionRef string
	SessionCount    int
	Projects        []UsageRow
	Models          map[UsageModelKey]UsageModelObservation
}

type UsageModelKey struct{ Source, Model string }

// UsageModelObservation summarizes an observed model for one tool in a subscription window.
// Tokens counts only accounted tokens. A legacy output-only observation can have zero accounted tokens.
type UsageModelObservation struct {
	Tokens               int64
	Effort, EffortStatus string
	LastAt               time.Time
}

// UsageOther: the rows past the cap and usage without a retained session, summed.
// Count includes only omitted rows with known identities.
type UsageOther struct {
	Count  int       `json:"count"`
	Tokens TokenSums `json:"tokens"`
	Share  float64   `json:"share"`
	Cost   Cost      `json:"cost"`
}

// UsageRankings: today and the recent 7 and 30 local days.
type UsageRankings struct {
	Measure   string      `json:"measure"` // total-tokens
	Today     UsageWindow `json:"today"`
	Recent7d  UsageWindow `json:"recent7d"`
	Recent30d UsageWindow `json:"recent30d"`
}

// autoReviewFallbacks: the model Codex's Auto Review is priced as, by the date of the run (the newest model
// released on or before it). Ported from ccusage (codex-auto-review-fallbacks.json, rust/adapters/codex/src
// at aacb63f6).
var autoReviewFallbacks = []struct{ releasedOn, model string }{
	{"2026-07-30", "gpt-5.6-luna"},
	{"2026-03-05", "gpt-5.4"},
	{"2026-02-05", "gpt-5.3-codex"},
	{"2025-12-11", "gpt-5.2-codex"},
	{"2025-11-13", "gpt-5.1-codex"},
	{"2025-09-15", "gpt-5-codex"},
	{"2025-08-07", "gpt-5"},
}

// FallbackModel: the dated fallback model for a Codex row that has none, by local day (YYYY-MM-DD). A day
// before the first release uses the oldest entry.
func FallbackModel(dayStr string) string {
	for _, f := range autoReviewFallbacks {
		if dayStr >= f.releasedOn {
			return f.model
		}
	}
	return autoReviewFallbacks[len(autoReviewFallbacks)-1].model
}

// unnamedModel: a response the accounting parser read under no named model (it records the "unknown" sentinel,
// macrevb-1299-6).
func unnamedModel(m string) bool { return m == "" || m == "unknown" }

// reviewResponse: a Codex background run: a response under the Auto Review id, or one under no named model from a
// rollout that is no interactive session (Codex runs its reviews in rollouts of their own, which the session
// ledger skips). interactive: the response's rollout is a recorded session.
func reviewResponse(r SessionResponse, interactive bool) bool {
	return r.Source == "codex" && (r.Model == "codex-auto-review" || !interactive && unnamedModel(r.Model))
}

// Usage ranks every session and project over today, 7 and 30 days. p prices (nil: every cost is unpriced).
func (v PerfView) Usage(p Pricer) UsageRankings { return v.UsageCapped(p, RankCap) }

// UsageCapped is Usage listing at most limit rows per list (1..RankCap); the rest are summed into Other, so the
// totals and shares stay exact whatever the limit (the producer lowers it to keep its response bounded).
func (v PerfView) UsageCapped(p Pricer, limit int) UsageRankings {
	return v.UsageCappedWithProjectScopes(p, limit, nil)
}

// UsageCappedWithProjectScopes also ranks projects for each admitted subscription, using the full session window.
func (v PerfView) UsageCappedWithProjectScopes(p Pricer, limit int, admitted func(string) bool) UsageRankings {
	limit = min(max(limit, 1), RankCap)
	out := UsageRankings{Measure: "total-tokens"}
	if !v.OK {
		return out
	}
	running := map[string]bool{}
	for _, s := range v.LiveSessions() {
		if s.Status == "running" || s.InProgress {
			running[s.Ref] = true
		}
	}
	v = v.withoutReadImports()
	out.Today = v.usageWindow(windowFrom(v.Now, 1), p, running, limit, admitted)
	out.Recent7d = v.usageWindow(windowFrom(v.Now, 7), p, running, limit, admitted)
	out.Recent30d = v.usageWindow(windowFrom(v.Now, 30), p, running, limit, admitted)
	return out
}

// usageSlots indexes local days by calendar date, including across clock changes.
// Today uses response hours only. A day aggregate has no known hour.
type usageSlots struct {
	days map[string]int
	size int
}

func (slots usageSlots) add(series *[]TokenSums, date string, hour int, tokens TokenSums) {
	index := hour
	if slots.size != 24 {
		index = slots.days[date]
	}
	if index < 0 {
		return
	}
	if *series == nil {
		*series = make([]TokenSums, slots.size)
	}
	(*series)[index].merge(tokens)
}

func mergeSlots(dest *[]TokenSums, source []TokenSums) {
	if *dest == nil {
		*dest = source
		return
	}
	for i, value := range source {
		(*dest)[i].merge(value)
	}
}

func (slots usageSlots) response(series *[]TokenSums, r SessionResponse) {
	var tokens TokenSums
	tokens.addResponse(r.Buckets)
	slots.add(series, day(r.At), r.At.Local().Hour(), tokens)
}

func (v PerfView) usageWindow(from string, p Pricer, running map[string]bool, limit int, admitted func(string) bool) UsageWindow {
	w := UsageWindow{SessionRows: []UsageRow{}, ProjectRows: []UsageRow{}}
	w.Total.Complete = true
	sessions := []UsageRow{}
	models := map[string]map[UsageModelKey]UsageModelObservation{}
	bindings := map[[3]string]int{}
	unattributed := UsageOther{Tokens: TokenSums{Complete: true}}
	sessionDays := map[bindingDayKey]PerfRow{}
	sessionEndpoints := map[bindingDayKey]map[string]tokenacct.Buckets{}
	type responseKey struct {
		source, session string
		epoch           GrantEpoch
	}
	type scope struct {
		end          time.Time // responses up to then are the session's account's
		subscription string    // the recorded account
		ref          string    // the account as this view may name it
		reason       BindingReason
	}
	retained := map[responseKey]scope{}
	accounted := v.accountedSources()
	through := day(v.Now)
	slots := usageSlots{size: 24}
	if from != through {
		slots.days = map[string]int{}
		slots.size = 7
		if from == windowFrom(v.Now, 30) {
			slots.size = 5
		}
		for age := 0; age < 30; age++ {
			date := day(v.Now.Local().AddDate(0, 0, -age))
			index := 6 - age
			if slots.size == 5 {
				index = 4 - age/7
			}
			slots.days[date] = index
			if date == from {
				break
			}
		}
	}
	for _, s := range v.Ledger.Sessions {
		responseEnd := v.Now
		if accounted[s.Source] && s.SubscriptionRef != "" {
			responseEnd = s.attributedResponseEnd(v.Now)
		}
		ref := s.SubscriptionRef
		if admitted != nil && ref != "" && !admitted(ref) {
			ref = ""
		}
		retained[responseKey{s.Source, s.Key, bindingDayEpoch(s.GrantEpoch)}] = scope{responseEnd, s.SubscriptionRef, ref, s.PublishedBindingReason()}
		projectRef, projectLabel, kind := s.Project()
		row := UsageRow{Ref: s.Ref, Source: s.Source, Sources: []string{s.Source}, ProjectRef: refOrNil(projectRef), ProjectKind: kind,
			SubscriptionRef: refOrNil(ref), SubscriptionRefs: []string{}, FirstAt: s.FirstAt, LastAt: s.LastAt, Sessions: 1, Running: running[s.Ref]}
		row.Tokens.Complete = true
		var c configSums
		var last string
		for _, d := range s.Days {
			if d.Day < from || d.Day > through {
				continue
			}
			key := bindingDayKey{source: s.Source, day: d.Day, model: d.Model, effortStatus: d.EffortStatus, effort: d.Effort, speed: d.Speed, epoch: bindingDayEpoch(s.GrantEpoch)}
			sum := sessionDays[key]
			var kinds TokenKinds
			if d.Kinds != nil {
				kinds = *d.Kinds
			}
			sum.TokenKinds.add(kinds, sum.ObservedRequests == 0)
			sum.ObservedRequests += d.ObservedRequests
			sum.ObservedOutputTokens = sat(sum.ObservedOutputTokens, d.ObservedOutputTokens)
			sum.Slots = append(sum.Slots, d.Slots...)
			sessionDays[key] = sum
			for _, endpoint := range d.EndpointBuckets {
				providers := sessionEndpoints[key]
				if providers == nil {
					providers = map[string]tokenacct.Buckets{}
					sessionEndpoints[key] = providers
				}
				b := providers[endpoint.Provider]
				b.Add(endpoint.Buckets)
				providers[endpoint.Provider] = b
			}
			row.Tokens.addDay(d)
			c.add(d)
			if d.Day > last {
				last = d.Day
			}
		}
		var responseTokens TokenSums
		var series []TokenSums
		var hasResponses bool
		if accounted[s.Source] || !row.Tokens.Complete {
			responseTokens, hasResponses = v.responseTokens(s, from, responseEnd, slots, &series)
		}
		if admitted != nil {
			if s.SubscriptionRef == "" {
				w.UnboundModels = v.observeScopeModels(s, from, through, responseEnd, accounted[s.Source] && hasResponses, w.UnboundModels)
			} else if ref != "" {
				models[ref] = v.observeScopeModels(s, from, through, responseEnd, accounted[s.Source] && hasResponses, models[ref])
			}
		}
		// Response-accounted sources use the same partition for ranked rows
		// and bindings. A day total can overlap responses withheld by the
		// cutoff, even when no response remains in the subscription.
		if hasResponses {
			row.Tokens = responseTokens
		}
		if row.Tokens.Output == 0 && row.Tokens.Total == 0 {
			continue
		}
		row.Configs = c.top()
		row.Model, row.ModelApprox = rowModel(s.Source, row.Configs, last)
		row.LastUse = s.LastUse(v.Now)
		if projectLabel != "" {
			l := projectLabel
			row.Label = &l
		}
		row.TitleOrigin = s.Origin()
		if t := s.StatedTitle(); t != "" {
			row.Title = &t
		}
		if ref != "" {
			row.SubscriptionRefs = []string{ref}
		}
		row.Cost = v.sessionCostThrough(s, from, responseEnd, p)
		// An unavailable account's history remains visible without assigning it to a current account.
		key := [3]string{s.Source, ref, string(s.PublishedBindingReason())}
		i, ok := bindings[key]
		if !ok {
			i = len(w.Bindings)
			bindings[key] = i
			w.Bindings = append(w.Bindings, UsageBinding{Source: s.Source, SubscriptionRef: ref, Reason: s.PublishedBindingReason(), Tokens: TokenSums{Complete: true}})
		}
		binding := &w.Bindings[i]
		binding.Sessions++
		binding.Tokens.merge(row.Tokens)
		if hasResponses {
			mergeSlots(&binding.Slots, series)
		} else if slots.size != 24 {
			for _, d := range s.Days {
				if d.Day < from || d.Day > through {
					continue
				}
				var tokens TokenSums
				tokens.addDay(d)
				slots.add(&binding.Slots, d.Day, -1, tokens)
			}
		}
		binding.Cost.merge(row.Cost)
		sessions = append(sessions, row)
	}
	// Reconcile live rows at the same granularity as the ledger. A parser change
	// can produce multiple rows for one configuration, so combine them first.
	liveDays := map[bindingDayKey]int{}
	remainder := make([]PerfRow, 0, len(v.Ledger.Rows))
	for _, r := range v.Ledger.Rows {
		// An accounted source's live rows are counted from its responses and sessions. Its imported
		// rows stay, as far as the history totals keep them (withoutReadImports).
		if r.Day < from || r.Day > through || accounted[r.Source] && (r.Origin != OriginImport || r.ObservedRequests == 0) {
			continue
		}
		if r.Origin == OriginImport {
			remainder = append(remainder, r)
			continue
		}
		key := r.bindingDayKey()
		if i, ok := liveDays[key]; ok {
			sum := &remainder[i]
			sum.TokenKinds.add(r.TokenKinds, false)
			sum.ObservedRequests += r.ObservedRequests
			sum.ObservedOutputTokens = sat(sum.ObservedOutputTokens, r.ObservedOutputTokens)
			if len(r.Slots) != 0 {
				sum.Slots = append(append([]CostSlot(nil), sum.Slots...), r.Slots...)
			}
			continue
		}
		liveDays[key] = len(remainder)
		remainder = append(remainder, r)
	}
	// A recorded aggregate without remaining session evidence stays unbound.
	for _, r := range remainder {
		var observed PerfRow
		var endpoints map[string]tokenacct.Buckets
		if r.Origin != OriginImport {
			observed = sessionDays[r.bindingDayKey()]
			endpoints = sessionEndpoints[r.bindingDayKey()]
		}
		if observed.ObservedRequests > 0 {
			if r.ObservedRequests <= observed.ObservedRequests {
				continue
			}
			r.ObservedRequests -= observed.ObservedRequests
			r.ObservedOutputTokens = max(0, r.ObservedOutputTokens-observed.ObservedOutputTokens)
			r.TokenKinds = bindingDayRemainingKinds(r.TokenKinds, observed.TokenKinds)
		}
		key := [3]string{r.Source, "", string(ImportedWithoutSession)}
		i, ok := bindings[key]
		if !ok {
			i = len(w.Bindings)
			bindings[key] = i
			w.Bindings = append(w.Bindings, UsageBinding{Source: r.Source, Reason: ImportedWithoutSession, Tokens: TokenSums{Complete: true}})
		}
		d := SessionDay{Day: r.Day, Model: r.Model, Kinds: &r.TokenKinds, ObservedRequests: r.ObservedRequests, ObservedOutputTokens: r.ObservedOutputTokens}
		w.Bindings[i].Tokens.addDay(d)
		var tokens TokenSums
		tokens.addDay(d)
		slots.add(&w.Bindings[i].Slots, d.Day, -1, tokens)
		unattributed.Tokens.addDay(d)
		if p != nil {
			cost := bindingRemainderCost(p, r, observed, endpoints)
			w.Bindings[i].Cost.merge(cost)
			unattributed.Cost.merge(cost)
		}
		if admitted != nil {
			tokens, _ := d.CompleteTotal()
			at, _ := time.ParseInLocation(time.DateOnly, r.Day, time.Local)
			w.UnboundModels = addModel(w.UnboundModels, r.Source, r.Model, at, tokens, false)
		}
	}
	// The response ledger is authoritative for sources with accounting rows, even
	// before a turn has completed or after its session record has been pruned.
	ordinary := map[[3]string]UsageBinding{}
	for session, responses := range v.Ledger.UsageSessions {
		for _, r := range responses {
			date := day(r.At)
			owner, hasSession := retained[responseKey{r.Source, session, bindingDayEpoch(r.GrantEpoch)}]
			covered := hasSession && r.covered(owner.end, v.Now, owner.subscription)
			if !accounted[r.Source] || date < from || date > through || r.At.After(v.Now) ||
				covered && !r.agent || reviewResponse(r, hasSession) {
				continue
			}
			key := [3]string{r.Source}
			if covered { // a subagent's: no session row holds it, its session's account does
				key[1], key[2] = owner.ref, string(owner.reason)
			}
			b := ordinary[key]
			b.Source, b.SubscriptionRef, b.Reason, b.Tokens.Complete = r.Source, key[1], BindingReason(key[2]), true
			b.Tokens.addResponse(r.Buckets)
			slots.response(&b.Slots, r)
			var usd float64
			var priced bool
			if p != nil {
				usd, priced = requestAt(p, r.Source, r.Model, r.Tier, r.At, r.Buckets)
			}
			b.Cost.add(usd, r.Buckets.Sum(), priced)
			ordinary[key] = b
			if admitted == nil {
				continue
			}
			if covered && owner.ref != "" {
				models[owner.ref] = addModel(models[owner.ref], r.Source, r.Model, r.At, r.Buckets.Sum(), r.agent)
			} else if !covered || owner.subscription == "" {
				w.UnboundModels = addModel(w.UnboundModels, r.Source, r.Model, r.At, r.Buckets.Sum(), r.agent)
			}
		}
	}
	for _, b := range ordinary {
		unattributed.Tokens.merge(b.Tokens)
		unattributed.Cost.merge(b.Cost)
	}
	var reviewSlots []TokenSums
	w.Review = v.reviewRuns(from, p, slots, &reviewSlots)
	if w.Review.Tokens.Total > 0 {
		// Background reviews contribute usage without an attributable session.
		review := [3]string{toolid.Codex}
		b := ordinary[review]
		b.Source, b.Tokens.Complete = "codex", true
		b.Tokens.merge(w.Review.Tokens)
		mergeSlots(&b.Slots, reviewSlots)
		b.Cost.merge(w.Review.Cost)
		ordinary[review] = b
	}
	for _, b := range ordinary {
		if i, ok := bindings[[3]string{b.Source, b.SubscriptionRef, string(b.Reason)}]; ok {
			w.Bindings[i].Tokens.merge(b.Tokens)
			mergeSlots(&w.Bindings[i].Slots, b.Slots)
			w.Bindings[i].Cost.merge(b.Cost)
		} else {
			w.Bindings = append(w.Bindings, b)
		}
	}
	for i := range w.Bindings {
		w.Bindings[i].Cost.settle()
	}
	sort.Slice(w.Bindings, func(i, j int) bool {
		a, b := w.Bindings[i], w.Bindings[j]
		if a.Source != b.Source {
			return a.Source < b.Source
		}
		if a.SubscriptionRef != b.SubscriptionRef {
			return a.SubscriptionRef < b.SubscriptionRef
		}
		return a.Reason < b.Reason
	})
	for i := range sessions {
		w.Total.merge(sessions[i].Tokens)
		w.Cost.merge(sessions[i].Cost)
	}
	w.Total.merge(unattributed.Tokens)
	w.Cost.merge(unattributed.Cost)
	w.Total.merge(w.Review.Tokens)
	w.Cost.merge(w.Review.Cost)
	w.Total.Complete = w.Total.Complete && allComplete(sessions)
	w.Cost.settle()
	w.Review.Cost.settle()
	w.Sessions = len(sessions)
	share := func(t int64) float64 {
		if w.Total.Total <= 0 {
			return 0
		}
		return float64(t) / float64(w.Total.Total)
	}
	w.Review.Share = share(w.Review.Tokens.Total)
	for i := range sessions {
		sessions[i].Share = share(sessions[i].Tokens.Total)
		sessions[i].Cost.settle()
	}
	stateShares(sessions, w.Total, w.Bindings)
	w.AllSessionRows = slices.Clone(sessions)
	w.Projects, w.ProjectRows = projectRows(sessions, share)
	if admitted != nil {
		w.ProjectScopes = projectScopes(sessions, share, models)
	}
	w.SessionRows, w.OtherSessions = capRows(sessions, share, limit, true)
	w.ProjectRows, w.OtherProjects = capRows(w.ProjectRows, share, limit, false)
	// Usage lacking a session identity belongs in both ranking breakdowns without inventing rows.
	for _, other := range []*UsageOther{&w.OtherSessions, &w.OtherProjects} {
		other.Tokens.merge(unattributed.Tokens)
		other.Cost.merge(unattributed.Cost)
		other.Share = share(other.Tokens.Total)
		other.Cost.settle()
	}
	return w
}

// addModel adds usage without a configuration. A subagent's names none, so a later one leaves the
// effort that a session reported for the same model.
func addModel(models map[UsageModelKey]UsageModelObservation, source, model string, at time.Time, tokens int64, agent bool) map[UsageModelKey]UsageModelObservation {
	if unnamedModel(model) || model == "codex-auto-review" {
		return models
	}
	if models == nil {
		models = map[UsageModelKey]UsageModelObservation{}
	}
	key := UsageModelKey{Source: source, Model: model}
	observation := models[key]
	observation.Tokens = sat(observation.Tokens, tokens)
	if at.After(observation.LastAt) {
		if !agent || observation.EffortStatus != "reported" {
			observation.EffortStatus, observation.Effort = "unreported", ""
		}
		observation.LastAt = at
	}
	models[key] = observation
	return models
}

type bindingDayKey struct {
	source, day, model, effortStatus, effort, speed string
	epoch                                           GrantEpoch
}

func (r PerfRow) bindingDayKey() bindingDayKey {
	return bindingDayKey{source: r.Source, day: r.Day, model: r.Model, effortStatus: r.EffortStatus, effort: r.Effort, speed: r.Speed, epoch: bindingDayEpoch(r.GrantEpoch)}
}

func bindingDayEpoch(epoch *GrantEpoch) GrantEpoch {
	if epoch == nil {
		return GrantEpoch{}
	}
	return *epoch
}

func bindingDayRemainingKinds(all, observed TokenKinds) TokenKinds {
	remaining := func(total, known *int64) *int64 {
		if known == nil {
			return nil
		}
		subKind(&total, known)
		return total
	}
	return TokenKinds{
		TotalTokens:      remaining(all.TotalTokens, observed.TotalTokens),
		ReasoningTokens:  remaining(all.ReasoningTokens, observed.ReasoningTokens),
		InputTokens:      remaining(all.InputTokens, observed.InputTokens),
		CacheReadTokens:  remaining(all.CacheReadTokens, observed.CacheReadTokens),
		CacheWriteTokens: remaining(all.CacheWriteTokens, observed.CacheWriteTokens),
	}
}

// observeScopeModels uses the configurations that account for a session's usage. The representative
// session model and its top-three configuration list are for display and cannot attribute the thread total.
func (v PerfView) observeScopeModels(s PerfSession, from, through string, responseEnd time.Time, accounted bool, models map[UsageModelKey]UsageModelObservation) map[UsageModelKey]UsageModelObservation {
	type dayKey struct{ date, model string }
	type modelDay struct {
		tokens, responseTokens, output int64
		effort, effortStatus           string
		incomplete                     bool
		lastResponse                   time.Time
	}
	days := map[dayKey]modelDay{}
	hasIncomplete := false
	for _, d := range s.Days {
		if d.Day < from || d.Day > through || unnamedModel(d.Model) || d.Model == "codex-auto-review" {
			continue
		}
		total, complete := d.CompleteTotal()
		if total == 0 && d.ObservedOutputTokens <= 0 && d.ObservedRequests <= 0 {
			continue
		}
		key := dayKey{d.Day, d.Model}
		entry, exists := days[key]
		entry.tokens = sat(entry.tokens, total)
		entry.incomplete = entry.incomplete || !complete
		hasIncomplete = hasIncomplete || !complete
		// Day rollups have no individual timestamps. Take the leading observed configuration
		// for the model on that day, with reported effort winning an output tie.
		if !exists || d.ObservedOutputTokens > entry.output ||
			(d.ObservedOutputTokens == entry.output && d.EffortStatus == "reported" && entry.effortStatus != "reported") {
			entry.output, entry.effort, entry.effortStatus = d.ObservedOutputTokens, d.Effort, d.EffortStatus
		}
		days[key] = entry
	}
	if accounted || hasIncomplete {
		for _, r := range v.Ledger.UsageSessions[s.Key] {
			key := dayKey{day(r.At), r.Model}
			if r.agent || r.Source != s.Source || !sameEpoch(r.GrantEpoch, s.GrantEpoch) ||
				r.At.After(responseEnd) || key.date < from || key.date > through || unnamedModel(r.Model) || reviewResponse(r, true) {
				continue
			}
			entry, ok := days[key]
			if !accounted && (!ok || !entry.incomplete) {
				continue
			}
			if !ok {
				entry.effortStatus = "unreported"
			}
			entry.responseTokens = sat(entry.responseTokens, max(0, r.Buckets.Sum()))
			if r.At.After(entry.lastResponse) {
				entry.lastResponse = r.At
			}
			days[key] = entry
		}
	}
	for key, d := range days {
		if accounted && d.lastResponse.IsZero() {
			continue
		}
		at, err := time.ParseInLocation(time.DateOnly, key.date, time.Local)
		if err != nil {
			continue
		}
		if day(s.LastAt) == key.date && s.LastAt.After(at) && !s.LastAt.After(v.Now) {
			at = s.LastAt
		}
		if d.lastResponse.After(at) {
			at = d.lastResponse
		}
		if models == nil {
			models = map[UsageModelKey]UsageModelObservation{}
		}
		id := UsageModelKey{Source: s.Source, Model: key.model}
		entry := models[id]
		// Same-day response totals can recover old observations. The two sources can cover
		// the same requests, so take their largest accounted subtotal instead of adding both.
		tokens := max(d.tokens, d.responseTokens)
		if accounted {
			tokens = d.responseTokens
		}
		entry.Tokens = sat(entry.Tokens, tokens)
		if at.After(entry.LastAt) || (at.Equal(entry.LastAt) && d.effortStatus == "reported" &&
			(entry.EffortStatus != "reported" || d.effort < entry.Effort)) {
			entry.LastAt, entry.Effort, entry.EffortStatus = at, d.effort, d.effortStatus
		}
		models[id] = entry
	}
	return models
}

func projectScopes(sessions []UsageRow, share func(int64) float64, models map[string]map[UsageModelKey]UsageModelObservation) []UsageProjectScope {
	bySubscription := map[string][]UsageRow{}
	for _, session := range sessions {
		if session.Tokens.Total > 0 && session.SubscriptionRef != nil {
			ref := *session.SubscriptionRef
			bySubscription[ref] = append(bySubscription[ref], session)
		}
	}
	for ref, observed := range models {
		if len(observed) > 0 && bySubscription[ref] == nil {
			bySubscription[ref] = nil
		}
	}
	refs := make([]string, 0, len(bySubscription))
	for ref := range bySubscription {
		refs = append(refs, ref)
	}
	sort.Strings(refs)
	scopes := make([]UsageProjectScope, 0, len(refs))
	for _, ref := range refs {
		members := bySubscription[ref]
		_, projects := projectRows(members, share)
		sortRows(projects)
		scopes = append(scopes, UsageProjectScope{SubscriptionRef: ref, SessionCount: len(members), Projects: projects, Models: models[ref]})
	}
	return scopes
}

func allComplete(rows []UsageRow) bool {
	for _, r := range rows {
		if !r.Tokens.Complete {
			return false
		}
	}
	return true
}

// Project: the session's project as the usage rankings group it, under the current rule (D470). A session still
// recorded under an older rule (its log not observed since the upgrade) is in no project there until it is
// re-attributed (macrevb-1299-4): the older rule's grouping is never ranked, and the kind is always a published one.
func (s PerfSession) Project() (ref, label, kind string) {
	if k := s.Kind(); k != "" && s.ProjectRef != "" {
		return s.ProjectRef, s.ProjectLabel, k
	}
	return "", "", KindNone
}

// Kind: the session's project kind when the current rule recorded it, "" otherwise (an older session: the wire
// leaves the kind out, as for a session recorded before kinds were kept).
func (s PerfSession) Kind() string {
	if s.ProjectRule < projectRule {
		return ""
	}
	switch s.ProjectKind {
	case KindRepo, KindWorkspace, KindIndependent, KindHome, KindNone:
		return s.ProjectKind
	}
	return ""
}

// SessionModel: the model a session row shows: the observed one, or for a Codex session under none (or under the
// Auto Review id) the dated fallback, approx true.
func SessionModel(source, observed, lastDay string) (model string, approx bool) {
	if !unnamedModel(observed) && observed != "codex-auto-review" {
		return observed, false
	}
	if source == "codex" && lastDay != "" {
		return FallbackModel(lastDay), true
	}
	return "", false
}

func rowModel(source string, configs []SessionConfig, lastDay string) (string, bool) {
	if len(configs) > 0 && !unnamedModel(configs[0].Model) && configs[0].Model != "codex-auto-review" {
		return configs[0].Model, false
	}
	if source == "codex" && lastDay != "" {
		return FallbackModel(lastDay), true
	}
	return "", false
}

func sortRows(rows []UsageRow) {
	sort.SliceStable(rows, func(i, j int) bool {
		if rows[i].Tokens.Total != rows[j].Tokens.Total {
			return rows[i].Tokens.Total > rows[j].Tokens.Total
		}
		if !rows[i].LastAt.Equal(rows[j].LastAt) {
			return rows[i].LastAt.After(rows[j].LastAt)
		}
		return rows[i].Ref < rows[j].Ref
	})
}

func capRows(rows []UsageRow, share func(int64) float64, limit int, preferRunning bool) ([]UsageRow, UsageOther) {
	sortRows(rows)
	o := UsageOther{}
	o.Tokens.Complete = true
	if len(rows) <= limit {
		return rows, o
	}
	if preferRunning {
		// Reserve slots for running sessions, keeping token rank within each group.
		sort.SliceStable(rows, func(i, j int) bool { return rows[i].Running && !rows[j].Running })
	}
	for _, r := range rows[limit:] {
		o.Count++
		o.Tokens.merge(r.Tokens)
		o.Cost.merge(r.Cost)
	}
	o.Share = share(o.Tokens.Total)
	o.Cost.settle()
	if preferRunning {
		sortRows(rows[:limit])
	}
	return rows[:limit], o
}

// unattributedRef is the project reference of sessions whose log records no working directory: the 无项目 bucket.
const unattributedRef = "unattributed"

// projectRows sums the session rows per project reference. A session with none is in the no-project bucket.
func projectRows(sessions []UsageRow, share func(int64) float64) (int, []UsageRow) {
	type acc struct {
		r   UsageRow
		cfg configSums
	}
	by := map[string]*acc{}
	var order []string
	for _, s := range sessions {
		ref := unattributedRef
		if s.ProjectRef != nil {
			ref = *s.ProjectRef
		}
		a := by[ref]
		if a == nil {
			r := UsageRow{Ref: ref, ProjectKind: s.ProjectKind, Sources: []string{}, SubscriptionRefs: []string{}, FirstAt: s.FirstAt, LastAt: s.LastAt}
			r.Tokens.Complete = true
			if ref == unattributedRef {
				r.ProjectKind = KindNone
			}
			a = &acc{r: r}
			by[ref] = a
			order = append(order, ref)
		}
		r := &a.r
		r.Sessions++
		r.Running = r.Running || s.Running
		r.Tokens.merge(s.Tokens)
		r.Cost.merge(s.Cost)
		if s.LastAt.After(r.LastAt) {
			r.LastAt = s.LastAt
		}
		if s.FirstAt.Before(r.FirstAt) {
			r.FirstAt = s.FirstAt
		}
		if r.Label == nil && s.Label != nil {
			r.Label = s.Label
		}
		if r.ProjectKind == "" {
			r.ProjectKind = s.ProjectKind
		}
		if !contains(r.Sources, s.Source) {
			r.Sources = append(r.Sources, s.Source)
		}
		for _, sr := range s.SubscriptionRefs {
			if !contains(r.SubscriptionRefs, sr) {
				r.SubscriptionRefs = append(r.SubscriptionRefs, sr)
			}
		}
		for _, c := range s.Configs {
			a.cfg.add(SessionDay{Model: c.Model, EffortStatus: c.EffortStatus, Effort: c.Effort, Speed: c.Speed, ObservedOutputTokens: c.ObservedOutputTokens})
		}
		if s.Source != "" && r.Source == "" {
			r.Source = s.Source
		}
	}
	rows := make([]UsageRow, 0, len(order))
	for _, k := range order {
		a := by[k]
		sort.Strings(a.r.Sources)
		sort.Strings(a.r.SubscriptionRefs)
		a.r.Configs = a.cfg.top()
		a.r.Model, a.r.ModelApprox = rowModel(a.r.Source, a.r.Configs, day(a.r.LastAt))
		a.r.Share = share(a.r.Tokens.Total)
		a.r.Cost.settle()
		rows = append(rows, a.r)
	}
	return len(rows), rows
}

// sessionCost prices a session's window. Responses its log recorded (Codex, Claude Code) are priced one by one,
// each as the Pricer prices a single request; a session without them is priced by its days' totals.
// responseTokens sums the responses covered by the cutoff. Its bool reports
// whether the session has accounting evidence anywhere in the window.
func (v PerfView) responseTokens(s PerfSession, from string, end time.Time, slots usageSlots, series *[]TokenSums) (TokenSums, bool) {
	t := TokenSums{Complete: true}
	found := false
	for _, r := range v.Ledger.UsageSessions[s.Key] {
		d := day(r.At)
		if r.agent || r.Source != s.Source || !sameEpoch(r.GrantEpoch, s.GrantEpoch) || d < from || d > day(v.Now) || r.At.After(v.Now) || reviewResponse(r, true) {
			continue
		}
		found = true
		if !r.At.After(end) {
			t.addResponse(r.Buckets)
			slots.response(series, r)
		}
	}
	return t, found
}

func (v PerfView) sessionCost(s PerfSession, from string, p Pricer) Cost {
	return v.sessionCostThrough(s, from, v.Now, p)
}

func (v PerfView) sessionCostThrough(s PerfSession, from string, end time.Time, p Pricer) Cost {
	var c Cost
	if p == nil {
		c.settle()
		return c
	}
	if rs := v.Ledger.UsageSessions[s.Key]; slices.ContainsFunc(rs, func(r SessionResponse) bool { return !r.agent }) {
		for _, r := range rs {
			d := day(r.At)
			if r.agent || r.Source != s.Source || !sameEpoch(r.GrantEpoch, s.GrantEpoch) || d < from || d > day(v.Now) || r.At.After(end) || reviewResponse(r, true) {
				continue
			}
			model := r.Model
			if r.Source == "codex" && unnamedModel(model) {
				model = FallbackModel(d) // the dated approximation the row's model shows (modelApprox)
			}
			usd, ok := requestAt(p, r.Source, model, r.Tier, r.At, r.Buckets)
			c.add(usd, r.Buckets.Sum(), ok)
		}
		c.settle()
		return c
	}
	for _, d := range s.Days {
		if d.Day < from || d.Day > day(v.Now) || d.Model == "" {
			continue
		}
		row := PerfRow{Day: d.Day, Source: s.Source, Model: d.Model, EffortStatus: d.EffortStatus, Effort: d.Effort,
			Speed: d.Speed, GrantEpoch: s.GrantEpoch, ObservedRequests: d.ObservedRequests, ObservedOutputTokens: d.ObservedOutputTokens}
		if d.Kinds != nil {
			row.TokenKinds = *d.Kinds
		}
		b, known := rowBuckets(&row)
		// The day's recorded total, as the day rows' cost reads it: tokens beyond the classified
		// buckets have no price (b15-audit1212-f03).
		reported := row.TotalTokens
		if timed, ok := p.(TimedPricer); ok && timed.TimeSensitive(s.Source, d.Model) {
			slots := d.Slots
			if len(slots) == 0 && known {
				slots = v.exactLegacySessionSlots(row, b)
			}
			sum := slotsSum(slots)
			if _, covers := without(b, sum); !known || covers {
				for _, slot := range slots {
					part := slot.buckets()
					usd, priced, approx := priceCostSlot(p, s.Source, d.Model, slot.Provider, slotTime(slot), part)
					c.add(usd, part.Sum(), priced)
					c.approximate = c.approximate || approx
				}
				b, _, reported = leaveSlots(b, known, reported, sum)
			}
			known = false
		}
		if regional, ok := p.(ProviderPricer); ok && s.Source == "zcode" && len(d.EndpointBuckets) > 0 {
			var accounted tokenacct.Buckets
			for _, bucket := range d.EndpointBuckets {
				usd, ok, approximate := regional.AggregateForProvider(s.Source, d.Model, bucket.Provider, bucket.Buckets)
				c.approximate = c.approximate || approximate
				c.add(usd, bucket.Sum(), ok)
				accounted.Add(bucket.Buckets)
			}
			b, known, reported = leaveSlots(b, known, row.TotalTokens, accounted)
		}
		if known {
			usd, ok, approximate := p.Aggregate(s.Source, d.Model, b)
			c.approximate = c.approximate || approximate
			c.add(usd, b.Sum(), ok)
		} else {
			c.add(0, b.Sum(), false)
		}
		if reported != nil {
			c.add(0, max(*reported-b.Sum(), 0), false)
		}
	}
	c.settle()
	return c
}

// Older session days can reuse source slots only when the source's entire
// matching configuration is accounted for by this session.
func (v PerfView) exactLegacySessionSlots(session PerfRow, tokens tokenacct.Buckets) []CostSlot {
	var slots []CostSlot
	found := false
	for i := range v.Ledger.Rows {
		row := &v.Ledger.Rows[i]
		if row.Origin == OriginImport || row.bindingDayKey() != session.bindingDayKey() {
			continue
		}
		b, known := rowBuckets(row)
		if found || row.ObservedRequests != session.ObservedRequests || !known || b != tokens {
			return nil
		}
		slots, found = row.Slots, true
	}
	return slots
}

// reviewRuns folds the window's Codex background review responses into one row, priced as the dated fallback.
func (v PerfView) reviewRuns(from string, p Pricer, slots usageSlots, series *[]TokenSums) BackgroundReview {
	b := BackgroundReview{}
	b.Tokens.Complete = true
	runs := map[string]bool{}
	interactive := map[string]bool{}
	for _, s := range v.Ledger.Sessions {
		if s.Source == "codex" {
			interactive[s.Key] = true
		}
	}
	for key, rs := range v.Ledger.UsageSessions {
		for _, r := range rs {
			d := day(r.At)
			if !reviewResponse(r, interactive[key]) || d < from || d > day(v.Now) || r.At.After(v.Now) {
				continue
			}
			runs[key] = true
			slots.response(series, r)
			n := r.Buckets.Sum()
			b.Tokens.Total, b.Tokens.Output = sat(b.Tokens.Total, n), sat(b.Tokens.Output, r.Buckets.Output+r.Buckets.Reasoning)
			b.Tokens.Input, b.Tokens.CacheRead, b.Tokens.CacheWrite = sat(b.Tokens.Input, r.Buckets.Input), sat(b.Tokens.CacheRead, r.Buckets.CacheRead), sat(b.Tokens.CacheWrite, r.Buckets.CacheWrite)
			if r.At.After(b.LastAt) {
				b.LastAt = r.At.UTC()
			}
			model := FallbackModel(d)
			if p != nil {
				usd, ok := p.Request(r.Source, model, r.Tier, r.Buckets)
				b.Cost.add(usd, n, ok)
			} else {
				b.Cost.add(0, n, false)
			}
		}
	}
	b.Runs = len(runs)
	if b.Runs > 0 {
		b.Model, b.ModelApprox = FallbackModel(day(b.LastAt)), true
	}
	return b
}

// SessionTotal is a session's tokens and ≈cost over every recorded day: what the tape shows beside it. Tokens is
// nil unless every recorded day's parts are known.
type SessionTotal struct {
	Tokens *int64
	Cost   Cost
}

// SessionTotals: each recorded session's total so far, by its reference. p prices (nil: no cost).
func (v PerfView) SessionTotals(p Pricer) map[string]SessionTotal {
	out := map[string]SessionTotal{}
	if !v.OK {
		return out
	}
	for _, s := range v.Ledger.Sessions {
		var t TokenSums
		t.Complete = true
		for _, d := range s.Days {
			t.addDay(d)
		}
		st := SessionTotal{Cost: v.sessionCost(s, "", p)}
		if t.Complete && len(s.Days) > 0 {
			total := t.Total
			st.Tokens = &total
		}
		out[s.Ref] = st
	}
	return out
}

// SessionInfo reads a recorded session's title and project kind by reference.
func (v PerfView) SessionInfo(ref, source string) (title, kind string, ok bool) {
	for _, s := range v.Ledger.Sessions {
		if s.Ref == ref && s.Source == source {
			return s.StatedTitle(), s.Kind(), true
		}
	}
	return "", "", false
}
