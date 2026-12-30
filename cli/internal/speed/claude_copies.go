// SPDX-License-Identifier: MIT
package speed

import (
	"cmp"
	"maps"
	"slices"
	"time"
)

// Claude Code writes one response into several logs: a fork copies it, a side question (/btw) repeats
// the conversation under a new request ID and time, and the main session keeps a progress copy of a
// subagent's response. The rules below are those of ccusage 3c85bd7e,
// rust/adapters/claude/src/dedupe.rs (MIT): side copies (2f5b067f), records without a request ID
// (9bf13595), reused message IDs (3c85bd7e) and progress copies (9ab770a3). Own code: ccusage merges
// rows one by one, this settles all rows of a message at once, so the order of the logs cannot matter.

// countedRecord is one stored record and where it was read.
type countedRecord struct {
	usageRecord
	source     string
	epoch      *GrantEpoch
	file       string // the log's file key
	session    string // Codex: the thread
	transcript string // a subagent's log: the file key of its session's transcript
	// timed: the timing reader counts this response too, from the main session's own record.
	timed bool
}

// promptCounts are a record's prompt tokens. Equal ones show that a side record repeats a main record
// whose message ID is no proof. Without any count the time stands in: copies keep it.
type promptCounts struct {
	input, read, write int64
	at                 int64
}

func (r *countedRecord) prompt() promptCounts {
	p := promptCounts{input: r.Input, read: r.CacheRead, write: r.CacheWrite}
	if p == (promptCounts{}) {
		p.at = r.At.UnixNano()
	}
	return p
}

// responseID identifies a response among the records of one message. A record's key names the message
// and the request. Without a request it names only the session, and the prompt tells responses apart.
type responseID struct {
	key    string
	prompt promptCounts
}

func (r *countedRecord) id() responseID {
	if r.Requestless {
		return responseID{r.Key, r.prompt()}
	}
	return responseID{key: r.Key}
}

// fuller: a counts instead of b, a copy of the same response.
func (a *countedRecord) fuller(b *countedRecord) bool {
	if a.Sidechain != b.Sidechain {
		return b.Sidechain
	}
	return a.reportsMore(b) > 0
}

// reportsMore compares two copies by their tokens, then by what else tells them apart, so that the
// choice does not depend on the order in which they are read.
func (a *countedRecord) reportsMore(b *countedRecord) int {
	live := func(r *countedRecord) int {
		if r.Imported {
			return 0
		}
		return 1
	}
	speed := func(r *countedRecord) int {
		switch r.Tier {
		case "fast":
			return 2
		case "standard":
			return 1
		}
		return 0
	}
	return cmp.Or(cmp.Compare(a.Sum(), b.Sum()), cmp.Compare(speed(a), speed(b)), cmp.Compare(live(a), live(b)),
		b.At.Compare(a.At), cmp.Compare(b.file, a.file), cmp.Compare(a.Output, b.Output))
}

// claudeResponsesOnce returns each response of the records once.
func claudeResponsesOnce(records []countedRecord) []countedRecord {
	// Records of one message share its hash. Those stored before the hash was kept share their key
	// (message and request) or their replay hash (session and message) with the newer ones.
	parent := make([]int, 0, len(records))
	find := func(i int) int {
		for parent[i] != i {
			parent[i] = parent[parent[i]]
			i = parent[i]
		}
		return i
	}
	type name struct {
		epoch GrantEpoch
		hash  string
	}
	nodes := make(map[name]int, len(records))
	node := func(epoch GrantEpoch, hash string) int {
		n := name{epoch, hash}
		i, ok := nodes[n]
		if !ok {
			i = len(parent)
			nodes[n], parent = i, append(parent, i)
		}
		return i
	}
	of := make([]int, len(records))
	for i := range records {
		r := &records[i]
		epoch := bindingDayEpoch(r.epoch)
		of[i] = node(epoch, r.Key)
		for _, hash := range []string{r.Replay, r.Message} {
			if hash != "" {
				joined := find(node(epoch, hash))
				parent[joined] = find(of[i])
			}
		}
	}
	messages := map[int][]*countedRecord{}
	var order []int
	for i := range records {
		m := find(of[i])
		if messages[m] == nil {
			order = append(order, m)
		}
		messages[m] = append(messages[m], &records[i])
	}
	out := make([]countedRecord, 0, len(messages))
	for _, m := range order {
		out = append(out, messageResponses(messages[m])...)
	}
	return out
}

