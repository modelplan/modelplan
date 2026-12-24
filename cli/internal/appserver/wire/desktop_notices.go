// SPDX-License-Identifier: MIT
package wire

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

const DesktopNoticeLimit = 128

// DesktopNotice is an active notice, identified across rows snapshots by ID.
// A missing ID in a later set cancels it. An absent window identifies the whole subscription.
type DesktopNotice struct {
	ID              string            `json:"id" schema:"pattern=^[a-f0-9]{32}$,maxLength=32"`
	Kind            DesktopNoticeKind `json:"kind"`
	SubscriptionRef string            `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	WindowID        string            `json:"windowId,omitempty" null:"forbidden" schema:"maxLength=128"`
	TextKey         DesktopNoticeKey  `json:"textKey"`
	Text            rows.Text         `json:"text"`
	Form            DesktopNoticeForm `json:"form"`
	ExpiresAt       *time.Time        `json:"expiresAt,omitempty" null:"forbidden"`
	UsedPercent     *float64          `json:"usedPercent,omitempty" null:"forbidden" schema:"minimum=0,maximum=100"`
	DaysBegun       *int              `json:"daysBegun,omitempty" null:"forbidden" schema:"minimum=1"`
	RunsOutAt       *time.Time        `json:"runsOutAt,omitempty" null:"forbidden"`
}

// DesktopNoticeSettings is the complete current app policy. It is sent by the
// client so the engine never reads presentation preferences from disk.
type DesktopNoticeSettings struct {
	Enabled             bool     `json:"enabled"`
	Forecast            bool     `json:"forecast"`
	Expiring            bool     `json:"expiring"`
	Stale               bool     `json:"stale"`
	HiddenSubscriptions []string `json:"hiddenSubscriptions" schema:"maxItems=256,uniqueItems=true"`
}
