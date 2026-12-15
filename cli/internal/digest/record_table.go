// SPDX-License-Identifier: MIT
package digest

import (
	"bytes"
	"encoding/json"
	"errors"
	"regexp"
)

// Client schemaVersion 2 carries its data as the publication's lossless record table
// ("record-table-v1": repeated object shapes, long texts and large records stored once).
// The expansion keeps every object's key order and every number's exact text, so the
// expanded data reads the same as the schemaVersion 1 body the producer packed.
// Bounds mirror the producer's decoder: table sizes, depth, node count, reference cycles
// and the expanded size (one record can be referenced many times).
const (
	recordTableExpandLimit = 8 << 20
	recordTableNodeLimit   = 2_000_000
	recordTableDepthLimit  = 64
)

var errRecordTable = errors.New("client: invalid record table")

// privateField is the producer's assertPublicField list: a shape may not name a private field.
var privateField = regexp.MustCompile("(?i)^(pages|payload|raw|rawPayload|rawSnapshot|accountRef|credentialRef|apiKey|api_key|accessToken|authorization|owner|prompt|prompts|quotaSnapshot|localReservations|privateQuota|newsAIRecords|password|secret|credentials|cookies|balances)$")

type memoRecord struct {
	out    []byte
	height int // nesting below the record, so a shared record cannot bypass the depth limit
}

type recordTable struct {
	shapes  [][]string
	texts   []string
	records []any
	memo    map[int]memoRecord
	active  map[int]bool
	nodes   int
	spent   int // bytes produced by record expansions, unused records included
	height  int // deepest level reached by the current expansion
}

func expandRecordTable(raw json.RawMessage) (json.RawMessage, error) {
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || len(fields) != 5 {
		return nil, errRecordTable
	}
	for _, key := range []string{"data", "format", "records", "shapes", "texts"} {
		if _, ok := fields[key]; !ok {
			return nil, errRecordTable
		}
	}
	for _, key := range []string{"records", "shapes", "texts"} {
		if !bytes.HasPrefix(bytes.TrimSpace(fields[key]), []byte("[")) {
			return nil, errRecordTable
		}
	}
	var format string
	t := recordTable{memo: map[int]memoRecord{}, active: map[int]bool{}}
	var shapes, texts []any
	if json.Unmarshal(fields["format"], &format) != nil || format != "record-table-v1" ||
		json.Unmarshal(fields["shapes"], &shapes) != nil || json.Unmarshal(fields["texts"], &texts) != nil ||
		len(shapes) > 50_000 || len(texts) > 100_000 {
		return nil, errRecordTable
	}
	// Strict types, as the producer's decoder checks them: a JSON null is never read as "".
	for _, text := range texts {
		s, ok := text.(string)
		if !ok {
			return nil, errRecordTable
		}
		t.texts = append(t.texts, s)
	}
	for _, value := range shapes {
		keys, ok := value.([]any)
		if !ok {
			return nil, errRecordTable
		}
		shape := make([]string, 0, len(keys))
		seen := make(map[string]bool, len(keys))
		for _, k := range keys {
			key, ok := k.(string)
			if !ok || seen[key] || privateField.MatchString(key) {
				return nil, errRecordTable
			}
			seen[key] = true
			shape = append(shape, key)
		}
		t.shapes = append(t.shapes, shape)
	}
	var data any
	if decodeNumbers(fields["records"], &t.records) != nil || decodeNumbers(fields["data"], &data) != nil || len(t.records) > 100_000 {
		return nil, errRecordTable
	}
	out, err := t.expand(data, 0)
	if err != nil {
		return nil, err
	}
	// Unused definitions are still checked, as the producer's decoder does.
	for i := range t.records {
		if _, err := t.expand(map[string]any{"r": json.Number(itoa(i))}, 0); err != nil {
			return nil, err
		}
	}
	return out, nil
}

