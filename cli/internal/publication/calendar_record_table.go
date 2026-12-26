// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"strconv"
)

// The expanded table is bounded separately from the downloaded file, because one table entry can be
// referenced many times. A first pass measures the whole expansion and writes nothing, so a table over
// any limit is refused before memory is taken for its output (#3371). That pass encodes each text and key
// once: what it allocates grows with the table, not with how often an entry is referenced. The expanded
// JSON is then read by digest.CalendarIntervals, which allocates for each entry however short it is, so
// entries and values are bounded too.
const (
	// calendarExpandLimit bounds both the count (16 per value, 6 per byte of a text or object key) and
	// the bytes of expanded JSON. At the published calendar's mix of rows (about 23 counted per downloaded
	// byte) a file at the fetch limit, calendarBudget, still fits.
	calendarExpandLimit = 24 * calendarBudget // 192 MiB
	// calendarEntryLimit bounds the objects, and the nulls in lists, that the decoder turns into records.
	// An event counts several hundred, so a file at the fetch limit holds under 300,000 of them.
	calendarEntryLimit = 1 << 19
	// calendarValueLimit bounds all values: the most the earlier 64 MiB count could hold at 16 per value.
	calendarValueLimit = 4 << 20
	calendarDepthLimit = 64
)

var (
	errCalendarTable    = calendarRefusal(CalendarUnreadable)
	errCalendarExpanded = calendarRefusal(CalendarTooLargeExpanded)
)

// expandedCost is what one table node becomes: its count, values, entries, JSON bytes and nesting below
// it. null says that the node itself is a null, which is an entry when a list holds it.
type expandedCost struct {
	count, values, entries, bytes, height int
	null                                  bool
}

func (c *expandedCost) add(child expandedCost) error {
	c.count += child.count
	c.values += child.values
	c.entries += child.entries
	c.bytes += child.bytes
	c.height = max(c.height, child.height+1)
	if c.count > calendarExpandLimit || c.bytes > calendarExpandLimit || c.values > calendarValueLimit || c.entries > calendarEntryLimit {
		return errCalendarExpanded
	}
	return nil
}

type calendarTable struct {
	shapes   [][]string
	texts    []string
	records  []any
	measured map[int]expandedCost   // each record is measured once
	spans    map[int][2]int         // where each record was first written, to copy it from there
	encoded  map[int][]byte         // referenced texts as JSON
	keys     map[int]*calendarShape // used shapes
	out      []byte
}

// calendarShape is a shape's keys as every object of that shape writes them.
type calendarShape struct {
	keys         [][]byte // as JSON, each with its colon
	count, bytes int
}

func newCalendarTable(shapes [][]string, texts []string, records []any) *calendarTable {
	return &calendarTable{shapes: shapes, texts: texts, records: records, measured: map[int]expandedCost{},
		spans: map[int][2]int{}, encoded: map[int][]byte{}, keys: map[int]*calendarShape{}}
}

// text encodes a referenced text once, however often it is referenced.
func (t *calendarTable) text(i int) []byte {
	b, ok := t.encoded[i]
	if !ok {
		b = jsonValue(t.texts[i])
		t.encoded[i] = b
	}
	return b
}

// shape encodes a shape's keys once. It returns nil for a shape that repeats a key.
func (t *calendarTable) shape(i int) *calendarShape {
	if s, ok := t.keys[i]; ok {
		return s
	}
	s := &calendarShape{keys: make([][]byte, 0, len(t.shapes[i]))}
	seen := make(map[string]bool, len(t.shapes[i]))
	for _, key := range t.shapes[i] {
		if seen[key] {
			s = nil
			break
		}
		seen[key] = true
		b := append(jsonValue(key), ':')
		s.keys = append(s.keys, b)
		s.count += 6 * len(key)
		s.bytes += len(b)
	}
	t.keys[i] = s
	return s
}

func jsonValue(v any) []byte {
	b, _ := json.Marshal(v) // a string, number or bool decoded from JSON always encodes
	return b
}

func calendarIndex(value any, length int) (int, bool) {
	n, ok := value.(float64)
	if !ok || n < 0 || n >= float64(length) || n != float64(int(n)) {
		return 0, false
	}
	return int(n), true
}

// reference reads {"r": i} or {"s": i}.
func reference(node map[string]any, key string, length int) (int, bool) {
	value, ok := node[key]
	if !ok {
		return 0, false
	}
	return calendarIndex(value, length)
}

