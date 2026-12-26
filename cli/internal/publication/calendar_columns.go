// SPDX-License-Identifier: MIT
package publication

import (
	"bytes"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf8"
)

const (
	calendarTableBytes = 50_000_000
	calendarTableNodes = 2_000_000
)

// Fold ASCII only. Unicode case folding would also match, for example, the Kelvin sign.
var calendarPrivateKey = regexp.MustCompile(`^(pages|payload|raw|rawpayload|rawsnapshot|accountref|credentialref|apikey|api_key|accesstoken|authorization|owner|prompt|prompts|quotasnapshot|localreservations|privatequota|newsairecords|password|secret|credentials|cookies|balances)$`)

type calendarColumns struct {
	shapes  []*calendarShape
	texts   []*columnValue
	records []any
	memo    []*columnValue
	nodes   int
}

// A measured value retains the encoded structure. References share their contents,
// and a column keeps its dictionary or constant until the final output pass.
type columnValue struct {
	bytes, height int
	scalar        any
	encoded       []byte
	items         []*columnValue // array elements or object fields
	shape         *calendarShape // nil for arrays
	table         *columnTable
}

func expandCalendarColumns(raw json.RawMessage) (json.RawMessage, error) {
	if !utf8.Valid(raw) {
		return nil, errCalendarTable
	}
	wire, err := readColumnJSON(json.NewDecoder(bytes.NewReader(raw)), raw)
	fields, ok := wire.(map[string]any)
	if err != nil || !ok || len(fields) != 5 || fields["format"] != "record-table-v2" {
		return nil, errCalendarTable
	}
	shapes, shapesOK := fields["shapes"].([]any)
	texts, textsOK := fields["texts"].([]any)
	records, recordsOK := fields["records"].([]any)
	data, dataOK := fields["data"]
	if !shapesOK || !textsOK || !recordsOK || !dataOK || len(shapes) > 50_000 || len(texts) > 100_000 || len(records) > 100_000 {
		return nil, errCalendarTable
	}
	t := calendarColumns{records: records, memo: make([]*columnValue, len(records))}
	for _, text := range texts {
		s, ok := text.(string)
		if !ok {
			return nil, errCalendarTable
		}
		encoded := appendCalendarString(nil, s)
		t.texts = append(t.texts, &columnValue{encoded: encoded, bytes: len(encoded)})
	}
	for _, shape := range shapes {
		keys, ok := shape.([]any)
		if !ok {
			return nil, errCalendarTable
		}
		s := &calendarShape{}
		seen := make(map[string]bool, len(keys))
		for _, item := range keys {
			key, ok := item.(string)
			if !ok || seen[key] || calendarPrivateKey.MatchString(asciiLower(key)) {
				return nil, errCalendarTable
			}
			seen[key] = true
			encoded := append(appendCalendarString(nil, key), ':')
			s.keys = append(s.keys, encoded)
			s.bytes += len(encoded)
		}
		t.shapes = append(t.shapes, s)
	}
	root, err := t.measure(data, 0)
	if err != nil {
		return nil, err
	}
	for i, record := range t.memo {
		if record == nil {
			// An unused definition starts with an implicit reference at depth zero.
			if _, err := t.measure(map[string]any{"r": float64(i)}, 0); err != nil {
				return nil, err
			}
		}
	}
	return root.appendJSON(make([]byte, 0, root.bytes)), nil
}

func asciiLower(s string) string {
	for i := range len(s) {
		if s[i] >= 'A' && s[i] <= 'Z' {
			b := []byte(s)
			for j := i; j < len(b); j++ {
				if b[j] >= 'A' && b[j] <= 'Z' {
					b[j] += 'a' - 'A'
				}
			}
			return string(b)
		}
	}
	return s
}

func (t *calendarColumns) charge(n int) error {
	if n > calendarTableNodes-t.nodes {
		return errCalendarExpanded
	}
	t.nodes += n
	return nil
}

