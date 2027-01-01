// SPDX-License-Identifier: MIT
package appserver

import "context"

// CapabilityCockpitHistoryV1 opts in to the 7/30-day local performance history and rankings.
const CapabilityCockpitHistoryV1 = "cockpitHistoryV1"

type cockpitHistoryContextKey struct{}

// WithCockpitHistoryForTest is a context of a client that negotiated cockpitHistoryV1.
func WithCockpitHistoryForTest(ctx context.Context) context.Context {
	return context.WithValue(ctx, cockpitHistoryContextKey{}, true)
}

func CockpitHistoryEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitHistoryContextKey{}).(bool)
	return enabled
}

// CapabilityCockpitDisplayCoverageV1 extends local history with revision and omitted ranking counts.
const CapabilityCockpitDisplayCoverageV1 = "cockpitDisplayCoverageV1"

type cockpitDisplayCoverageContextKey struct{}

func CockpitDisplayCoverageEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitDisplayCoverageContextKey{}).(bool)
	return CockpitHistoryEnabled(ctx) && enabled
}

// CapabilityCockpitQuotaDaysV1 (#4253) extends local history with the quota each subscription used, per local date.
const CapabilityCockpitQuotaDaysV1 = "cockpitQuotaDaysV1"

type cockpitQuotaDaysContextKey struct{}

// WithCockpitQuotaDaysForTest is a context of a client that negotiated cockpitHistoryV1 and cockpitQuotaDaysV1.
func WithCockpitQuotaDaysForTest(ctx context.Context) context.Context {
	return context.WithValue(WithCockpitHistoryForTest(ctx), cockpitQuotaDaysContextKey{}, true)
}

func CockpitQuotaDaysEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitQuotaDaysContextKey{}).(bool)
	return CockpitHistoryEnabled(ctx) && enabled
}

// CapabilityCockpitLocalCountsV1 opts into the independent local count projection.
const CapabilityCockpitLocalCountsV1 = "cockpitLocalCountsV1"

type cockpitLocalCountsContextKey struct{}

func WithCockpitLocalCountsForTest(ctx context.Context) context.Context {
	return context.WithValue(ctx, cockpitLocalCountsContextKey{}, true)
}

func CockpitLocalCountsEnabled(ctx context.Context) bool {
	enabled, _ := ctx.Value(cockpitLocalCountsContextKey{}).(bool)
	return enabled
}