// response is one response of the main session with the records that hold it.
type response struct {
	best    *countedRecord
	records []*countedRecord // the main session's
	timed   bool
	into    *response // the response this one turned out to be
}

func (s *response) resolve() *response {
	for s.into != nil {
		s = s.into
	}
	return s
}

func (s *response) join(o *response) {
	s, o = s.resolve(), o.resolve()
	if s == o {
		return
	}
	if o.best.fuller(s.best) {
		s.best = o.best
	}
	s.timed, s.records = s.timed || o.timed, append(s.records, o.records...)
	o.into = s
}

// messageResponses returns the responses behind the records of one message ID.
func messageResponses(records []*countedRecord) []countedRecord {
	var mains, sides []*countedRecord
	for _, r := range records {
		if r.Sidechain {
			sides = append(sides, r)
		} else {
			mains = append(mains, r)
		}
	}
	responses := map[responseID]*response{}
	var order []*response
	for _, r := range mains {
		s := responses[r.id()]
		if s == nil {
			s = &response{best: r}
			responses[r.id()] = s
			order = append(order, s)
		} else if r.fuller(s.best) {
			s.best = r
		}
		s.timed, s.records = s.timed || !r.Progress && r.transcript == "", append(s.records, r)
	}
	own := ownSides(mains, sides)
	joinRewrites(mains, sides, responses)
	completeResponses(mains, sides, responses)
	out := make([]countedRecord, 0, len(order)+len(own))
	var index *sideIndex
	for _, s := range order {
		if s.into == nil {
			r := *s.best
			if r.timed = s.timed; !r.timed {
				if index == nil {
					index = newSideIndex(sides)
				}
				r.startedBy(index.copies(s.records))
			}
			out = append(out, r)
		}
	}
	return append(out, own...)
}

// sideIndex finds the side records of a response that the main session only reported on.
type sideIndex struct {
	request map[responseID][]*countedRecord
	prompt  map[sideTie][]*countedRecord
}

func newSideIndex(sides []*countedRecord) *sideIndex {
	x := &sideIndex{map[responseID][]*countedRecord{}, map[sideTie][]*countedRecord{}}
	for _, r := range sides {
		k := sideTie{session: r.Replay, prompt: r.prompt()}
		x.request[r.id()], x.prompt[k] = append(x.request[r.id()], r), append(x.prompt[k], r)
	}
	return x
}

// copies returns records and the side records of the same request, or without one from a subagent's log
// those of the same session and prompt.
func (x *sideIndex) copies(records []*countedRecord) []*countedRecord {
	out, done := slices.Clone(records), map[any]bool{}
	for _, r := range records {
		if k := r.id(); !done[k] {
			done[k], out = true, append(out, x.request[k]...)
		}
	}
	if slices.ContainsFunc(out, func(r *countedRecord) bool { return r.transcript != "" }) {
		return out
	}
	for _, r := range records {
		if k := (sideTie{session: r.Replay, prompt: r.prompt()}); !done[k] {
			done[k], out = true, append(out, x.prompt[k]...)
		}
	}
	return out
}

// startedBy files a subagent's response under the session that started the subagent, and for the account
// seen when it was first read, whichever copy gave the tokens.
func (r *countedRecord) startedBy(copies []*countedRecord) {
	earlier := func(a, b *countedRecord) bool {
		return b == nil || cmp.Or(a.At.Compare(b.At), cmp.Compare(a.file, b.file)) < 0
	}
	var owner, seen *countedRecord
	for _, c := range copies {
		if c.transcript != "" && earlier(c, owner) {
			owner = c
		}
	}
	if r.transcript == "" && owner != nil {
		r.transcript = owner.transcript
	}
	for _, c := range copies {
		if c.transcript != "" && c.transcript == r.transcript && c.Account != "" && earlier(c, seen) {
			seen = c
		}
	}
	if r.Account == "" && seen != nil {
		r.Account = seen.Account
	}
	if r.transcript == "" && r.Progress {
		r.transcript = r.file // a progress record stands in its session's own transcript
	}
}

