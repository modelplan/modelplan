// SPDX-License-Identifier: MIT

// Command cockpit loads one used profile for the WebKit test. Only the display
// reply crosses into the browser. The app server gets an isolated, offline home.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/usedprofile"
)

func main() {
	if len(os.Args) != 3 {
		log.Fatal("usage: cockpit <modelplan binary> <profile name>")
	}
	if err := load(os.Args[1], os.Args[2]); err != nil {
		log.Fatal(err)
	}
}

func load(binary, name string) error {
	profile, err := usedprofile.Load(filepath.Join("..", usedprofile.Dir), name)
	if err != nil {
		return err
	}
	root, err := os.MkdirTemp("", "cockpit-profile-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(root)
	now := time.Now().UTC().Truncate(time.Second)
	env, err := profile.Write(root, now)
	if err != nil {
		return err
	}
	os.Clearenv()
	for key, value := range env {
		if err := os.Setenv(key, value); err != nil {
			return err
		}
	}
	// As in the CLI profile test, count the records once to populate the
	// earlier session's cache before asking what the cockpit can display.
	for _, e := range profile.Expect {
		if e.Surface != "usage" {
			continue
		}
		cache := filepath.Join(env["MODELPLAN_PROFILE_ROOT"], "engine", "cache")
		read := localusage.ProductionHistory(env["HOME"], cache, e.Row, false, now)
		if read.Availability != "ok" || len(read.Rows) == 0 {
			return fmt.Errorf("%s: no records counted for %s", name, e.Row)
		}
	}
	data, err := query(binary, root)
	if err != nil {
		return fmt.Errorf("%s: %w", name, err)
	}
	return json.NewEncoder(os.Stdout).Encode(map[string]any{"now": now, "data": data})
}

func query(binary, root string) (json.RawMessage, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binary, "app-server", "--offline")
	cmd.Dir = root
	cmd.Stderr = os.Stderr
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	defer func() {
		cancel()
		cmd.Wait()
	}()
	enc, dec := json.NewEncoder(in), json.NewDecoder(out)
	call := func(id, method string, params any) (json.RawMessage, error) {
		raw, err := json.Marshal(params)
		if err != nil {
			return nil, err
		}
		request := wire.Request{JSONRPC: "2.0", ID: json.RawMessage(id), Method: method, Params: raw}
		if err := enc.Encode(request); err != nil {
			return nil, err
		}
		for {
			var reply struct {
				wire.Success[json.RawMessage]
				Error *wire.RPCError `json:"error"`
			}
			if err := dec.Decode(&reply); err != nil {
				return nil, err
			}
			if string(reply.ID) != id {
				continue
			}
			if reply.Error != nil {
				if method == "cockpit/query" && reply.Error.Code == wire.CodeConsentRejected {
					return nil, nil
				}
				return nil, fmt.Errorf("%s: %s", method, reply.Error.Message)
			}
			return reply.Result.Data, nil
		}
	}
	_, err = call("1", "initialize", wire.InitializeParams{
		SessionID: "cockpit-test", ProtocolVersion: wire.ProtocolVersion, AppVersion: "test",
		Capabilities: []string{"rows", "consent", "cockpit", appserver.CapabilityQuotaDisplayV1,
			appserver.CapabilityCockpitHistoryV1, appserver.CapabilityCockpitDetailsV1},
	})
	if err != nil {
		return nil, err
	}
	data, err := call("2", "cockpit/query", struct{}{})
	if err != nil {
		return nil, err
	}
	// A profile of manually declared subscriptions can have no allowed
	// reader. Exercise the standalone Deck with its rows, without granting
	// consent or manufacturing a private query response.
	if data == nil {
		rows, err := call("3", "rows/subscribe", struct{}{})
		if err != nil {
			return nil, err
		}
		var result struct {
			Projection wire.RowsProjection `json:"projection"`
		}
		if err := json.Unmarshal(rows, &result); err != nil {
			return nil, err
		}
		data, err = json.Marshal(wire.CockpitData{Projection: result.Projection, Subscriptions: []wire.CockpitSubscription{}})
		if err != nil {
			return nil, err
		}
	}
	return data, nil
}
