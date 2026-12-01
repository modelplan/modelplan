// SPDX-License-Identifier: MIT
package main

import (
	"bytes"
	"context"
	"os"
	"runtime"
	"strings"

	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

// defaultLang resolves the CLI language the same way the desktop app does (D18): the first zh* or en*
// entry wins, Traditional Chinese counts as Chinese, anything else is English. MODELPLAN_LANG overrides
// the system; the --lang flag overrides both.
func defaultLang() string {
	if v := os.Getenv("MODELPLAN_LANG"); v != "" {
		return langFromTags([]string{v})
	}
	return langFromTags(systemLangTags(os.Getenv, appleLanguages))
}

// langFromTags returns "zh" when the first zh*/en* tag is Chinese, otherwise "en".
func langFromTags(tags []string) string {
	for _, t := range tags {
		t = strings.ToLower(strings.TrimSpace(t))
		switch {
		case strings.HasPrefix(t, "zh"):
			return "zh"
		case strings.HasPrefix(t, "en"):
			return "en"
		}
	}
	return "en"
}

// systemLangTags lists locale tags in precedence order: LC_ALL, LC_MESSAGES, LANG, then (macOS) AppleLanguages.
// A POSIX locale name (zh_CN.UTF-8@x) is reduced to its language tag; C and POSIX carry no language.
func systemLangTags(getenv func(string) string, apple func() []string) []string {
	var tags []string
	for _, k := range []string{"LC_ALL", "LC_MESSAGES", "LANG"} {
		v := getenv(k)
		if v == "" {
			continue
		}
		if i := strings.IndexAny(v, ".@"); i >= 0 {
			v = v[:i]
		}
		if v == "C" || v == "POSIX" {
			continue
		}
		// LC_ALL set wins outright, like the C library.
		return append(tags, strings.ReplaceAll(v, "_", "-"))
	}
	if apple != nil {
		tags = append(tags, apple()...)
	}
	return tags
}

// appleLanguages reads the macOS preferred language list; empty elsewhere or when defaults is unavailable.
func appleLanguages() []string {
	if runtime.GOOS != "darwin" {
		return nil
	}
	cmd, err := toolcli.Command(context.Background(), "/usr/bin/defaults", "read", "-g", "AppleLanguages")
	if err != nil {
		return nil
	}
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := toolcli.Run(cmd); err != nil {
		return nil
	}
	var tags []string
	for _, f := range strings.FieldsFunc(out.String(), func(r rune) bool { return r == '(' || r == ')' || r == ',' || r == '\n' || r == '"' || r == ' ' }) {
		tags = append(tags, f)
	}
	return tags
}
