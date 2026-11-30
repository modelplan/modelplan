// SPDX-License-Identifier: MIT
package main

import (
	"fmt"
	"io"
	"regexp"
	"sort"
	"time"

	"github.com/modelplan/modelplan/cli/internal/modelid"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// unlistedModel is one raw model id a local reader recorded that the verified publication does not list
// (b8-owner-14). The cockpit shows it as "未收录"; this list is what the catalog needs to add an alias or a model.
type unlistedModel struct {
	Source string `json:"source"`
	Raw    string `json:"raw"`
	Seen   string `json:"seen"` // session (local history) or reported (the tool's own model list)
}

// A raw id is printed only when it reads as a model id: no spaces beyond a picker label, no key-like words.
var (
	printableModelID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@()\[\] -]{0,127}$`)
	keyLikeModelID   = regexp.MustCompile(`(?i)(^|[-_./])(sk|key|token|secret|pk)([-_./]|$)`)
)

func unlistedModels(index *modelid.Index, ledger speed.PerfLedger, accounts []quota.Account) []unlistedModel {
	seen := map[unlistedModel]bool{}
	var out []unlistedModel
	add := func(source, raw, kind string) {
		if raw == "" || raw == "unknown" || !printableModelID.MatchString(raw) || keyLikeModelID.MatchString(raw) {
			return
		}
		if _, ok := index.Resolve(source, raw); ok {
			return
		}
		u := unlistedModel{Source: source, Raw: raw, Seen: kind}
		if !seen[u] && len(out) < 256 {
			seen[u] = true
			out = append(out, u)
		}
	}
	for _, s := range ledger.Sessions {
		for _, day := range s.Days {
			add(s.Source, day.Model, "session")
		}
	}
	for _, a := range accounts {
		for _, raw := range a.ReportedModels {
			add(a.Source, raw, "reported")
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Source != out[j].Source {
			return out[i].Source < out[j].Source
		}
		return out[i].Raw < out[j].Raw
	})
	return out
}

// doctorModels prints the unlisted model ids from the local cache only (no reader runs, no network).
func doctorModels(stdout, stderr io.Writer, c common) int {
	st, err := store.Locate()
	if err != nil {
		fmt.Fprintln(stderr, "doctor models: cache_unavailable")
		return exitErr
	}
	d, state, err := publication.LoadShared(st)
	if err != nil || d == nil {
		fmt.Fprintln(stderr, "doctor models: publication_unavailable; run modelplan sync")
		return exitErr
	}
	ledger, _ := speed.LoadPerf(st.Dir)
	rows := unlistedModels(modelid.New(d.Models), ledger, quota.ReadPermitted(quotaPaths(st), time.Now().UTC()).Accounts)
	message := "Model ids the catalog does not list yet. Paste this output back to the coordinator; it contains no personal data."
	if c.lang == "zh" {
		message += "\n目录尚未收录的模型 ID。请将完整输出粘贴给协调者；其中不含个人数据。"
	}
	if c.json {
		return printJSON(stdout, struct {
			Publication string          `json:"publication"`
			Unlisted    []unlistedModel `json:"unlisted"`
			Message     string          `json:"message"`
		}{state.PublicationID, append([]unlistedModel{}, rows...), message})
	}
	// The catalog revision the ids were resolved against, so a report says which publication lacked them.
	fmt.Fprintf(stdout, "publication  %s\n", state.PublicationID)
	for _, r := range rows {
		fmt.Fprintf(stdout, "%s  %s  (%s)\n", r.Source, r.Raw, r.Seen)
	}
	if len(rows) == 0 {
		fmt.Fprintln(stdout, "every recorded model id is listed")
	}
	fmt.Fprintln(stdout, message)
	return 0
}
