// SPDX-License-Identifier: MIT
package queries

import (
	"encoding/json"
	"fmt"
	"slices"
	"testing"
)

func TestCockpitThresholdRequiresNegotiationAndCommittedValue(t *testing.T) {
	for _, tc := range []struct {
		raw     string
		enabled bool
		want    int
		ok      bool
	}{
		{"", false, 25, true}, {"{}", false, 25, true}, {`{"redBelow":10}`, true, 10, true},
		{`{"redBelow":15}`, true, 15, true}, {`{"redBelow":20}`, true, 20, true}, {`{"redBelow":25}`, true, 25, true},
		{`{"redBelow":30}`, true, 30, true}, {`{"redBelow":40}`, true, 40, true}, {`{"redBelow":16}`, true, 0, false},
		{`{"redBelow":10}`, false, 0, false}, {`{"redBelow":null}`, true, 0, false},
		{`{"redBelow":17}`, true, 0, false}, {`{"redBelow":0}`, true, 0, false},
		{`{"redBelow":25,"path":"secret"}`, true, 0, false}, {"null", true, 0, false},
	} {
		got, err := cockpitParams(json.RawMessage(tc.raw), tc.enabled, false)
		if (err == nil) != tc.ok || (tc.ok && got.RedBelow != tc.want) {
			t.Errorf("params %s negotiated=%v: got %d, %v", tc.raw, tc.enabled, got.RedBelow, err)
		}
	}
}

// AUD-05: the hidden subscriptions need their own capability and hold distinct subscription references only.
func TestCockpitHiddenSubscriptionsRequireNegotiationAndReferences(t *testing.T) {
	const a, b = "aaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbb"
	many := make([]string, 129)
	for i := range many {
		many[i] = fmt.Sprintf("%016x", i)
	}
	tooMany, _ := json.Marshal(many)
	for _, tc := range []struct {
		raw     string
		enabled bool
		want    []string
		ok      bool
	}{
		{`{}`, true, nil, true}, {`{"hiddenSubscriptions":[]}`, true, []string{}, true},
		{`{"hiddenSubscriptions":["` + b + `","` + a + `"]}`, true, []string{b, a}, true},
		{`{"hiddenSubscriptions":["` + a + `"]}`, false, nil, false}, {`{"hiddenSubscriptions":null}`, true, nil, false},
		{`{"hiddenSubscriptions":[null]}`, true, nil, false}, {`{"hiddenSubscriptions":["claude#1"]}`, true, nil, false},
		{`{"hiddenSubscriptions":["` + a + `","` + a + `"]}`, true, nil, false}, {`{"hiddenSubscriptions":` + string(tooMany) + `}`, true, nil, false},
		// The decoder matches names without regard to case, so only the exact spelling is a parameter.
		{`{"HiddenSubscriptions":["` + a + `"]}`, false, nil, false}, {`{"hiddensubscriptions":["claude#1"]}`, true, nil, false},
		{`{"hiddenSubscriptions":[],"HiddenSubscriptions":["` + a + `","` + a + `"]}`, true, nil, false}, {`{"RedBelow":10}`, true, nil, false},
	} {
		got, err := cockpitParams(json.RawMessage(tc.raw), false, tc.enabled)
		if (err == nil) != tc.ok || (tc.ok && (got.RedBelow != 25 || !slices.Equal(got.HiddenSubscriptions, tc.want))) {
			t.Errorf("params %.80s negotiated=%v: got %+v, %v", tc.raw, tc.enabled, got, err)
		}
	}
}
