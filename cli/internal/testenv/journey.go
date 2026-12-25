// SPDX-License-Identifier: MIT
//go:build modelplan_reader_journey

package testenv

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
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

// JourneyAnswer names the vendor answer of the current journey step; "" is the first reading. A test
// writes `journey-next` while the app server is closed. The next app server takes it once and lets
// JourneyPause pass for the stored readings, so that the reader's own waiting times are kept, not
// switched off: the attempt before it is then as old as it would be after a real wait.
func JourneyAnswer() string {
	current, next := filepath.Join(JourneyHome(), "journey-current"), filepath.Join(JourneyHome(), "journey-next")
	if len(os.Args) > 1 && os.Args[1] == "app-server" {
		if err := os.Rename(next, current); err == nil {
			ageJourneyReadings()
		} else if !os.IsNotExist(err) {
			panic("take journey step")
		}
	}
	name, err := os.ReadFile(current)
	if err != nil && !os.IsNotExist(err) {
		panic("read journey step")
	}
	return strings.TrimSpace(string(name))
}

var journeyTime = regexp.MustCompile(`"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(?:Z|[+-][0-9]{2}:[0-9]{2})"`)

// ageJourneyReadings moves every stored time of the readers' `observed` files back by JourneyPause.
func ageJourneyReadings() {
	err := filepath.WalkDir(JourneyHome(), func(path string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() || !strings.Contains(path, string(filepath.Separator)+"observed"+string(filepath.Separator)) ||
			!strings.HasPrefix(filepath.Ext(path), ".json") {
			return err
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		aged := journeyTime.ReplaceAllFunc(data, func(text []byte) []byte {
			at, err := time.Parse(time.RFC3339Nano, strings.Trim(string(text), `"`))
			if err != nil || at.IsZero() {
				return text
			}
			return []byte(`"` + at.Add(-JourneyPause).Format(time.RFC3339Nano) + `"`)
		})
		return os.WriteFile(path, aged, 0600)
	})
	if err != nil {
		panic("age journey readings")
	}
}
