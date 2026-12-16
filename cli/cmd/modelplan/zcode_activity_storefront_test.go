// SPDX-License-Identifier: MIT
package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/logindex"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestZCodeActivityMatchesVerifiedStorefront(t *testing.T) {
	const global = "https://api.z.ai/api/coding/paas/v4"
	const china = "https://open.bigmodel.cn/api/coding/paas/v4"
	for _, tc := range []struct {
		region, route, matching, other string
	}{
		{"global", "zcode.provider_file_key", global, china},
		{"bigmodel-cn", "zcode.provider_file_key", china, global},
		{"global", "zcode.signin", global, china},
		{"", "zcode.provider_file_key", global, china},
	} {
		t.Run(tc.route+"/"+tc.region, func(t *testing.T) {
			base := time.Now().UTC().Add(time.Minute).Truncate(time.Second)
			home, cache, put := b11RouteHome(t, tc.route, tc.region, base)
			at := func(seconds int) time.Time { return base.Add(time.Duration(seconds) * time.Second) }
			writeAt := func(path, body string, seconds int) {
				t.Helper()
				put(path, body)
				if err := os.Chtimes(path, at(seconds), at(seconds)); err != nil {
					t.Fatal(err)
				}
			}
			endpoint := func(url string, seconds int) {
				writeAt(quota.ZCodeCLIConfig(home), fmt.Sprintf(
					`{"model":{"main":"glm/glm-5.4"},"provider":{"glm":{"options":{"baseURL":%q}}}}`, url), seconds)
			}
			logPath := filepath.Join(home, ".zcode", "cli", "log", "synthetic.jsonl")
			var log string
			event := func(kind, turn string, seconds int) {
				log += fmt.Sprintf(`{"timestamp":%q,"event":%q,"sessionId":%q,"turnId":%q}`+"\n",
					at(seconds).Format(time.RFC3339Nano), kind, turn, turn)
				writeAt(logPath, log, seconds)
			}
			tick := base
			observe := appActivityClock(cache, func() time.Time { tick = tick.Add(time.Minute); return tick }, nil)
			check := func(seconds int, wantRunning bool) {
				t.Helper()
				a := consent.Capture()
				var running int
				for _, v := range observe(context.Background(), a, logindex.Ticket{}, at(seconds)) {
					if v.ToolID == "zai" && v.Phase != rows.ActivityPhaseFinished {
						running++
						if !v.BindingVerified || v.SubscriptionRef != b11Ref {
							t.Errorf("at +%ds: unexpected ZCode binding %+v", seconds, v)
						}
					}
				}
				if (running > 0) != wantRunning || running > 1 {
					t.Errorf("at +%ds: got %d running ZCode turns, want running=%v", seconds, running, wantRunning)
				}
			}
			checkClosed := func(seconds int) {
				t.Helper()
				check(seconds, false)
				if root, ref, since := quota.ZCodeActivity(cache, consent.Capture(), at(seconds)); root != "" || ref != "" || !since.IsZero() {
					t.Errorf("at +%ds: the closed ZCode gate returned root %q, ref %q, since %v", seconds, root, ref, since)
				}
			}
			endpoint(tc.matching, 0)
			if ref := quota.ZCodeSubscription(cache, consent.Capture(), at(1)); ref != b11Ref {
				t.Fatalf("setup: verified subscription = %q, want %q", ref, b11Ref)
			}
			event("turn.started", "before-switch", 2)
			if tc.region == "" {
				checkClosed(3)
				return
			}
			check(3, true)
			event("turn.completed", "before-switch", 4)
			endpoint(tc.other, 5)
			event("turn.started", "other-storefront", 6)
			checkClosed(7)
			endpoint(tc.matching, 8)
			check(9, false) // The turn started on the other storefront stays dark.
			event("turn.started", "after-return", 10)
			check(11, true)
			event("turn.completed", "after-return", 12)
			endpoint("https://api.example.test/v1", 13)
			event("turn.started", "unknown-storefront", 14)
			checkClosed(15)
			endpoint(tc.matching, 16)
			check(17, false)
			event("turn.started", "after-unknown", 18)
			check(19, true)
		})
	}
}