func (t *calendarColumns) measure(value any, depth int) (*columnValue, error) {
	if depth > calendarDepthLimit {
		return nil, errCalendarTable
	}
	if err := t.charge(1); err != nil {
		return nil, err
	}
	switch node := value.(type) {
	case []any:
		return t.sequence(node, nil, depth)
	case map[string]any:
		if len(node) != 1 {
			return nil, errCalendarTable
		}
		if i, ok := reference(node, "r", len(t.records)); ok {
			return t.record(i, depth)
		}
		if i, ok := reference(node, "s", len(t.texts)); ok {
			return t.texts[i], nil
		} else if fields, ok := node["o"].([]any); ok && len(fields) > 0 {
			i, ok := calendarIndex(fields[0], len(t.shapes))
			if !ok || len(fields)-1 != len(t.shapes[i].keys) {
				return nil, errCalendarTable
			}
			return t.sequence(fields[1:], t.shapes[i], depth)
		} else if body, ok := node["t"].([]any); ok {
			return t.measureTable(body, depth)
		} else {
			return nil, errCalendarTable
		}
	}
	v := &columnValue{scalar: value}
	switch scalar := value.(type) {
	case string:
		v.encoded = appendCalendarString(nil, scalar)
	case float64:
		if scalar == 0 {
			v.encoded = []byte("0")
		} else {
			v.encoded = jsonValue(scalar)
		}
	default:
		v.encoded = jsonValue(scalar)
	}
	v.bytes = len(v.encoded)
	if v.bytes > calendarTableBytes {
		return nil, errCalendarExpanded
	}
	return v, nil
}

func (t *calendarColumns) record(i, depth int) (*columnValue, error) {
	v := t.memo[i]
	if v == nil {
		// A cycle reaches the depth limit before any member can be memoized.
		content, err := t.measure(t.records[i], depth+1)
		if err != nil {
			return nil, err
		}
		ref := *content
		ref.height++
		v = &ref
		t.memo[i] = v
	}
	if depth+v.height > calendarDepthLimit {
		return nil, errCalendarTable
	}
	return v, nil
}

func (t *calendarColumns) sequence(items []any, shape *calendarShape, depth int) (*columnValue, error) {
	if len(items) > calendarTableNodes-t.nodes {
		return nil, errCalendarExpanded
	}
	v := &columnValue{shape: shape, items: make([]*columnValue, len(items)), bytes: 2 + max(0, len(items)-1)}
	if shape != nil {
		v.bytes += shape.bytes
	}
	for i, item := range items {
		child, err := t.measure(item, depth+1)
		if err != nil {
			return nil, err
		}
		v.items[i] = child
		v.height = max(v.height, child.height+1)
		v.bytes += child.bytes
		if v.bytes > calendarTableBytes {
			return nil, errCalendarExpanded
		}
	}
	return v, nil
}

func (v *columnValue) arrayLength() int {
	if v.table != nil {
		return v.table.count
	}
	if v.items != nil && v.shape == nil {
		return len(v.items)
	}
	return -1
}

func (v *columnValue) appendJSON(out []byte) []byte {
	if v.table != nil {
		return v.table.appendJSON(out)
	}
	if v.items == nil {
		return append(out, v.encoded...)
	}
	open, close := byte('['), byte(']')
	if v.shape != nil {
		open, close = '{', '}'
	}
	out = append(out, open)
	for i, item := range v.items {
		if i > 0 {
			out = append(out, ',')
		}
		if v.shape != nil {
			out = append(out, v.shape.keys[i]...)
		}
		out = item.appendJSON(out)
	}
	return append(out, close)
}

// JSON.stringify leaves HTML characters and the Unicode line separators literal.
func appendCalendarString(out []byte, s string) []byte {
	out = append(out, '"')
	start := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c != 0xff && c >= ' ' && c != '"' && c != '\\' {
			continue
		}
		out = append(out, s[start:i]...)
		switch c {
		case 0xff:
			out = append(out, "\\u"...)
			out = append(out, s[i+1:i+5]...)
			i += 4
		case '"', '\\':
			out = append(out, '\\', c)
		case '\b':
			out = append(out, '\\', 'b')
		case '\f':
			out = append(out, '\\', 'f')
		case '\n':
			out = append(out, '\\', 'n')
		case '\r':
			out = append(out, '\\', 'r')
		case '\t':
			out = append(out, '\\', 't')
		default:
			out = append(out, "\\u00"...)
			if c < 16 {
				out = append(out, '0')
			}
			out = strconv.AppendUint(out, uint64(c), 16)
		}
		start = i + 1
	}
	out = append(out, s[start:]...)
	return append(out, '"')
}

type columnTable struct {
	count  int
	groups []columnGroup
	order  []columnRow // only needed for explicit row lists
}

type columnRow struct {
	group *columnGroup
	index int
}

type columnGroup struct {
	shape   *calendarShape
	rows    []*columnValue
	columns []calendarColumn
}

type calendarColumn struct {
	constant *columnValue
	values   *columnValue
	picks    []*columnValue
}

