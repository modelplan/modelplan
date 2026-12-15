// SPDX-License-Identifier: MIT
package main

import (
	"reflect"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/modelid"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// b8-owner-14: an id no published model claims is listed for the catalog, once per source; a resolved id, an
// unreadable string or a key-like one is not.
func TestB8DoctorListsUnlistedModelIDs(t *testing.T) {
	index := modelid.New(b8Catalog(t))
	ledger := speed.PerfLedger{Sessions: []speed.PerfSession{
		{Source: "zcode", Days: []speed.SessionDay{{Model: "GLM-5.3-Flash"}, {Model: "glm-5.4"}, {Model: "glm-5.4"}}},
		{Source: "codex", Days: []speed.SessionDay{{Model: "gpt-6.2-sol"}, {Model: "unknown"}, {Model: "sk-abc-key"}, {Model: "two words!"}}},
	}}
	accounts := []quota.Account{{Source: "native:antigravity", ReportedModels: []string{"MODEL_PLACEHOLDER_M999", "gemini-4-hydrogen"}}}
	got := unlistedModels(index, ledger, accounts)
	want := []unlistedModel{{Source: "native:antigravity", Raw: "MODEL_PLACEHOLDER_M999", Seen: "reported"}, {Source: "zcode", Raw: "glm-5.4", Seen: "session"}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v", got)
	}
}
