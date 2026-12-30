// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/providerdesc"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

// #4290: no sign-in repairs a key. Every provider that is read with a key gets a rejection from its own server and the
// answer goes through the reader into the rows. The row says that the key was rejected and to check it, with the region
// where the provider has one, and no line of it asks for a sign-in.
func Test4290RejectedKeyNeverAsksForASignIn(t *testing.T) {
	type answer struct {
		status int
		body   string
	}
	unauthorized := answer{http.StatusUnauthorized, ""}
	cases := []struct {
		provider, env, region string
		hosts                 []string
		answer                answer
		saved                 bool // the key was pasted in Settings, not set in the environment
		text, step            rows.Text
	}{
		{provider: "minimax", env: "MINIMAX_CODING_API_KEY", hosts: []string{"api.minimax.io"}, answer: unauthorized,
			text: rows.Text{EN: "Key rejected", ZH: "密钥被拒绝"},
			step: rows.Text{EN: "Check the MiniMax API key and region", ZH: "请检查 MiniMax 的 API 密钥和区域"}},
		// The vendor's own code for a rejected key, in a reply with HTTP 200.
		{provider: "minimax", env: "MINIMAX_CODING_API_KEY", region: "china", hosts: []string{"api.minimaxi.com"},
			answer: answer{http.StatusOK, `{"base_resp":{"status_code":1004}}`},
			text:   rows.Text{EN: "Key rejected", ZH: "密钥被拒绝"},
			step:   rows.Text{EN: "Check the MiniMax API key and region", ZH: "请检查 MiniMax 的 API 密钥和区域"}},
		{provider: "kimi", env: "KIMI_CODE_API_KEY", region: "china", hosts: []string{"api.kimi.com"}, answer: unauthorized,
			text: rows.Text{EN: "Key rejected", ZH: "密钥被拒绝"},
			step: rows.Text{EN: "Check the Kimi Code API key and region", ZH: "请检查 Kimi Code 的 API 密钥和区域"}},
		{provider: "zai", env: "Z_AI_API_KEY", hosts: []string{"api.z.ai"}, answer: unauthorized,
			text: rows.Text{EN: "GLM key rejected", ZH: "GLM 密钥被拒绝"},
			step: rows.Text{EN: "Check the GLM API key and region in Settings", ZH: "请在设置中检查 GLM API 密钥和区域"}},
		{provider: "zai", region: "china", hosts: []string{"open.bigmodel.cn"}, answer: unauthorized, saved: true,
			text: rows.Text{EN: "Key no longer works", ZH: "密钥已失效"},
			step: rows.Text{EN: "Replace or remove the key in Settings, and check the region", ZH: "在设置中更换或移除密钥，并确认区域"}},
		{provider: "opencodego", env: "OPENCODE_API_KEY", hosts: []string{"opencode.ai"}, answer: unauthorized,
			text: rows.Text{EN: "Key rejected", ZH: "密钥被拒绝"},
			step: rows.Text{EN: "Check the OpenCode Go API key", ZH: "请检查 OpenCode Go 的 API 密钥"}},
		{provider: "opencodego", hosts: []string{"opencode.ai"}, answer: unauthorized, saved: true,
			text: rows.Text{EN: "Key rejected", ZH: "密钥被拒绝"},
			step: rows.Text{EN: "Check the OpenCode Go API key", ZH: "请检查 OpenCode Go 的 API 密钥"}},
		{provider: "deepseek", env: "DEEPSEEK_API_KEY", hosts: []string{"api.deepseek.com"}, answer: unauthorized,
			text: rows.Text{EN: "Key rejected", ZH: "密钥被拒绝"},
			step: rows.Text{EN: "Check the DeepSeek API key", ZH: "请检查 DeepSeek 的 API 密钥"}},
		{provider: "deepseek", hosts: []string{"api.deepseek.com"}, answer: unauthorized, saved: true,
			text: rows.Text{EN: "Key no longer works", ZH: "密钥已失效"},
			step: rows.Text{EN: "Replace or remove the key in Settings", ZH: "在设置中更换或移除密钥"}},
	}
	// A provider with a key scope and no case here fails.
	for _, d := range providerdesc.All().Providers {
		keyed := slices.ContainsFunc(d.ConsentScopes, func(s string) bool { return strings.HasSuffix(s, ".account_usage.api_key") })
		covered := false
		for _, tc := range cases {
			covered = covered || tc.provider == d.ID
		}
		if keyed != covered {
			t.Errorf("%s: read with a key=%t, has a rejected-key case=%t", d.ID, keyed, covered)
		}
	}
	signIn := []string{"sign in", "sign-in", "signed", "log in", "login", "登录"}
	for _, tc := range cases {
		name := tc.provider
		if tc.saved {
			name += " saved key"
		}
		t.Run(name+" "+tc.region, func(t *testing.T) {
			isolateHome(t)
			asked := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				asked++
				w.WriteHeader(tc.answer.status)
				_, _ = w.Write([]byte(tc.answer.body))
			}))
			t.Cleanup(srv.Close)
			useClient(t, srv, tc.hosts...)
			p := nativePaths(t)
			if tc.saved {
				if err := SetManualKey(p.Cache, tc.provider, "synthetic-rejected-key", tc.region); err != nil {
					t.Fatal(err)
				}
			} else {
				t.Setenv(tc.env, "synthetic-rejected-key")
			}
			if err := SetConnection(p.ConnectionsFile, QuotaSource{Provider: tc.provider, Backend: BackendNative, Enabled: true, Region: connectionRegion(tc.provider, tc.region)}); err != nil {
				t.Fatal(err)
			}
			now := time.Now()
			_ = RefreshNative(context.Background(), p, now) // the refusal is the answer under test
			if asked == 0 {
				t.Fatal("the key was never sent")
			}
			report := Read(p, now)
			// The first read; a subscription read before, which keeps its place with the failure on its account; and a
			// reading that was paused, which names how the last try ended.
			for _, state := range []string{"first read", "read before", "paused"} {
				in := rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: tc.provider, Detected: true, ReaderExists: true, NeverRead: state == "paused"}},
					Consents: []rows.ConsentRecord{{ToolID: tc.provider, State: rows.ConsentAllowed}}}
				if state == "read before" {
					in.Established = map[string]rows.Established{tc.provider: {}}
				}
				AppendReportRows(&in, report, false)
				out := rows.Build(in)
				if err := rows.Validate(in, out); err != nil {
					t.Fatal(state, err)
				}
				i := slices.IndexFunc(out.Rows, func(r rows.Row) bool { return r.ID == tc.provider })
				if i < 0 {
					t.Fatal(state, "no row")
				}
				row := out.Rows[i]
				if row.NextStep == nil || row.NextStep.Hint != nil {
					t.Fatalf("%s: next step %+v", state, row.NextStep)
				}
				// A refused saved key keeps its own reason while paused; any other rejection is named as the last try.
				if row.Reason.Code == rows.CodeNeverRead {
					if state != "paused" || !strings.Contains(row.Reason.Text.ZH, tc.text.ZH) {
						t.Fatalf("%s: row says %+v", state, row.Reason)
					}
				} else if row.Reason.Text != tc.text || row.NextStep.Text != tc.step {
					t.Fatalf("%s: row says %+v, next step %+v", state, row.Reason, row.NextStep)
				}
				said := []rows.Text{row.Reason.Text, row.NextStep.Text}
				failures := 0
				for _, a := range row.Accounts {
					if f := a.LastFailure; f != nil {
						failures++
						if *f.Text != tc.text || *f.NextStep != tc.step {
							t.Fatalf("%s: the account says %+v, next step %+v", state, *f.Text, *f.NextStep)
						}
						said = append(said, *f.Text, *f.NextStep)
					}
				}
				if state == "read before" && failures == 0 {
					t.Fatal("no kept place")
				}
				for _, text := range said {
					for _, word := range signIn {
						if strings.Contains(strings.ToLower(text.EN+" "+text.ZH), word) {
							t.Fatalf("%s: a rejected key asks for a sign-in: %+v", state, text)
						}
					}
				}
			}
		})
	}
}

// Kimi Code is also read with a sign-in: that one still ends as a sign-in.
func Test4290KimiSignInStaysASignIn(t *testing.T) {
	now := time.Now()
	in := rows.Input{Now: now, Catalogue: []rows.CatalogueEntry{{ToolID: "kimi", Detected: true, ReaderExists: true}},
		Consents: []rows.ConsentRecord{{ToolID: "kimi", State: rows.ConsentAllowed}}}
	AppendReportRows(&in, Report{Sources: []SourceStatus{{Source: "native:kimi", Status: "unavailable", ErrorCode: "http_401"}}}, false)
	i := slices.IndexFunc(rows.Build(in).Rows, func(r rows.Row) bool { return r.ID == "kimi" })
	row := rows.Build(in).Rows[i]
	if row.Reason.Text != (rows.Text{EN: "Sign-in expired", ZH: "登录过期"}) || row.NextStep.Text.EN != "Sign in to Kimi Code again" {
		t.Fatalf("row says %+v, next step %+v", row.Reason, row.NextStep)
	}
}

// connectionRegion is the connection's spelling of the region a pasted key stores as "china".
func connectionRegion(provider, region string) string {
	if provider == zaiVendor && region == "china" {
		return "bigmodel-cn"
	}
	return region
}
