// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"strconv"
)

// The expanded table is bounded separately from the downloaded file, because one table entry can be
// referenced many times. A first pass measures the whole expansion and writes nothing, so a table over
// any limit is refused before memory is taken for its output (#3371). The expanded JSON is then read by
// digest.CalendarIntervals, which allocates for each entry however short it is, so entries and values
// are bounded too.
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
	measured map[int]expandedCost // each record is measured once
	spans    map[int][2]int       // where each record was first written, to copy it from there
	encoded  map[int][]byte       // referenced texts as JSON
	out      []byte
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
			return cost, addChild(t.texts[i])
		}
		fields, ok := node["o"].([]any)
		if !ok || len(fields) == 0 {
			return cost, errCalendarTable
		}
		shape, ok := calendarIndex(fields[0], len(t.shapes))
		if !ok || len(t.shapes[shape]) != len(fields)-1 {
			return cost, errCalendarTable
		}
		cost.entries, cost.bytes = 1, 2+max(len(fields)-2, 0)
		seen := make(map[string]bool, len(fields)-1)
		for i, key := range t.shapes[shape] {
			if seen[key] {
				return cost, errCalendarTable
			}
			seen[key] = true
			cost.count += 6 * len(key)
			cost.bytes += len(jsonValue(key)) + 1
			if err := addChild(fields[i+1]); err != nil {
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
			if _, ok := t.encoded[i]; !ok {
				t.encoded[i] = jsonValue(t.texts[i])
			}
			t.out = append(t.out, t.encoded[i]...)
			return
		}
		fields := node["o"].([]any)
		shape, _ := calendarIndex(fields[0], len(t.shapes))
		t.out = append(t.out, '{')
		for i, key := range t.shapes[shape] {
			if i > 0 {
				t.out = append(t.out, ',')
			}
			t.out = append(t.out, jsonValue(key)...)
			t.out = append(t.out, ':')
			t.write(fields[i+1])
		}
		t.out = append(t.out, '}')
	}
}

// expandCalendarTable expands only the verified publication's record-table-v1 representation.
func expandCalendarTable(raw json.RawMessage) (json.RawMessage, error) {
	var table struct {
		Format  string
		Shapes  [][]string
		Texts   []string
		Records []any
		Data    any
	}
	if json.Unmarshal(raw, &table) != nil || table.Format != "record-table-v1" {
		return nil, errCalendarTable
	}
	t := calendarTable{shapes: table.Shapes, texts: table.Texts, records: table.Records,
		measured: map[int]expandedCost{}, spans: map[int][2]int{}, encoded: map[int][]byte{}}
	cost, err := t.measure(table.Data, 0)
	if err != nil {
		return nil, err
	}
	t.out = make([]byte, 0, cost.bytes)
	t.write(table.Data)
	return t.out, nil
}