func (t *calendarTable) measure(value any, depth int) (expandedCost, error) {
	cost := expandedCost{count: 16, values: 1}
	if depth > calendarDepthLimit {
		return cost, errCalendarTable
	}
	addChild := func(value any) error {
		child, err := t.measure(value, depth+1)
		if err != nil {
			return err
		}
		return cost.add(child)
	}
	switch node := value.(type) {
	case nil:
		cost.bytes, cost.null = len("null"), true
	case bool, float64:
		cost.bytes = len(jsonValue(node))
	case string:
		cost.count += 6 * len(node)
		cost.bytes = len(jsonValue(node))
	case []any:
		cost.bytes = 2 + max(len(node)-1, 0)
		for _, item := range node {
			child, err := t.measure(item, depth+1)
			if err != nil {
				return cost, err
			}
			if child.null {
				child.entries++
			}
			if err := cost.add(child); err != nil {
				return cost, err
			}
		}
	case map[string]any:
		if len(node) != 1 {
			return cost, errCalendarTable
		}
		if i, ok := reference(node, "r", len(t.records)); ok {
			child, err := t.record(i, depth+1)
			if err != nil {
				return cost, err
			}
			cost.null = child.null
			return cost, cost.add(child)
		}
		if i, ok := reference(node, "s", len(t.texts)); ok {
			if depth+1 > calendarDepthLimit {
				return cost, errCalendarTable
			}
			return cost, cost.add(expandedCost{count: 16 + 6*len(t.texts[i]), values: 1, bytes: len(t.text(i))})
		}
		fields, ok := node["o"].([]any)
		if !ok || len(fields) == 0 {
			return cost, errCalendarTable
		}
		shape, ok := calendarIndex(fields[0], len(t.shapes))
		if !ok || len(t.shapes[shape]) != len(fields)-1 {
			return cost, errCalendarTable
		}
		keys := t.shape(shape)
		if keys == nil {
			return cost, errCalendarTable
		}
		cost.count += keys.count
		cost.entries, cost.bytes = 1, 2+max(len(fields)-2, 0)+keys.bytes
		for _, field := range fields[1:] {
			if err := addChild(field); err != nil {
				return cost, err
			}
		}
	default:
		return cost, errCalendarTable
	}
	return cost, nil
}

// record measures a record once; a later reference only checks that it still fits the depth limit. A
// record that reaches itself runs into that limit.
func (t *calendarTable) record(i, depth int) (expandedCost, error) {
	if cost, ok := t.measured[i]; ok {
		if depth+cost.height > calendarDepthLimit {
			return cost, errCalendarTable
		}
		return cost, nil
	}
	cost, err := t.measure(t.records[i], depth)
	if err == nil {
		t.measured[i] = cost
	}
	return cost, err
}

// write appends a node that measure has accepted.
func (t *calendarTable) write(value any) {
	switch node := value.(type) {
	case nil:
		t.out = append(t.out, "null"...)
	case bool:
		t.out = strconv.AppendBool(t.out, node)
	case float64, string:
		t.out = append(t.out, jsonValue(node)...)
	case []any:
		t.out = append(t.out, '[')
		for i, item := range node {
			if i > 0 {
				t.out = append(t.out, ',')
			}
			t.write(item)
		}
		t.out = append(t.out, ']')
	case map[string]any:
		if i, ok := reference(node, "r", len(t.records)); ok {
			if span, ok := t.spans[i]; ok {
				t.out = append(t.out, t.out[span[0]:span[1]]...)
				return
			}
			start := len(t.out)
			t.write(t.records[i])
			t.spans[i] = [2]int{start, len(t.out)}
			return
		}
		if i, ok := reference(node, "s", len(t.texts)); ok {
			t.out = append(t.out, t.text(i)...)
			return
		}
		fields := node["o"].([]any)
		shape, _ := calendarIndex(fields[0], len(t.shapes))
		t.out = append(t.out, '{')
		for i, key := range t.shape(shape).keys {
			if i > 0 {
				t.out = append(t.out, ',')
			}
			t.out = append(t.out, key...)
			t.write(fields[i+1])
		}
		t.out = append(t.out, '}')
	}
}

// The verified component's schema version is independent of its record table format.
func expandCalendarTable(raw json.RawMessage) (json.RawMessage, error) {
	if len(raw) > calendarTableBytes {
		return nil, errCalendarExpanded
	}
	var header struct{ Format string }
	if json.Unmarshal(raw, &header) != nil {
		return nil, errCalendarTable
	}
	switch header.Format {
	case "record-table-v2":
		return expandCalendarColumns(raw)
	case "record-table-v1":
	default:
		return nil, errCalendarTable
	}
	var table struct {
		Shapes  [][]string
		Texts   []string
		Records []any
		Data    any
	}
	if json.Unmarshal(raw, &table) != nil {
		return nil, errCalendarTable
	}
	t := newCalendarTable(table.Shapes, table.Texts, table.Records)
	cost, err := t.measure(table.Data, 0)
	if err != nil {
		return nil, err
	}
	t.out = make([]byte, 0, cost.bytes)
	t.write(table.Data)
	return t.out, nil
}
