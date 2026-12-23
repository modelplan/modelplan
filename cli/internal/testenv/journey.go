// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package testenv

import (
	"os"
	"path/filepath"
	"strings"
	"time"
)

func JourneyHome() string {
	home, err := os.UserHomeDir()
	if err != nil {
		panic("journey fixture has no isolated home")
	}
	return home
}

func WriteJourneyScript(name, script string) {
	reset := time.Now().UTC().Add(6 * time.Hour).Format(time.RFC3339)
	data := "#!/bin/sh\n" + strings.ReplaceAll(script, "FIXTURE_RESET", reset) + "\n"
	if err := os.WriteFile(filepath.Join(JourneyHome(), name), []byte(data), 0700); err != nil {
		panic("write journey fixture program")
	}
}

// RecordJourneyRequest records each synthetic vendor request, including failed
// requests, before the fixture responds. Only the tagged journey binary uses it.
func RecordJourneyRequest() {
	file, err := os.OpenFile(filepath.Join(JourneyHome(), "journey-requests.log"), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
	if err != nil {
		panic("open journey request log")
	}
	_, writeErr := file.WriteString("request\n")
	closeErr := file.Close()
	if writeErr != nil || closeErr != nil {
		panic("write journey request log")
	}
}
