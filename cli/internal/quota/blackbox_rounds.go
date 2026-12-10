// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
)

// The reader black box (D692): which round each ZCode / Z.ai and Codex read belongs to, and what it did.
// Rounds exist only while the owner has the black box on (blackbox.Enabled); otherwise every call here
// is a no-op on a nil round.

func init() { blackbox.SetCodes(append(append([]string{}, readerErrorCodes...), zaiNoLimitsCode)) }

const zaiQuotaPath = "/api/monitor/usage/quota/limit"

// blackboxLabel names the answers whose shape the black box may keep; any other request records its
// status only.
func blackboxLabel(url string) string {
	if strings.HasSuffix(url, zaiQuotaPath) {
		return "zai.quota_limit"
	}
	return ""
}

func blackboxTrigger(ctx context.Context) string {
	fallback := blackbox.TriggerAuto
	if IsManualRefresh(ctx) {
		fallback = blackbox.TriggerManual
	}
	return blackbox.TriggerOf(ctx, fallback)
}

// blackboxAnswer records one HTTP answer on the round carried by ctx.
func blackboxAnswer(ctx context.Context, label string, status int, contentType string, body []byte) {
	r := blackbox.From(ctx)
	if label == "" || body == nil {
		r.Status(status)
		return
	}
	r.Response(label, status, contentType, body)
}

// blackboxSkip writes a round in which nothing was asked.
func blackboxSkip(ctx context.Context, cache, provider, route, reason string) {
	_, r := blackbox.Begin(ctx, cache, provider, blackboxTrigger(ctx))
	r.Route(route)
	r.Skip(reason)
	r.Finish()
}

// zaiBlackboxRoute: the route words of the ZCode / Z.ai rows.
func zaiBlackboxRoute(p Paths, x Selection) string {
	if zcodeLoginRoute(p, x.Provider) {
		return "saved-login"
	}
	if _, has, err := loadManualKeyChecked(p.Cache, x.Provider); err == nil && has {
		return "pasted-key"
	}
	if g, ok := p.ReaderAccessGrant(x.Provider); ok && g.ConfigSource != nil {
		return "provider-file"
	}
	return "detected-key"
}

// blackboxCard is the card state a published entry leads to (connections.go quotaLevel: windows shown
// whenever there are any; a failure with windows is a stale card).
func blackboxCard(ok bool, windows int) string {
	switch {
	case ok && windows > 0:
		return "fresh"
	case ok:
		return "no_usage_windows"
	case windows > 0:
		return "stale"
	}
	return "unreadable"
}

// blackboxCache names what a round did to the last good windows.
func blackboxCache(r *blackbox.Round, attemptOK bool, shown, before int, code string) {
	switch {
	case attemptOK:
		r.Cache("replaced", "fresh_read")
	case shown > 0:
		r.Cache("kept_last_good", "failure_kept")
	case before > 0:
		r.Cache("cleared", code)
	default:
		r.Cache("none", "no_previous")
	}
}
