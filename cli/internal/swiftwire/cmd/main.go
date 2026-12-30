// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/swiftwire"
	"os"
	"path/filepath"
)

func main() {
	write := flag.Bool("write", false, "write generated Swift and captures")
	check := flag.Bool("check", false, "reject generated drift")
	root := flag.String("root", "..", "repository root")
	flag.Parse()
	if *write == *check {
		fmt.Fprintln(os.Stderr, "choose --write or --check")
		os.Exit(2)
	}
	generated, err := swiftwire.Generate(*root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	environment, err := swiftwire.ChildEnvironmentContract()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	offline, err := swiftwire.OfflineSurfaces()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	messages, err := json.MarshalIndent(rows.SummaryCatalog(), "", "  ")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	outputs := map[string][]byte{
		filepath.Join(*root, "schema/app-cli/display-messages.json"):                                    append(messages, '\n'),
		filepath.Join(*root, "clients/swift/ModelPlanWire/Sources/ModelPlanWire/OfflineSurfaces.swift"): offline,
		filepath.Join(*root, "clients/swift/ModelPlanWire/Sources/ModelPlanWire/Generated.swift"):       generated,
		filepath.Join(*root, "schema/app-cli/child-environment.json"):                                   environment,
	}
	providerFiles, err := swiftwire.ProviderOutputs(*root)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for path, data := range providerFiles {
		outputs[filepath.Join(*root, path)] = data
	}
	if _, err := swiftwire.SyncCaptures(*root, *write); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	for path, generated := range outputs {
		if *write {
			err = os.WriteFile(path, generated, 0644)
		} else {
			var stored []byte
			stored, err = os.ReadFile(path)
			if err == nil && !bytes.Equal(stored, generated) {
				err = fmt.Errorf("captures stale: %s differs from the real Go producer output; run: cd cli && go run ./internal/swiftwire/cmd --write", path)
			}
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
	}
}
