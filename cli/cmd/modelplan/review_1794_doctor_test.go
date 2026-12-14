// SPDX-License-Identifier: MIT
package main

import (
	"strings"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/quota"
)

// Invariant (macrev2-1794-3): the plain doctor row shows the same cause and retry duration as the
// JSON row for a reader waiting out a failure backoff.
func TestReview1794PlainDoctorShowsNextRetry(t *testing.T) {
	r := quota.ReaderDiagnostic{Provider: "zai", Detected: "yes", Consent: "granted", Admitted: "yes",
		State: "unavailable:reader_error:timeout", Cause: "timeout", NextRetry: "600s", Last: "60s", Beta: true}
	line := doctorReaderLine(r)
	if !strings.Contains(line, "state=unavailable:reader_error:timeout  cause=timeout  nextRetry=600s  windows=0") {
		t.Fatalf("plain doctor row omits the retry duration: %q", line)
	}
	r.NextRetry, r.Cause, r.State = "", "", "ok"
	if line := doctorReaderLine(r); strings.Contains(line, "nextRetry=") || strings.Contains(line, "cause=") {
		t.Fatalf("plain doctor row shows an empty retry: %q", line)
	}
}
