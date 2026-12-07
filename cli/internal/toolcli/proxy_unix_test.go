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
