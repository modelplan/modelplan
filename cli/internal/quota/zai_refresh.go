// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"time"

	"github.com/modelplan/modelplan/cli/internal/readers"
)

const (
	zaiSavedLogin   = "saved-login"
	zaiProviderFile = "provider-file"
	zaiPastedKey    = "pasted-key"
	zaiDetectedKey  = "detected-key"
)

// ZaiRefreshDiagnostic describes the quota read for the selected source.
// Dispatched is unknown for older cache entries and unfinished reservations.
type ZaiRefreshDiagnostic struct {
	Source     string     `json:"source"`
	Dispatched *bool      `json:"dispatched"`
	Result     string     `json:"result"`
	At         *time.Time `json:"at,omitempty"`
}

type zaiReadObservation struct {
	dispatched bool
	code       string
}

type zaiReadObservationKey struct{}

func observeZaiRead(ctx context.Context) (context.Context, *zaiReadObservation) {
	observation := &zaiReadObservation{}
	return context.WithValue(ctx, zaiReadObservationKey{}, observation), observation
}

func noteZaiRead(ctx context.Context, c *http.Client, code string) {
	if observation, ok := ctx.Value(zaiReadObservationKey{}).(*zaiReadObservation); ok {
		t, guarded := c.Transport.(*readers.ReadTransport)
		observation.dispatched = guarded && t.Dispatched()
		if observation.dispatched {
			markReadingDispatched(ctx)
		}
		observation.code = code
	}
}

func (o *zaiReadObservation) result(e nativeCacheEntry, source string, now time.Time) *ZaiRefreshDiagnostic {
	result := "ok"
	if e.Status != "ok" {
		result = e.ErrorCode
		if o.code != "" {
			result = o.code
		}
		result = ReaderErrorCode(result)
	}
	at := now.UTC()
	return &ZaiRefreshDiagnostic{Source: source, Dispatched: &o.dispatched, Result: result, At: &at}
}

func zaiSelectedSource(p Paths) string {
	switch {
	case zcodeLoginRoute(p, "zai"):
		return zaiSavedLogin
	case pastedGLMKeyRoute(p):
		return zaiPastedKey
	case legacyConfigRoute(p, "zai"):
		return zaiProviderFile
	default:
		return zaiDetectedKey
	}
}

func zaiDiagnosticRefresh(p Paths, source string, cached *ZaiRefreshDiagnostic, state string) *ZaiRefreshDiagnostic {
	if cached != nil && cached.Source == source && cached.Dispatched != nil {
		if note := zaiDeferredAt(p.Cache, source); cached.At != nil && note.After(*cached.At) {
			dispatched := false
			return &ZaiRefreshDiagnostic{Source: source, Dispatched: &dispatched, Result: "refresh_deferred"}
		}
		result := cached.Result
		if result != "ok" {
			result = ReaderErrorCode(result)
		}
		return &ZaiRefreshDiagnostic{Source: source, Dispatched: cached.Dispatched, Result: result}
	}
	result := diagnosticCause(state)
	r := &ZaiRefreshDiagnostic{Source: source, Result: result}
	switch result {
	case "not_read", "refresh_deferred", "no_key", "consent_required", savedKeyWaitsCode, "denied", "privacy_blocked",
		"no_provider_file", "not_admitted", "policy_pending", "catalogue_off", "update_required", "config_unavailable":
		dispatched := false
		r.Dispatched = &dispatched
	case "":
		r.Result = "unknown"
	}
	return r
}

// zaiAttemptPublished: a published result, or a key change that erased it, can leave the old reservation
// without an unfinished attempt. A reservation made after the key change is a new attempt; an entry of an
// earlier version does not tell when that was, only the deadline of the reading it erased. A reservation of an
// earlier version names no route, so after a key change it never counts.
func zaiAttemptPublished(p Paths, attempt readerAttempt) bool {
	at := *attempt.AttemptAt
	snap := loadNative(p.Cache)
	if snap == nil {
		return false
	}
	for _, entry := range snap.Providers {
		if entry.Provider != "zai" {
			continue
		}
		if entry.Status != "" {
			return !snap.ObservedAt.Before(at)
		}
		erased := entry.ReadingErasedAt
		if erased == nil {
			erased = entry.NativeNextAttemptAt
		}
		return attempt.Route == "" || erased == nil || !erased.Before(at)
	}
	return false
}

// Used only before the current source has a completed result. A recent
// deferral can coexist with an in-flight reservation, which alone does not
// prove that a request was sent.
func zaiPendingRefresh(p Paths, source string, now time.Time) (string, time.Time) {
	budget, _ := readReaderAttempt(p.Cache, "zai")
	var checkpoint time.Time
	checkpointRoute := ""
	configured := source == zaiProviderFile || source == zaiSavedLogin
	if configured {
		s := loadZaiConfigState(p.Cache)
		checkpoint, checkpointRoute = s.AttemptAt, s.AttemptRoute
	}
	// The reservation and the collector's checkpoint are shared by the routes: another route's attempt says nothing
	// about this one. An earlier version named no route and counted its reservation only on the key routes.
	own := budget.Route == source || budget.Route == "" && !configured
	// A checkpoint of an earlier version names none either; it is another route's when that route reserved before it.
	if checkpointRoute == "" {
		if at := budget.AttemptAt; at != nil && budget.Route != "" && !own && !checkpoint.Before(*at) {
			checkpoint = time.Time{}
		}
	} else if checkpointRoute != source {
		checkpoint = time.Time{}
	}
	// The dispatcher reserves the attempt before the collector writes its own checkpoint, so a read
	// interrupted between the two left only the reservation (AUD-04).
	if at := budget.AttemptAt; own && at != nil && at.After(checkpoint) && !zaiAttemptPublished(p, budget) {
		checkpoint = *at
	}
	if note := zaiDeferredAt(p.Cache, source); !note.IsZero() && !note.Before(checkpoint) {
		next := budget.NextAttemptAt
		if !next.After(now) {
			next = note.Add(zaiManualFloor)
		}
		return refreshDeferredState, next
	}
	if !checkpoint.IsZero() {
		return "unavailable:reader_error:timeout", time.Time{}
	}
	return "unavailable:not_read", time.Time{}
}