func decodeNumbers(raw json.RawMessage, v any) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	if err := d.Decode(v); err != nil {
		return err
	}
	if d.More() {
		return errRecordTable
	}
	return nil
}

func itoa(i int) string { b, _ := json.Marshal(i); return string(b) }

func tableIndex(v any, length int) (int, bool) {
	n, ok := v.(json.Number)
	if !ok {
		return 0, false
	}
	i, err := n.Int64()
	if err != nil || i < 0 || i >= int64(length) {
		return 0, false
	}
	return int(i), true
}

func (t *recordTable) expand(v any, depth int) ([]byte, error) {
	t.nodes++
	if t.nodes > recordTableNodeLimit || depth > recordTableDepthLimit {
		return nil, errRecordTable
	}
	t.height = max(t.height, depth)
	var out []byte
	switch node := v.(type) {
	case nil:
		out = []byte("null")
	case bool:
		out = []byte("false")
		if node {
			out = []byte("true")
		}
	case json.Number:
		out = []byte(node.String())
	case string:
		out = jsonString(node)
	case []any:
		var b bytes.Buffer
		b.WriteByte('[')
		for i, item := range node {
			if i > 0 {
				b.WriteByte(',')
			}
			part, err := t.expand(item, depth+1)
			if err != nil {
				return nil, err
			}
			b.Write(part)
			if b.Len() > recordTableExpandLimit {
				return nil, errRecordTable
			}
		}
		b.WriteByte(']')
		out = b.Bytes()
	case map[string]any:
		if len(node) != 1 {
			return nil, errRecordTable
		}
		if ref, ok := node["s"]; ok {
			i, valid := tableIndex(ref, len(t.texts))
			if !valid {
				return nil, errRecordTable
			}
			out = jsonString(t.texts[i])
			break
		}
		if ref, ok := node["r"]; ok {
			i, valid := tableIndex(ref, len(t.records))
			if !valid {
				return nil, errRecordTable
			}
			if cached, ok := t.memo[i]; ok {
				if depth+cached.height > recordTableDepthLimit {
					return nil, errRecordTable
				}
				t.height = max(t.height, depth+cached.height)
				return cached.out, nil
			}
			if t.active[i] {
				return nil, errRecordTable
			}
			t.active[i] = true
			outer := t.height
			t.height = depth
			part, err := t.expand(t.records[i], depth+1)
			delete(t.active, i)
			if err != nil {
				return nil, err
			}
			t.memo[i] = memoRecord{out: part, height: t.height - depth}
			t.height = max(outer, t.height)
			t.spent += len(part)
			if t.spent > recordTableExpandLimit {
				return nil, errRecordTable
			}
			return part, nil
		}
		fields, ok := node["o"].([]any)
		if !ok || len(fields) == 0 {
			return nil, errRecordTable
		}
		s, valid := tableIndex(fields[0], len(t.shapes))
		if !valid || len(t.shapes[s]) != len(fields)-1 {
			return nil, errRecordTable
		}
		var b bytes.Buffer
		b.WriteByte('{')
		for i, key := range t.shapes[s] {
			if i > 0 {
				b.WriteByte(',')
			}
			b.Write(jsonString(key))
			b.WriteByte(':')
			part, err := t.expand(fields[i+1], depth+1)
			if err != nil {
				return nil, err
			}
			b.Write(part)
			if b.Len() > recordTableExpandLimit {
				return nil, errRecordTable
			}
		}
		b.WriteByte('}')
		out = b.Bytes()
	default:
		return nil, errRecordTable
	}
	if len(out) > recordTableExpandLimit {
		return nil, errRecordTable
	}
	return out, nil
}

func jsonString(s string) []byte {
	var b bytes.Buffer
	e := json.NewEncoder(&b)
	e.SetEscapeHTML(false)
	_ = e.Encode(s)
	return bytes.TrimSuffix(b.Bytes(), []byte("\n"))
}
