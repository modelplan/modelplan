// Package detect evaluates presence hints, never sign-in, credentials or quota.
package detect

import (
	"encoding/json"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

// These consumer DTOs follow FEEDFIX's D590 catalogue contract. Reader and seed
// ownership stays with FEEDFIX; no remote executable, predicate or code is accepted.
type Catalogue struct {
	SchemaVersion int     `json:"detectorSchemaVersion"`
	Revision      int     `json:"detectorRevision"`
	Detectors     []Entry `json:"detectors"`
}
type Entry struct {
	ProviderID  string `json:"providerId"`
	DisplayName string `json:"displayName"`
	ReaderID    string `json:"readerId"`
	Preferred   string `json:"preferred"`
	CodexBar    struct {
		Audited     bool   `json:"audited"`
		AccessClass string `json:"accessClass,omitempty"`
	} `json:"codexbar"`
	MinCLI          string            `json:"minCli"`
	Beta            bool              `json:"beta"`
	DetectionStatus string            `json:"detectionStatus"`
	Signals         []json.RawMessage `json:"signals"`
}

type Signal struct {
	Type  string `json:"type"`
	Value string `json:"value"`
	Name  string `json:"name"`
	Rule  string `json:"rule"`
}

var literal = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$`)
var id = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
var semver = regexp.MustCompile(`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$`)

// ParseData consumes only the catalogue fields of a verified client.data object.
// Missing fields mean the publication predates the catalogue. Unknown signals
// and derivation rules are inert, even when their future payload is unfamiliar.
func ParseData(data []byte) (*Catalogue, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	if fields["detectors"] == nil && fields["detectorSchemaVersion"] == nil && fields["detectorRevision"] == nil {
		return nil, nil
	}
	var selected = map[string]json.RawMessage{}
	for _, key := range []string{"detectors", "detectorSchemaVersion", "detectorRevision"} {
		selected[key] = fields[key]
	}
	b, err := json.Marshal(selected)
	if err != nil || len(b) > 256<<10 {
		return nil, errors.New("catalogue too large")
	}
	var c Catalogue
	if json.Unmarshal(b, &c) != nil || c.SchemaVersion != 1 || c.Revision < 1 || c.Revision > 9007199254740991 || c.Detectors == nil || len(c.Detectors) > 512 {
		return nil, errors.New("unsupported detector catalogue")
	}
	seen := map[string]bool{}
	for _, e := range c.Detectors {
		if !id.MatchString(e.ProviderID) || seen[e.ProviderID] || len(e.DisplayName) == 0 || len(e.DisplayName) > 96 || strings.ContainsAny(e.DisplayName, "\r\n\t\x1b") || !semver.MatchString(e.MinCLI) || len(e.Signals) > 16 {
			return nil, errors.New("invalid detector entry")
		}
		seen[e.ProviderID] = true
		parts := strings.Split(e.ReaderID, ":")
		if len(parts) != 2 || (parts[0] != "native" && parts[0] != "codexbar") || !id.MatchString(parts[1]) || (e.Preferred != "native" && e.Preferred != "codexbar" && e.Preferred != "off") {
			return nil, errors.New("invalid detector routing")
		}
		if e.DetectionStatus != "signals" && e.DetectionStatus != "no-safe-signal" {
			return nil, errors.New("invalid detection status")
		}
		if e.DetectionStatus == "signals" && len(e.Signals) == 0 {
			return nil, errors.New("missing detector signals")
		}
		for _, raw := range e.Signals {
			_, known, err := decodeSignal(raw)
			if known && err != nil {
				return nil, errors.New("invalid detector signal")
			}
		}
	}
	useOwnReaders(&c)
	return &c, nil
}

// useOwnReaders replaces a route for the removed CodexBar helper (#2539), which a publication may
// still carry: the tool's own reader where this client has one, and no reader otherwise. Choosing a
// route grants nothing; the reader asks for consent as any other.
func useOwnReaders(c *Catalogue) {
	own := map[string]bool{}
	for _, e := range Fallback().Detectors {
		own[e.ProviderID] = true
	}
	for i, e := range c.Detectors {
		switch {
		case e.Preferred == "off":
		case own[e.ProviderID] && (e.Preferred == "codexbar" || strings.HasPrefix(e.ReaderID, "codexbar:")):
			c.Detectors[i].Preferred, c.Detectors[i].ReaderID = "native", "native:"+e.ProviderID
		case e.Preferred == "codexbar":
			c.Detectors[i].Preferred = "off"
		}
	}
}

func decodeSignal(raw json.RawMessage) (Signal, bool, error) {
	var tag struct {
		Type string          `json:"type"`
		Rule json.RawMessage `json:"rule"`
	}
	if json.Unmarshal(raw, &tag) != nil {
		return Signal{}, false, nil
	}
	if tag.Type != "path" && tag.Type != "command" && tag.Type != "env" && tag.Type != "bundleId" && tag.Type != "keychainItem" {
		return Signal{}, false, nil
	}
	if tag.Type == "keychainItem" && tag.Rule != nil && string(tag.Rule) != `"claude-config-dir"` {
		return Signal{}, false, nil
	}
	var s Signal
	if err := json.Unmarshal(raw, &s); err != nil {
		return s, true, err
	}
	valid := false
	switch s.Type {
	case "path":
		valid = safeRelative(s.Value)
	case "command":
		valid = literal.MatchString(s.Name) && !strings.Contains(s.Name, "..")
	case "env":
		valid = s.Name == "DEEPSEEK_API_KEY" // compiled allowlist: presence of a key variable, never its value
	case "bundleId":
		valid = literal.MatchString(s.Value) && strings.Contains(s.Value, ".")
	case "keychainItem":
		valid = (s.Name != "" && len(s.Name) <= 96 && !strings.ContainsAny(s.Name, "\r\n\t\x00\x1b") && s.Rule == "") || (s.Name == "" && s.Rule == "claude-config-dir")
	}
	if !valid {
		return s, true, errors.New("unsafe signal")
	}
	return s, true, nil
}

// Compatible compares release components; prereleases of the minimum release
// do not satisfy it. Build metadata does not change compatibility.
func Compatible(current, minimum string) bool {
	current = strings.TrimPrefix(current, "v")
	if !semver.MatchString(current) || !semver.MatchString(minimum) {
		return false
	}
	a, b := strings.Split(strings.Split(current, "+")[0], "-"), strings.Split(strings.Split(minimum, "+")[0], "-")
	av, bv := strings.Split(a[0], "."), strings.Split(b[0], ".")
	for i := 0; i < 3; i++ {
		x, xe := strconv.ParseUint(av[i], 10, 64)
		y, ye := strconv.ParseUint(bv[i], 10, 64)
		if xe != nil || ye != nil {
			return false
		}
		if x != y {
			return x > y
		}
	}
	if len(a) > 1 {
		return len(b) > 1 && strings.Join(a[1:], "-") == strings.Join(b[1:], "-")
	}
	return true
}

// Fallback is a small bootstrap catalogue based on the clients' existing local
// tool signals. FEEDFIX owns the complete attributed catalogue port. No helper
// route is audited by this seed, and nothing is enabled by detection.
func Fallback() *Catalogue {
	c := &Catalogue{SchemaVersion: 1, Revision: 1, Detectors: []Entry{}}
	cmd := func(name string) Signal { return Signal{Type: "command", Name: name} }
	path := func(value string) Signal { return Signal{Type: "path", Value: value} }
	// Each signal names something only that tool creates (G3-104/G3-105 review, owner 2026-11-13;
	// table in handoffs/shared/research/tool-detection.md). A folder another tool also creates is
	// never a signal on its own.
	for _, tool := range []struct {
		id, name string
		signals  []Signal
	}{
		{"claude", "Claude Code", []Signal{cmd("claude"), path(".claude")}},
		{"codex", "Codex", []Signal{cmd("codex"), path(".codex")}},
		// ZCode ships as Desktop and as the zcode-app-cli package; a host may install the
		// latter as `zcode-cli` with its own data under ~/.local/share/zcode-community (G3-21).
		{"zai", "ZCode / GLM", []Signal{cmd("zcode"), path(".zcode"), cmd("zcode-cli"), path(".local/share/zcode-community"),
			path(".local/share/zcode-cli"), path("Library/Application Support/ZCode")}},
		{"cursor", "Cursor", []Signal{cmd("cursor"), path(".cursor")}},
		{"copilot", "GitHub Copilot", []Signal{cmd("copilot"), path(".copilot")}},
		// G3-104: Google Antigravity also creates ~/.gemini (antigravity/, GEMINI.md), so the
		// Gemini CLI signals are its command, its sign-in file and its chat history directory.
		{"gemini", "Gemini CLI", []Signal{cmd("gemini"), path(".gemini/oauth_creds.json"), path(".gemini/tmp")}},
		{"kimi", "Kimi Code", []Signal{cmd("kimi"), path(".kimi-code")}},
		{"qwen", "Qwen Code", []Signal{cmd("qwen"), path(".qwen")}},
		// G3-105: these find the OpenCode app, which says nothing about an OpenCode Go
		// subscription; Settings labels the row "OpenCode installed" and says when no key is set.
		{"opencodego", "OpenCode", []Signal{cmd("opencode"), path(".config/opencode")}},
		// The Kiro reader asks the Kiro CLI; the Kiro IDE alone also creates ~/.kiro but cannot be read.
		{"kiro", "Kiro", []Signal{cmd("kiro-cli")}},
		// D543: DeepSeek is API only; the signal is the key variable's presence, never its value.
		{"deepseek", "DeepSeek API", []Signal{{Type: "env", Name: "DEEPSEEK_API_KEY"}}},
		{"amp", "Amp", []Signal{cmd("amp"), path(".local/share/amp")}},
		{"droid", "Droid", []Signal{cmd("droid"), path(".factory")}},
		{"grok", "Grok Build", []Signal{cmd("grok"), path(".grok")}},
		// Antigravity keeps its data in ~/.gemini/antigravity and installs an `antigravity` launcher.
		{"antigravity", "Antigravity", []Signal{cmd("antigravity"), path(".gemini/antigravity")}},
	} {
		e := Entry{ProviderID: tool.id, DisplayName: tool.name, ReaderID: "native:" + tool.id, Preferred: "native", MinCLI: "0.0.0", Beta: true, DetectionStatus: "signals"}
		for _, s := range tool.signals {
			b, _ := json.Marshal(s)
			e.Signals = append(e.Signals, b)
		}
		c.Detectors = append(c.Detectors, e)
	}
	return c
}
