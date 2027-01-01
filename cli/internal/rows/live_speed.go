// SPDX-License-Identifier: MIT
package rows

import (
	"math"
	"strconv"
	"time"
)

// LiveSpeed (liveSpeedV1, #4254) is a measured output speed, ready to draw: a surface computes, cuts and classifies
// nothing. It is never a model's published speed. Value, time and words are present only when State is measured.
type LiveSpeed struct {
	State           LiveSpeedState `json:"state"`
	TokensPerSecond *float64       `json:"tokensPerSecond,omitempty" null:"forbidden" schema:"minimum=0"`
	// UsualTokensPerSecond: what the session's model, effort and speed mode did over the last 28 days. A session only.
	UsualTokensPerSecond *float64 `json:"usualTokensPerSecond,omitempty" null:"forbidden" schema:"minimum=0"`
	// MeasuredAt is when the newest request behind the value ended.
	MeasuredAt *time.Time `json:"measuredAt,omitempty" null:"forbidden"`
	// Text is the value with its usual value, Short the value alone for where there is no room, Spoken the sentence.
	Text   *Text `json:"text,omitempty" null:"forbidden"`
	Short  *Text `json:"short,omitempty" null:"forbidden"`
	Spoken *Text `json:"spoken,omitempty" null:"forbidden"`
}

// NewLiveSpeed: a value says measured, whatever running says; without one a running session or account is missing
// and another is idle.
func NewLiveSpeed(running bool, value, usual *float64, measuredAt *time.Time) *LiveSpeed {
	if value == nil {
		if running {
			return &LiveSpeed{State: LiveSpeedMissing}
		}
		return &LiveSpeed{State: LiveSpeedIdle}
	}
	v, n := *value, speedNumber(*value)
	short := n + " t/s"
	text := Text{EN: short, ZH: short}
	spoken := Text{EN: "Measured output speed: " + n + " tokens per second", ZH: "实测输出速度每秒 " + n + " 个 token"}
	out := &LiveSpeed{State: LiveSpeedMeasured, TokensPerSecond: &v, MeasuredAt: measuredAt, Short: &Text{EN: short, ZH: short}}
	if usual != nil {
		u, m := *usual, speedNumber(*usual)
		out.UsualTokensPerSecond = &u
		text.EN, text.ZH = text.EN+" · usually "+m, text.ZH+" · 平时 "+m
		spoken.EN, spoken.ZH = spoken.EN+", usually "+m, spoken.ZH+"，平时 "+m
	}
	out.Text, out.Spoken = &text, &spoken
	return out
}

// speedNumber is a speed as it reads: whole from 10 on, one decimal below.
func speedNumber(v float64) string {
	p := 1.0
	if v < 10 {
		p = 10
	}
	return strconv.FormatFloat(math.Round(v*p)/p, 'f', -1, 64)
}
