// SPDX-License-Identifier: MIT
package rows

import (
	"encoding/json"
	"testing"
	"time"
)

// #4254: missing is a state, never 0 or "--", and idle has no value.
func TestLiveSpeedWordsAndStates(t *testing.T) {
	at := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	value, usual, slow := 41.4, 86.0, 7.3
	for _, c := range []struct {
		got  *LiveSpeed
		want string
	}{
		{NewLiveSpeed(false, nil, &usual, &at), `{"state":"idle"}`},
		{NewLiveSpeed(true, nil, &usual, &at), `{"state":"missing"}`},
		{NewLiveSpeed(true, &value, &usual, &at), `{"state":"measured","tokensPerSecond":41.4,"usualTokensPerSecond":86,"measuredAt":"2026-12-31T09:00:00Z",` +
			`"text":{"en":"41 t/s · usually 86","zh":"41 t/s · 平时 86"},"short":{"en":"41 t/s","zh":"41 t/s"},` +
			`"spoken":{"en":"Measured output speed: 41 tokens per second, usually 86","zh":"实测输出速度每秒 41 个 token，平时 86"}}`},
		{NewLiveSpeed(true, &slow, nil, &at), `{"state":"measured","tokensPerSecond":7.3,"measuredAt":"2026-12-31T09:00:00Z",` +
			`"text":{"en":"7.3 t/s","zh":"7.3 t/s"},"short":{"en":"7.3 t/s","zh":"7.3 t/s"},` +
			`"spoken":{"en":"Measured output speed: 7.3 tokens per second","zh":"实测输出速度每秒 7.3 个 token"}}`},
	} {
		b, err := json.Marshal(c.got)
		if err != nil || string(b) != c.want {
			t.Errorf("got %s, want %s (%v)", b, c.want, err)
		}
	}
}
