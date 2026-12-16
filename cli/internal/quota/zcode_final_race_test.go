// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// macrevb-1641-1 (CR-1641-race). Invariant: telemetry-state.json is never opened unless the live consent
// store is asked immediately before that open; a withdrawal while the two reset tokens are decoded reads nothing.
func TestZCodeResetCredentialsAskConsentRightBeforeTheTelemetryOpen(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "telemetry-state.json"), []byte(`{"deviceMid":"synthetic-device"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store := map[string]any{"zcodejwttoken": "jwt-synthetic", "oauth:zai:access_token": "maas-synthetic"}
	run := func(withdrawOnDecode int) (auth zcodeResetAuth, telemetryOpens int) {
		old := zcodeLoginRead
		defer func() { zcodeLoginRead = old }()
		zcodeLoginRead = func(path string) ([]byte, error) {
			if filepath.Base(path) == "telemetry-state.json" {
				telemetryOpens++
			}
			return old(path)
		}
		standing, decodes := true, 0
		ctx := WithZaiConfigAccess(context.Background(), ZaiConfigAccess{Allowed: true, StillValid: func() bool { return standing }})
		open := func(s string) string {
			decodes++
			if decodes == withdrawOnDecode {
				standing = false // the grant is withdrawn during the final token decode
			}
			return s
		}
		return zcodeResetCredentials(ctx, store, open, "zai", "coding-plan", dir, time.Now()), telemetryOpens
	}
	if auth, n := run(0); n != 1 || !auth.ready() {
		t.Fatalf("control: the standing grant opens the telemetry file once and is ready, got %+v after %d opens", auth, n)
	}
	for _, at := range []int{1, 2} {
		if auth, n := run(at); n != 0 || auth.deviceMid != "" || auth.ready() {
			t.Fatalf("withdrawn at decode %d: telemetry file opened %d times, auth %+v", at, n, auth)
		}
	}
}
