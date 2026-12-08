// SPDX-License-Identifier: MIT
package localusage

import (
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type kimiHistoryProfile struct {
	root string
	ref  string
}

// Older releases hashed the ordered subset of stores that existed. Only check
// hashes derived from this configuration, never all Kimi caches in the home.
// Bound subset enumeration for unusually large overrides. Their single-store
// variants and the previous identity for the current live subset remain known.
func kimiPreviousProfiles(root string, key []byte) []kimiHistoryProfile {
	roots := filepath.SplitList(root)
	if len(roots) < 2 {
		return nil
	}
	var previous []kimiHistoryProfile
	seen := map[string]bool{root: true}
	add := func(subset []string) {
		if len(subset) == 0 {
			return
		}
		old := strings.Join(subset, string(os.PathListSeparator))
		if !seen[old] {
			previous = append(previous, kimiHistoryProfile{old, historyHash(key, "production/profile", "kimi\x00"+old)})
			seen[old] = true
		}
	}
	if len(roots) <= 8 {
		for mask := 1; mask < (1<<len(roots))-1; mask++ {
			var subset []string
			for i, path := range roots {
				if mask&(1<<i) != 0 {
					subset = append(subset, path)
				}
			}
			add(subset)
		}
	} else {
		var live []string
		for _, path := range roots {
			add([]string{path})
			if HistoryRootLive(false, path) {
				live = append(live, path)
			}
		}
		add(live)
	}
	return previous
}

func upgradeKimiHistoryDecoder(s *historyState) {
	if s.KimiDecoder >= kimiDecoderVersion {
		return
	}
	classifyKimiVersionOne(s)
	// Keep old rows visible until each reachable file completes its replay.
	clear(s.Files)
	s.KimiDecoder = kimiDecoderVersion
}

func classifyKimiVersionOne(s *historyState) {
	if s.KimiDecoder != 1 {
		return
	}
	for id, entry := range s.Entries {
		cursor, known := s.Files[entry.File]
		// Version 1 sometimes kept a Code model even on a legacy row.
		// Prefer the source protocol when its cursor remains.
		entry.KimiCode = cursor.Decode.Protocol == "kimi-code" || (!known && entry.Model != "")
		s.Entries[id] = entry
	}
}

// The prior profile salted all path and record keys, but the cursor's keyed
// device/inode reference did not depend on the profile. Match identical turns
// on that file one for one across snapshots, keeping distinct same-file
// records. Orphans without this evidence stay available for replay or expiry.
type kimiProfileTurn struct {
	file, signature, model, reason string
	code                           bool
}

func kimiProfileTurnKey(s *historyState, entry historyStored) kimiProfileTurn {
	file := s.Files[entry.File].FileRef
	if file == "" {
		return kimiProfileTurn{}
	}
	return kimiProfileTurn{file, kimiSignature(entry.At.UnixMilli(), entry.HistoryCounts), entry.Model, entry.Reason, entry.KimiCode}
}

func readPreviousKimiProfiles(cache string, a HistoryAccess, s *historyState) {
	var seen map[kimiProfileTurn]int
	for _, profile := range a.kimiProfiles {
		if slices.Contains(s.KimiImportedProfiles, profile.ref) {
			continue
		}
		oldAccess := a
		oldAccess.ProfileRef = profile.ref
		old := historyReadProfile(cache, "kimi", oldAccess)
		if len(old.Entries) == 0 {
			continue
		}
		if seen == nil {
			classifyKimiVersionOne(s)
			seen = make(map[kimiProfileTurn]int)
			for _, entry := range s.Entries {
				seen[kimiProfileTurnKey(s, entry)]++
			}
		}
		classifyKimiVersionOne(&old)
		counts := make(map[kimiProfileTurn]int)
		for id, entry := range old.Entries {
			turn := kimiProfileTurnKey(&old, entry)
			counts[turn]++
			if turn.file == "" || counts[turn] > seen[turn] {
				s.Entries[id] = entry
			}
		}
		for turn, count := range counts {
			seen[turn] = max(seen[turn], count)
		}
		if s.Availability == "" {
			s.Availability = old.Availability
		}
		s.KimiImportedProfiles = append(s.KimiImportedProfiles, profile.ref)
	}
	if seen != nil {
		// Force a bounded replay of reachable sources, particularly when the
		// current canonical cache already has an otherwise unchanged cursor.
		clear(s.Files)
		s.KimiDecoder = kimiDecoderVersion
	}
}

// Bind imported rows to the current file key only for a discovered path that
// the previous configuration could have used. No path is persisted.
func movePreviousKimiFileEntries(s *historyState, files map[string][]string, root, rel, fileKey string, a HistoryAccess) {
	if len(s.KimiImportedProfiles) == 0 {
		return
	}
	source := historySourcePath("kimi", root, rel)
	for _, profile := range a.kimiProfiles {
		if !slices.Contains(s.KimiImportedProfiles, profile.ref) {
			continue
		}
		roots := historyRoots("kimi", profile.root)
		for i, base := range roots {
			previous, err := filepath.Rel(base, source)
			if err != nil || !filepath.IsLocal(previous) {
				continue
			}
			if len(roots) > 1 {
				previous = strconv.Itoa(i) + "/" + filepath.ToSlash(previous)
			}
			oldKey := historyHash(a.Key, "history/path/"+profile.ref+"/kimi", previous)
			for _, id := range files[oldKey] {
				entry := s.Entries[id]
				entry.File = fileKey
				s.Entries[id] = entry
				files[fileKey] = append(files[fileKey], id)
			}
			delete(files, oldKey)
		}
	}
}
