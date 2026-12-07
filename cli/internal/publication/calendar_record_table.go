// SPDX-License-Identifier: MIT
package publication

import (
	"encoding/json"
	"errors"
)

var errCalendarTable = errors.New("calendar: invalid record table")

// Expand only the verified publication's record-table-v1 representation. The
// expanded output is bounded separately from the downloaded envelope because
// one table entry can be referenced repeatedly.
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
	budget := 8 * calendarBudget
	index := func(value any, length int) (int, bool) {
		n, ok := value.(float64)
		if !ok || n < 0 || n >= float64(length) || n != float64(int(n)) {
			return 0, false
		}
		return int(n), true
	}
	var expand func(any, int) (any, error)
	expand = func(value any, depth int) (any, error) {
		budget -= 16
		if budget < 0 || depth > 64 {
			return nil, errCalendarTable
		}
		switch node := value.(type) {
		case nil, bool, float64:
			return node, nil
		case string:
			budget -= 6 * len(node)
			return node, nil
		case []any:
			list := make([]any, 0, len(node))
			for _, item := range node {
				item, err := expand(item, depth+1)
				if err != nil {
					return nil, err
				}
				list = append(list, item)
			}
			return list, nil
		case map[string]any:
			if len(node) != 1 {
				return nil, errCalendarTable
			}
			if ref, ok := node["r"]; ok {
				if i, valid := index(ref, len(table.Records)); valid {
					return expand(table.Records[i], depth+1)
				}
			}
			if ref, ok := node["s"]; ok {
				if i, valid := index(ref, len(table.Texts)); valid {
					return expand(table.Texts[i], depth+1)
				}
			}
			fields, ok := node["o"].([]any)
			if !ok || len(fields) == 0 {
				return nil, errCalendarTable
			}
			shape, ok := index(fields[0], len(table.Shapes))
			if !ok || len(table.Shapes[shape]) != len(fields)-1 {
				return nil, errCalendarTable
			}
			object := make(map[string]any, len(fields)-1)
			for i, key := range table.Shapes[shape] {
				budget -= 6 * len(key)
				if _, duplicate := object[key]; duplicate {
					return nil, errCalendarTable
				}
				field, err := expand(fields[i+1], depth+1)
				if err != nil {
					return nil, err
				}
				object[key] = field
			}
			return object, nil
		default:
			return nil, errCalendarTable
		}
	}
	result, err := expand(table.Data, 0)
	if err != nil || budget < 0 {
		return nil, errCalendarTable
	}
	return json.Marshal(result)
}