func (t *calendarColumns) measureTable(body []any, depth int) (*columnValue, error) {
	if len(body) < 2 || depth == calendarDepthLimit {
		return nil, errCalendarTable
	}
	count, ok := calendarIndex(body[0], calendarTableNodes+1)
	if !ok || count == 0 {
		if n, ok := body[0].(float64); ok && n > calendarTableNodes {
			return nil, errCalendarExpanded
		}
		return nil, errCalendarTable
	}
	if err := t.charge(count); err != nil {
		return nil, err
	}
	table := &columnTable{count: count}
	v := &columnValue{table: table, bytes: count + 1, height: 1}
	remaining := count
	for _, item := range body[1:] {
		group, ok := item.([]any)
		if !ok || len(group) < 2 {
			return nil, errCalendarTable
		}
		i, ok := calendarIndex(group[0], len(t.shapes))
		if !ok || len(group)-2 != len(t.shapes[i].keys) {
			return nil, errCalendarTable
		}
		g := columnGroup{shape: t.shapes[i]}
		m := count
		if group[1] == nil {
			if len(body) != 2 {
				return nil, errCalendarTable
			}
		} else {
			rows, err := t.measure(group[1], depth+1)
			if err != nil {
				return nil, err
			}
			v.height = max(v.height, rows.height+1)
			m = rows.arrayLength()
			if m <= 0 || m > remaining || rows.table != nil {
				return nil, errCalendarTable
			}
			g.rows = rows.items
			last := -1
			for _, row := range g.rows {
				index, ok := calendarIndex(row.scalar, count)
				if !ok || index <= last {
					return nil, errCalendarTable
				}
				last = index
			}
		}
		remaining -= m
		if len(g.shape.keys) > (calendarTableNodes-t.nodes)/m {
			return nil, errCalendarExpanded
		}
		t.nodes += m * len(g.shape.keys)
		rowBytes := 2 + max(0, len(g.shape.keys)-1) + g.shape.bytes
		if rowBytes > (calendarTableBytes-v.bytes)/m {
			return nil, errCalendarExpanded
		}
		v.bytes += m * rowBytes
		for _, encoded := range group[2:] {
			column, err := t.measureColumn(encoded, depth, m, v)
			if err != nil {
				return nil, err
			}
			g.columns = append(g.columns, column)
		}
		table.groups = append(table.groups, g)
	}
	if remaining != 0 {
		return nil, errCalendarTable
	}
	// Only after all groups fit and all lengths match can we allocate the row order.
	if table.groups[0].rows != nil {
		table.order = make([]columnRow, count)
		for i := range table.groups {
			g := &table.groups[i]
			for j, row := range g.rows {
				index := int(row.scalar.(float64))
				if table.order[index].group != nil {
					return nil, errCalendarTable
				}
				table.order[index] = columnRow{g, j}
			}
		}
	}
	return v, nil
}

func (t *calendarColumns) measureColumn(encoded any, depth, m int, parent *columnValue) (calendarColumn, error) {
	var column calendarColumn
	tag, _ := encoded.(map[string]any)
	if value, ok := tag["k"]; ok && len(tag) == 1 {
		constant, err := t.measure(value, depth+2)
		if err != nil {
			return column, err
		}
		parent.height = max(parent.height, constant.height+2)
		if constant.bytes > (calendarTableBytes-parent.bytes)/m {
			return column, errCalendarExpanded
		}
		parent.bytes += m * constant.bytes
		column.constant = constant
		return column, nil
	}
	if body, ok := tag["d"].([]any); ok && len(tag) == 1 {
		if len(body) != 2 {
			return column, errCalendarTable
		}
		entries, err := t.measure(body[0], depth+1)
		if err != nil {
			return column, err
		}
		picks, err := t.measure(body[1], depth+1)
		if err != nil {
			return column, err
		}
		if entries.arrayLength() <= 0 || picks.arrayLength() != m || picks.table != nil {
			return column, errCalendarTable
		}
		parent.height = max(parent.height, entries.height+1, picks.height+1)
		column.values, column.picks = entries, picks.items
		for _, pick := range column.picks {
			i, ok := calendarIndex(pick.scalar, entries.arrayLength())
			if !ok {
				return column, errCalendarTable
			}
			parent.bytes += entries.elementBytes(i)
			if parent.bytes > calendarTableBytes {
				return column, errCalendarExpanded
			}
		}
		return column, nil
	}
	values, err := t.measure(encoded, depth+1)
	if err != nil {
		return column, err
	}
	if values.arrayLength() != m {
		return column, errCalendarTable
	}
	parent.height = max(parent.height, values.height+1)
	parent.bytes += values.bytes - m - 1 // remove array brackets and commas
	if parent.bytes > calendarTableBytes {
		return column, errCalendarExpanded
	}
	column.values = values
	return column, nil
}