// messageReused: a gateway can give every response the same message ID. Two request IDs in the main
// session prove it, and so do unequal prompts when a record names no request.
func messageReused(mains []*countedRecord) bool {
	request, unnamed, differ := "", false, false
	var first *promptCounts
	for _, r := range mains {
		if r.Requestless && r.Sum() == 0 {
			continue
		}
		p := r.prompt()
		p.at = 0
		if first == nil {
			first = &p
		}
		differ = differ || p != *first
		if r.Requestless {
			unnamed = true
		} else if request == "" {
			request = r.Key
		} else if request != r.Key {
			return true
		}
	}
	return differ && unnamed
}

// sideTies finds the side records that repeat one response. A side record is tied to the records of its
// session, and by its request to those of other sessions. Under a reused message ID, the records of a
// session are tied by equal prompts only.
type sideTies struct {
	reused bool
	tied   map[sideTie][]*countedRecord
	seen   map[*countedRecord]bool
}

type sideTie struct {
	session, request string
	prompt           promptCounts
}

func newSideTies(sides []*countedRecord, reused bool) *sideTies {
	t := &sideTies{reused: reused, tied: map[sideTie][]*countedRecord{}, seen: map[*countedRecord]bool{}}
	for _, r := range sides {
		for _, k := range t.of(r) {
			t.tied[k] = append(t.tied[k], r)
		}
	}
	return t
}

func (t *sideTies) of(r *countedRecord) []sideTie {
	session := sideTie{session: r.Replay}
	if t.reused {
		session.prompt = r.prompt()
	}
	if r.Requestless {
		return []sideTie{session}
	}
	return []sideTie{session, {request: r.Key}}
}

// follow returns the side records tied to from, directly or through one another, each once ever.
func (t *sideTies) follow(from *countedRecord) (found []*countedRecord) {
	next := t.of(from)
	for len(next) > 0 {
		k := next[len(next)-1]
		next = next[:len(next)-1]
		for _, r := range t.tied[k] {
			if !t.seen[r] {
				t.seen[r] = true
				found = append(found, r)
				next = append(next, t.of(r)...)
			}
		}
		delete(t.tied, k)
	}
	return found
}

// ownSides returns the side records that repeat no main record, one per response.
func ownSides(mains, sides []*countedRecord) []countedRecord {
	if len(sides) == 0 {
		return nil
	}
	ties := newSideTies(sides, messageReused(mains))
	for _, r := range mains {
		ties.follow(r)
	}
	var own []countedRecord
	for _, r := range sides {
		if copies := ties.follow(r); len(copies) > 0 {
			best := *slices.MaxFunc(copies, (*countedRecord).reportsMore)
			best.startedBy(copies)
			own = append(own, best)
		}
	}
	return own
}

// repeatsOfGone returns the side records that repeat a main record which is gone: too old to be kept,
// or cleared. A side question repeats the conversation under new times, so its records outlast the ones
// that show them to be copies, and must go with those.
func repeatsOfGone(records []*countedRecord, gone func(*countedRecord) bool) map[*countedRecord]bool {
	type message struct {
		epoch GrantEpoch
		hash  string
	}
	type copies struct{ mains, gone, sides []*countedRecord }
	messages := map[message]*copies{}
	for _, r := range records {
		if r.Message == "" {
			continue
		}
		k := message{bindingDayEpoch(r.epoch), r.Message}
		m := messages[k]
		if m == nil {
			m = &copies{}
			messages[k] = m
		}
		switch {
		case r.Sidechain:
			m.sides = append(m.sides, r)
		default:
			m.mains = append(m.mains, r)
			if !r.Progress && gone(r) {
				m.gone = append(m.gone, r)
			}
		}
	}
	repeats := map[*countedRecord]bool{}
	for _, m := range messages {
		if len(m.gone) == 0 || len(m.sides) == 0 {
			continue
		}
		ties := newSideTies(m.sides, messageReused(m.mains))
		for _, r := range m.gone {
			for _, side := range ties.follow(r) {
				repeats[side] = true
			}
		}
	}
	return repeats
}

