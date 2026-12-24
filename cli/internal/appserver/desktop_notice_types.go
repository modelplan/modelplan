// SPDX-License-Identifier: MIT
package appserver

import "github.com/modelplan/modelplan/cli/internal/appserver/wire"

const DesktopNoticeLimit = wire.DesktopNoticeLimit

// The episode logic and the transport share one set of types; wire declares them.
type (
	DesktopNotice         = wire.DesktopNotice
	DesktopNoticeSettings = wire.DesktopNoticeSettings
	DesktopNoticeKind     = wire.DesktopNoticeKind
	DesktopNoticeKey      = wire.DesktopNoticeKey
	DesktopNoticeForm     = wire.DesktopNoticeForm
)

const (
	DesktopNoticeForecast = wire.DesktopNoticeForecast
	DesktopNoticeExpiring = wire.DesktopNoticeExpiring
	DesktopNoticeStale    = wire.DesktopNoticeStale

	DesktopPaceTooFast      = wire.DesktopPaceTooFast
	DesktopPaceNearlyOut    = wire.DesktopPaceNearlyOut
	DesktopPaceFiveHour     = wire.DesktopPaceFiveHour
	DesktopExtraResetExpiry = wire.DesktopExtraResetExpiry
	DesktopDataStale        = wire.DesktopDataStale

	DesktopFormDeck        = wire.DesktopFormDeck
	DesktopFormGlance      = wire.DesktopFormGlance
	DesktopFormDiagnostics = wire.DesktopFormDiagnostics
)
