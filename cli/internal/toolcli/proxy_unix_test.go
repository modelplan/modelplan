// SPDX-License-Identifier: MIT
//go:build unix

package toolcli

import (
	"bytes"
	"context"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/netproxy"
)

// A spawned tool probe gets the macOS system proxy when the environment sets none.
func TestStartGivesTheChildTheSystemProxy(t *testing.T) {
	getenv, readSystem, now := netproxy.Default.Getenv, netproxy.Default.ReadSystem, netproxy.Default.Now
	t.Cleanup(func() {
		netproxy.Default.Getenv, netproxy.Default.ReadSystem, netproxy.Default.Now = getenv, readSystem, now
	})
	// An earlier test may have filled the 30 s cache; read as if it expired.
	netproxy.Default.Now = func() time.Time { return now().Add(time.Hour) }
	netproxy.Default.Getenv = func(string) string { return "" }
	netproxy.Default.ReadSystem = func() string {
		return "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n  HTTPSEnable : 1\n  HTTPSPort : 7891\n  HTTPSProxy : 127.0.0.1\n}\n"
	}
	cmd, err := Command(context.Background(), "sh", "-c", "echo $HTTPS_PROXY")
	if err != nil {
		t.Fatal(err)
	}
	cmd.Env = []string{"PATH=/usr/bin:/bin"}
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := Run(cmd); err != nil {
		t.Fatal(err)
	}
	if got := strings.TrimSpace(out.String()); got != "http://127.0.0.1:7891" {
		t.Fatalf("HTTPS_PROXY in the child: %q", got)
	}
}

func TestToolEnvironmentExcludesAmbientSecrets(t *testing.T) {
	keys := []string{"DEEPSEEK_API_KEY", "KIMI_CODE_API_KEY", "MINIMAX_CODING_API_KEY", "OPENCODE_API_KEY", "Z_AI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "UNRELATED_SECRET", "MODELPLAN_HISTORY", "MODELPLAN_READERS", "MODELPLAN_VERIFY_READERS", "MODELPLAN_NATIVE", "MODELPLAN_CODEX_ACCOUNT", "MODELPLAN_GEMINI", "MODELPLAN_QWEN", "MODELPLAN_IDENTITY", "MODELPLAN_CODEXBAR", "MODELPLAN_EFFORT_SUGGESTION", "MODELPLAN_TASK_BRIEF"}
	for _, key := range keys {
		t.Setenv(key, "synthetic-"+key)
	}
	t.Setenv("HOME", t.TempDir())
	for _, explicit := range []bool{false, true} {
		cmd, err := Command(context.Background(), "sh", "-c", `for name in "$@"; do if printenv "$name" >/dev/null; then exit 42; fi; done; test -n "$HOME" && test -n "$MODELPLAN_TOOL_RUN"`, "probe")
		if err != nil {
			t.Fatal(err)
		}
		cmd.Args = append(cmd.Args, keys...)
		if explicit {
			cmd.Env = []string{"HOME=" + t.TempDir(), "PATH=/usr/bin:/bin"}
			for _, key := range keys {
				cmd.Env = append(cmd.Env, key+"=synthetic-"+key)
			}
		}
		if err := Run(cmd); err != nil {
			t.Fatalf("tool inherited a restricted variable or lost required environment: %v", err)
		}
	}
}