// joinRewrites joins a main record without a request ID to the request it logs again. A side record of
// the same session, time and prompt names that request.
func joinRewrites(mains, sides []*countedRecord, responses map[responseID]*response) {
	if len(sides) == 0 || !slices.ContainsFunc(mains, func(r *countedRecord) bool { return r.Requestless }) {
		return
	}
	type moment struct {
		session string
		at      int64
		prompt  promptCounts
	}
	type owner struct {
		session, request string
		prompt           promptCounts
	}
	momentOf := func(r *countedRecord) moment { return moment{r.Replay, r.At.UnixNano(), r.prompt()} }
	copies := map[moment][]*countedRecord{}
	for _, r := range sides {
		copies[momentOf(r)] = append(copies[momentOf(r)], r)
	}
	later := func(a, b *countedRecord) int {
		return cmp.Or(cmp.Compare(a.Output, b.Output), a.At.Compare(b.At), cmp.Compare(a.Key, b.Key))
	}
	owners := map[owner]*countedRecord{}
	for _, r := range mains {
		if r.Requestless {
			continue
		}
		for _, o := range []owner{{request: r.Key, prompt: r.prompt()}, {session: r.Replay, prompt: r.prompt()}} {
			if best := owners[o]; best == nil || later(r, best) > 0 {
				owners[o] = r
			}
		}
	}
	for _, r := range mains {
		if !r.Requestless || len(copies[momentOf(r)]) == 0 {
			continue
		}
		var best *countedRecord
		for _, side := range copies[momentOf(r)] {
			if side.Requestless {
				continue
			}
			if o := owners[owner{request: side.Key, prompt: r.prompt()}]; o != nil && (best == nil || later(o, best) > 0) {
				best = o
			}
		}
		if best == nil {
			best = owners[owner{session: r.Replay, prompt: r.prompt()}]
		}
		if best != nil {
			responses[best.id()].join(responses[r.id()])
		}
	}
}

// completeResponses replaces a main copy that was written before the response was complete, as the main
// session's progress records are, by the subagent's record of the same request and prompt with more
// output. Only a record that is no older than any main copy completes it.
func completeResponses(mains, sides []*countedRecord, responses map[responseID]*response) {
	same := func(a, b *countedRecord) bool {
		return a.Model != "" && a.Model == b.Model && (a.Tier == "fast") == (b.Tier == "fast") &&
			a.Input == b.Input && a.CacheRead == b.CacheRead && a.CacheWrite == b.CacheWrite
	}
	if len(sides) == 0 || len(mains) == 0 {
		return
	}
	named, unnamed := map[string][]*countedRecord{}, []*countedRecord(nil)
	for _, r := range mains {
		if r.Requestless {
			unnamed = append(unnamed, r)
		} else {
			named[r.Key] = append(named[r.Key], r)
		}
	}
	full := map[string]*countedRecord{}
	for _, side := range sides {
		if side.Requestless || side.Output == 0 {
			continue
		}
		var latest time.Time
		output, here := int64(-1), false
		for _, r := range named[side.Key] {
			if r.At.After(latest) {
				latest = r.At
			}
			if same(r, side) {
				output, here = max(output, r.Output), here || r.Replay == side.Replay
			}
		}
		if !here || side.Output <= output || side.At.Before(latest) {
			continue
		}
		best := full[side.Key]
		if best == nil || cmp.Or(cmp.Compare(side.Output, best.Output), side.At.Compare(best.At), side.reportsMore(best)) > 0 {
			full[side.Key] = side
		}
	}
	for _, key := range slices.Sorted(maps.Keys(full)) {
		side := full[key]
		s := responses[side.id()].resolve()
		copies := append([]*countedRecord{side}, named[key]...)
		for _, r := range unnamed {
			// A copy without a request ID is the same response when it repeats a named copy's time.
			if same(r, side) && slices.ContainsFunc(copies, func(o *countedRecord) bool {
				return same(o, side) && o.Replay == r.Replay && o.At.Equal(r.At)
			}) {
				s.join(responses[r.id()])
			}
		}
		if side.reportsMore(s.best) <= 0 {
			continue
		}
		if s.timed {
			// The response stays the main session's own, which the timing reader counts.
			kept := *s.best
			kept.usageBuckets, kept.At, kept.Tier = side.usageBuckets, side.At, side.Tier
			s.best = &kept
			continue
		}
		s.best = side
	}
}
