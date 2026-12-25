// SPDX-License-Identifier: MIT
package publication

import "encoding/json"

// CalendarCount is a record table's size by the CLI's own count: 16 per value, 6 per byte of text and key.
func CalendarCount(raw json.RawMessage) (int, error) {
	var table struct {
		Shapes  [][]string
		Texts   []string
		Records []any
		Data    any
	}
	if err := json.Unmarshal(raw, &table); err != nil {
		return 0, err
	}
	t := calendarTable{shapes: table.Shapes, texts: table.Texts, records: table.Records, measured: map[int]expandedCost{}}
	cost, err := t.measure(table.Data, 0)
	return cost.count, err
}
