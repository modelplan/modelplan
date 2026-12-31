// SPDX-License-Identifier: MIT
package quota

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #2539 (CR-4401a): the profile an older version left, with the helper chosen for GLM and Cursor and
// refused for Copilot. The selection is dropped as it is read: the tool asks for consent for its own
// reader, nothing is granted by itself, and the helper's last reading is not shown.
func TestSavedHelperSelectionIsNotConnected(t *testing.T) {
	isolateHome(t)
	home, _ := os.UserHomeDir()
	writeZCodeProviders(t, home, zcodeTemplateProvider)
	// The publication that version read: it routes both tools through the audited helper.
	route := func(id string) string {
		return `{"providerId":"` + id + `","displayName":"` + id + `","readerId":"codexbar:` + id + `","preferred":"codexbar","codexbar":{"audited":true,"accessClass":"standard"},"minCli":"0.1.0","beta":true,"detectionStatus":"signals","signals":[{"type":"path","value":".zcode"}]}`
	}
	catalogue, err := detect.ParseData([]byte(`{"detectorSchemaVersion":1,"detectorRevision":3,"detectors":[` + route("cursor") + `,` + route("zai") + `]}`))
	if err != nil {
		t.Fatal(err)
	}
	published := loadReaderCatalogue
	loadReaderCatalogue = func(string) *detect.Catalogue { return catalogue }
	t.Cleanup(func() { loadReaderCatalogue = published })
	at := time.Now().UTC().Truncate(time.Second).Add(-time.Minute)
	stamp := at.Format(time.RFC3339)
	cache := t.TempDir()
	write := func(path, body string) {
		t.Helper()
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	helper := func(tool string, allowed string) string {
		return `"` + tool + `":{"allowed":` + allowed + `,` + legacyAt + `,"readerId":"codexbar:` + tool + `","backend":"codexbar"}`
	}
	write(consent.Path(), `{"schemaVersion":2,"storeEpoch":"000102030405060708090a0b0c0d0e0f","generation":4,"privacy":"automatic",`+
		`"tools":{`+helper("zai", "true")+`,`+helper("cursor", "true")+`,`+helper("copilot", "false")+`},`+
		`"scopes":{"zai.account_usage.codexbar":{"allowed":true,`+legacyAt+`},"cursor.account_usage.codexbar":{"allowed":true,`+legacyAt+`}}}`)
	profile := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	write(profile.ConnectionsFile, `{"schemaVersion":1,"quotaSources":[{"provider":"cursor","backend":"codexbar-compat","enabled":true}]}`)
	write(filepath.Join(filepath.Dir(profile.ConnectionsFile), "codexbar.json"), `{"schemaVersion":1,"providers":["kiro","zai"]}`)
	write(filepath.Join(cache, "observed", "codexbar.json"), `{"schemaVersion":1,"observedAt":"`+stamp+`","status":"ok","providers":[`+
		`{"provider":"cursor","status":"ok","observedAt":"`+stamp+`","admission":{"storeEpoch":"000102030405060708090a0b0c0d0e0f","generation":4,"scope":"cursor.account_usage.codexbar"},"windows":[{"kind":"weekly","windowMinutes":10080,"usedPercent":25,"observedAt":"`+stamp+`"}]}]}`)

	state := consent.Capture().State()
	for _, tool := range []string{"zai", "cursor", "copilot"} {
		if r := state.Tools[tool]; r.Allowed || r.ReaderID != "" || strings.HasPrefix(r.Backend, "codexbar") {
			t.Errorf("%s: the helper selection is still saved: %+v", tool, r)
		}
	}
	for id := range state.Scopes {
		if strings.HasSuffix(id, ".account_usage.codexbar") {
			t.Errorf("helper scope %s is still saved", id)
		}
	}
	p := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture())
	for _, tool := range []string{"zai", "cursor", "copilot"} {
		if g, ok := p.ReaderAccessGrant(tool); ok {
			t.Errorf("%s: a reader was granted without a new decision: %+v", tool, g)
		}
	}
	selections, err := Selections(p)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range selections {
		if (s.Provider == "zai" || s.Provider == "cursor" || s.Provider == "copilot" || s.Provider == "kiro") && s.Backend != BackendOff && s.Blocked == "" {
			t.Errorf("%s still reads: %+v", s.Provider, s)
		}
	}
	report := ReadPermitted(p, time.Now())
	for _, s := range report.Sources {
		if strings.HasPrefix(s.Source, "codexbar:") {
			t.Errorf("the helper is still a source: %+v", s)
		}
	}
	for _, a := range report.Accounts {
		if strings.HasPrefix(a.Source, "codexbar:") {
			t.Errorf("a reading nobody refreshes is shown: %+v", a)
		}
	}
	in := consent.Capture().RowsInput(time.Now())
	for _, tool := range []string{"zai", "cursor", "copilot"} {
		in.Catalogue = append(in.Catalogue, rows.CatalogueEntry{ToolID: tool, Detected: true, ReaderExists: true, ReaderID: "native:" + tool, Backend: BackendNative})
	}
	AppendReportRows(&in, report, false)
	found := map[string]rows.Row{}
	for _, row := range rows.Build(in).Rows {
		found[row.ID] = row
	}
	for _, tool := range []string{"zai", "cursor"} {
		if row := found[tool]; row.Consent != rows.ConsentUnset || row.Reason.Code != rows.CodeConsentRequired {
			t.Errorf("%s does not ask for consent: consent %q, reason %q", tool, row.Consent, row.Reason.Code)
		}
	}
	if row := found["copilot"]; row.Consent != rows.ConsentDenied {
		t.Errorf("the refusal did not stay a refusal: %q", row.Consent)
	}
	// Allowing the tool's own reader is the only thing that connects it.
	productionConsent(t, "zai", true)
	if _, ok := ProductionPathsWithAdmission(cache, "1.0.0", consent.Capture()).ReaderAccessGrant("zai"); !ok {
		t.Error("allowing GLM's own reader did not connect it")
	}
}
