// SPDX-License-Identifier: MIT
package rows

import (
	"cmp"
	"slices"
)

// SignalWord is one word that a reader, the detection or a gate reports.
type SignalWord struct {
	Channel SignalChannel
	Value   string
}

// SignalWords is every one of them, for the tests outside this package.
func SignalWords() (out []SignalWord) {
	for key := range signalCodes {
		out = append(out, SignalWord{key.Channel, key.Value})
	}
	slices.SortFunc(out, func(a, b SignalWord) int {
		return cmp.Or(cmp.Compare(a.Channel, b.Channel), cmp.Compare(a.Value, b.Value))
	})
	return out
}
