package quota

import (
	"path/filepath"
	"time"
)

// The inspected Cursor/Grok contracts do not establish a common seat/principal
// ID. Equal usage, resets, email or installation never creates an alias. Keep the
// two source refs separate and non-additive until a verified link contract exists.
func unverifiedXSubscription() *SharedPoolBinding {
	return &SharedPoolBinding{Kind: "x-subscription", Status: "unverified", Additive: false}
}

func xSubscriptionPath(cache string) string {
	return filepath.Join(cache, "observed", "x-subscription-attempt.json")
}

func xSubscriptionDue(cache, provider string, now time.Time) bool {
	return (provider != "cursor" && provider != "grok") || readBudgetDue(xSubscriptionPath(cache), now)
}
