// SPDX-License-Identifier: MIT

// Package catalogue holds the engine's display messages.
package catalogue

import (
	"embed"
	"encoding/json"
	"io/fs"
	"path"
	"regexp"
	"strings"
	"sync"
)

// Message is a sentence by its key and typed parameters.
type Message struct {
	Key    string         `json:"key"`
	Params map[string]any `json:"params"`
}

//go:embed i18n/messages
var messages embed.FS

var paths = sync.OnceValue(func() map[string]string {
	index := make(map[string]string)
	_ = fs.WalkDir(messages, "i18n/messages", func(file string, entry fs.DirEntry, err error) error {
		if err == nil && !entry.IsDir() && strings.HasSuffix(file, ".json") {
			index[strings.TrimSuffix(path.Base(file), ".json")] = file
		}
		return err
	})
	return index
})

var cache sync.Map // key -> map[locale]sentence
var slot = regexp.MustCompile(`\{\s*([a-z][A-Za-z0-9]*)\s*\}`)

func translations(key string) map[string]string {
	if cached, ok := cache.Load(key); ok {
		return cached.(map[string]string)
	}
	data, err := messages.ReadFile(paths()[key])
	if err != nil {
		return nil
	}
	var table map[string]string
	if json.Unmarshal(data, &table) != nil {
		return nil
	}
	cache.Store(key, table)
	return table
}

// Text tries the requested locale, its base language and English.
// Native surfaces only format text parameters.
func (m Message) Text(locale string) (string, bool) {
	base, _, _ := strings.Cut(locale, "-")
	table := translations(m.Key)
	for _, tag := range []string{locale, base, "en"} {
		for language, sentence := range table {
			if strings.EqualFold(language, tag) {
				return m.format(sentence)
			}
		}
	}
	return "", false
}

func (m Message) format(sentence string) (string, bool) {
	var out strings.Builder
	start := 0
	for _, match := range slot.FindAllStringSubmatchIndex(sentence, -1) {
		literal := sentence[start:match[0]]
		if strings.ContainsAny(literal, "{}") {
			return "", false
		}
		value, ok := m.Params[sentence[match[2]:match[3]]].(string)
		if !ok {
			return "", false
		}
		out.WriteString(literal)
		out.WriteString(value)
		start = match[1]
	}
	sentence = sentence[start:]
	if strings.ContainsAny(sentence, "{}") {
		return "", false
	}
	out.WriteString(sentence)
	text := out.String()
	if strings.TrimSpace(text) == "" {
		return "", false
	}
	return text, true
}
