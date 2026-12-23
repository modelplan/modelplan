// SPDX-License-Identifier: MIT
package appserver

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/rows"
)

const DesktopNoticeLimit = 128

// DesktopNotice is an active notice, identified across rows snapshots by ID.
// A missing ID in a later set cancels it. An absent window identifies the whole subscription.
type DesktopNotice struct {
	ID              string
	Kind            DesktopNoticeKind
	SubscriptionRef string
	WindowID        string
	TextKey         DesktopNoticeKey
	Text            rows.Text
	Form            DesktopNoticeForm
	ExpiresAt       *time.Time
	UsedPercent     *float64
	DaysBegun       *int
	RunsOutAt       *time.Time
}

// DesktopNoticeSettings is the complete current app policy. It is sent by the
// client so the engine never reads presentation preferences from disk.
type DesktopNoticeSettings struct {
	Enabled             bool
	Forecast            bool
	Expiring            bool
	Stale               bool
	HiddenSubscriptions []string
}

type DesktopNoticeKind string

const (
	DesktopNoticeForecast DesktopNoticeKind = "forecast"
	DesktopNoticeExpiring DesktopNoticeKind = "expiring"
	DesktopNoticeStale    DesktopNoticeKind = "stale"
)

type DesktopNoticeKey string

const (
	DesktopPaceTooFast      DesktopNoticeKey = "quotaTooFast"
	DesktopPaceNearlyOut    DesktopNoticeKey = "quotaNearlyOut"
	DesktopPaceFiveHour     DesktopNoticeKey = "quotaFiveHourRunOut"
	DesktopExtraResetExpiry DesktopNoticeKey = "extraResetExpiring"
	DesktopDataStale        DesktopNoticeKey = "dataStale"
)

type DesktopNoticeForm string

const (
	DesktopFormDeck        DesktopNoticeForm = "deck"
	DesktopFormGlance      DesktopNoticeForm = "glance"
	DesktopFormDiagnostics DesktopNoticeForm = "diagnostics"
)
