package quota

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// The previous version stored an uncapped monthly amount as usedUsd, without a reset. Its month
// is unknown, so it is not shown until the provider is read again.
func TestCodexMigratedMonthlyCreditsWaitForANewRead(t *testing.T) {
	at := acctNow.Add(-time.Hour).Format(time.RFC3339)
	good := `{"schemaVersion":1,"status":"ok","observedAt":"` + at + `","windows":[{"kind":"monthly","limit":"credits",` +
		`"usedUsd":12.5,"resetMode":"unknown","durationUnreported":true,"observedAt":"` + at + `"}]}`
	for name, raw := range map[string]string{
		"last read succeeded": good,
		"last read failed":    `{"schemaVersion":1,"status":"error","observedAt":"` + at + `","good":` + good + `}`,
	} {
		t.Run(name, func(t *testing.T) {
			isolateHome(t)
			cache := t.TempDir()
			if err := os.MkdirAll(filepath.Dir(accountPath(cache)), 0700); err != nil {
				t.Fatal(err)
			}
			if err := writeAtomic(accountPath(cache), []byte(raw)); err != nil {
				t.Fatal(err)
			}
			windows := func() []Window {
				report, result := Report{}, []Window{}
				applyAccount(&report, cache, acctNow)
				for _, a := range report.Accounts {
					result = append(result, a.Windows...)
				}
				return result
			}
			if w := windows(); len(w) != 0 {
				t.Fatalf("amount of an unknown month shown: %+v", w)
			}
			bin, _ := fakeCodex(t, `{"rateLimits":{"individualLimit":{"used":3}}}`)
			if err := refreshCodexAccount(context.Background(), ProductionWatchPaths(cache), func(context.Context) string { return bin }, acctNow); err != nil {
				t.Fatal(err)
			}
			if w := windows(); len(w) != 1 || w[0].UsedCredits == nil || *w[0].UsedCredits != 3 || w[0].UsedUSD != nil {
				t.Fatalf("new reading not shown: %+v", w)
			}
		})
	}
}