func (t *columnTable) row(i int) columnRow {
	if t.order != nil {
		return t.order[i]
	}
	return columnRow{&t.groups[0], i}
}

func (c calendarColumn) cell(i int) (*columnValue, int) {
	if c.constant != nil {
		return c.constant, -1
	}
	if c.picks != nil {
		i = int(c.picks[i].scalar.(float64))
	}
	return c.values, i
}

func (v *columnValue) elementBytes(i int) int {
	if i < 0 {
		return v.bytes
	}
	if v.table == nil {
		return v.items[i].bytes
	}
	row := v.table.row(i)
	size := 2 + max(0, len(row.group.columns)-1) + row.group.shape.bytes
	for _, column := range row.group.columns {
		value, index := column.cell(row.index)
		size += value.elementBytes(index)
	}
	return size
}

func (t *columnTable) appendJSON(out []byte) []byte {
	out = append(out, '[')
	for i := range t.count {
		if i > 0 {
			out = append(out, ',')
		}
		out = t.row(i).appendJSON(out)
	}
	return append(out, ']')
}

func (r columnRow) appendJSON(out []byte) []byte {
	out = append(out, '{')
	for i, column := range r.group.columns {
		if i > 0 {
			out = append(out, ',')
		}
		out = append(out, r.group.shape.keys[i]...)
		value, index := column.cell(r.index)
		switch {
		case index < 0:
			out = value.appendJSON(out)
		case value.table != nil:
			out = value.table.row(index).appendJSON(out)
		default:
			out = value.items[index].appendJSON(out)
		}
	}
	return append(out, '}')
}

// The header pass has already checked JSON syntax. Read keys individually so
// duplicate tags and duplicate envelope fields cannot disappear into a map.
func readColumnJSON(dec *json.Decoder, raw []byte) (any, error) {
	start := dec.InputOffset()
	token, err := dec.Token()
	if err != nil {
		return nil, errCalendarTable
	}
	switch token {
	case json.Delim('{'):
		object := map[string]any{}
		for dec.More() {
			key, err := readColumnJSON(dec, raw)
			if err != nil {
				return nil, err
			}
			name, ok := key.(string)
			if _, exists := object[name]; !ok || exists {
				return nil, errCalendarTable
			}
			object[name], err = readColumnJSON(dec, raw)
			if err != nil {
				return nil, err
			}
		}
		_, err = dec.Token()
		return object, err
	case json.Delim('['):
		items := []any{}
		for dec.More() {
			item, err := readColumnJSON(dec, raw)
			if err != nil {
				return nil, err
			}
			items = append(items, item)
		}
		_, err = dec.Token()
		return items, err
	}
	if s, ok := token.(string); ok && strings.ContainsRune(s, utf8.RuneError) {
		literal := raw[start:dec.InputOffset()]
		return preserveSurrogates(literal[bytes.IndexByte(literal, '"')+1 : len(literal)-1]), nil
	}
	return token, nil
}

// encoding/json replaces unpaired UTF-16 surrogates with U+FFFD. Preserve them
// as 0xff followed by four hex digits. 0xff cannot occur in valid UTF-8.
func preserveSurrogates(literal []byte) string {
	var result strings.Builder
	start := 0
	for i := 0; i < len(literal); i++ {
		if literal[i] != '\\' {
			continue
		}
		if literal[i+1] != 'u' {
			i++
			continue
		}
		code, _ := strconv.ParseUint(string(literal[i+2:i+6]), 16, 16)
		if code >= 0xd800 && code <= 0xdbff && i+12 <= len(literal) && string(literal[i+6:i+8]) == "\\u" {
			next, _ := strconv.ParseUint(string(literal[i+8:i+12]), 16, 16)
			if next >= 0xdc00 && next <= 0xdfff {
				i += 11
				continue
			}
		}
		if code >= 0xd800 && code <= 0xdfff {
			result.WriteString(unquoteColumnPart(literal[start:i]))
			result.WriteByte(0xff)
			result.WriteString(strings.ToLower(string(literal[i+2 : i+6])))
			start = i + 6
		}
		i += 5
	}
	result.WriteString(unquoteColumnPart(literal[start:]))
	return result.String()
}

func unquoteColumnPart(part []byte) string {
	var s string
	_ = json.Unmarshal([]byte("\""+string(part)+"\""), &s)
	return s
}
