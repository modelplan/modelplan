// SPDX-License-Identifier: MIT

// Command walkthrough writes a used profile for the hosted walkthrough.
package main

import (
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/usedprofile"
)

func main() {
	if len(os.Args) != 4 {
		log.Fatal("usage: walkthrough PROFILE.json HOME RFC3339")
	}
	path := os.Args[1]
	profile, err := usedprofile.Load(filepath.Dir(path), strings.TrimSuffix(filepath.Base(path), ".json"))
	if err != nil {
		log.Fatal(err)
	}
	now, err := time.Parse(time.RFC3339, os.Args[3])
	if err != nil {
		log.Fatal(err)
	}
	if err := profile.WriteHome(os.Args[2], now); err != nil {
		log.Fatal(err)
	}
}
