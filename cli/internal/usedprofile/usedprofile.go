// SPDX-License-Identifier: MIT

// Package usedprofile writes the invented "used profiles" in desktop/tests/shared/used-profiles
// into a temporary directory: the settings and caches a Mac would hold after earlier sessions.
// Only tests use it. Every name, token and number in the profiles is made up.
package usedprofile

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// Dir is the profile directory, relative to the repository root.
const Dir = "desktop/tests/shared/used-profiles"

// Profile is one used installation and what the state tables say each surface shows for it.
type Profile struct {
	Name  string `json:"-"`
	About string `json:"about"`
	// Files are keyed by "home/...", "config/...", "cache/..." or "bin/...". A JSON string is
	// written as is (a script, or a damaged record); any other value is written as JSON. A script
	// (it starts with "#!") is written executable.
	Files map[string]json.RawMessage `json:"files"`
	// Env adds variables to the ones every profile gets.
	Env    map[string]string `json:"env,omitempty"`
	Expect []Expectation     `json:"expect"`
	// Walkthrough holds the hosted runner's step selection and run-time inputs.
	Walkthrough json.RawMessage `json:"walkthrough,omitempty"`
}

// Expectation is one subscription (or tool) on one surface.
type Expectation struct {
	Surface string `json:"surface"` // settings | deck | glance | widget | usage | engine
	Row     string `json:"row"`     // the row id of the rows projection, or the tool for usage
	// Member picks one of several subscriptions of one row by its shown name.
	Member string `json:"member,omitempty"`
	// Table is the state table row the expected values come from: "quota:<id>" (#3016),
	// "glance:<id>" or "widget:<id>" (#3020), or "issue:#<n>" where no table row covers it.
	Table string            `json:"table"`
	Want  map[string]string `json:"want"`
	// Pending marks a wanted value the product does not show yet. The check then requires
	// exactly today's value, so it fails as soon as a repair lands and the mark must go.
	Pending map[string]Pending `json:"pending,omitempty"`
}

// Pending is a known difference between the state table and the product.
type Pending struct {
	Today    string `json:"today"`
	WaitsFor string `json:"waitsFor"`
}

// Names lists the profiles of a directory.
func Names(dir string) ([]string, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.json"))
	if err != nil {
		return nil, err
	}
	var names []string
	for _, f := range files {
		names = append(names, strings.TrimSuffix(filepath.Base(f), ".json"))
	}
	slices.Sort(names)
	if len(names) == 0 {
		return nil, errors.New("no used profiles in " + dir)
	}
	return names, nil
}

// Load reads one profile.
func Load(dir, name string) (*Profile, error) {
	b, err := os.ReadFile(filepath.Join(dir, name+".json"))
	if err != nil {
		return nil, err
	}
	d := json.NewDecoder(strings.NewReader(string(b)))
	d.DisallowUnknownFields()
	p := &Profile{Name: name}
	if err := d.Decode(p); err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return p, nil
}

// Write materializes the profile under root, with times relative to now, and returns the whole
// environment a process needs to see it and nothing of the host's.
func (p *Profile) Write(root string, now time.Time) (map[string]string, error) {
	root, err := filepath.EvalSymlinks(root)
	if err != nil {
		return nil, err
	}
	home, data := filepath.Join(root, "home"), filepath.Join(root, "profile")
	bases := map[string]string{"home": home, "config": filepath.Join(data, "engine", "config"),
		"cache": filepath.Join(data, "engine", "cache"), "bin": filepath.Join(root, "bin")}
	for _, dir := range bases {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	return p.write(root, home, bases, now)
}

// WriteHome writes a home-only profile into an existing empty home, using the
// same file and token rules as Write. The walkthrough supplies its own environment.
func (p *Profile) WriteHome(home string, now time.Time) error {
	home, err := filepath.EvalSymlinks(home)
	if err != nil {
		return err
	}
	entries, err := os.ReadDir(home)
	if err != nil {
		return err
	}
	if len(entries) != 0 {
		return errors.New("walkthrough home must be empty")
	}
	_, err = p.write(filepath.Dir(home), home, map[string]string{"home": home}, now)
	return err
}

func (p *Profile) write(root, home string, bases map[string]string, now time.Time) (map[string]string, error) {
	data := filepath.Join(root, "profile")
	x := expander{root: root, home: home, now: now.UTC().Truncate(time.Second)}
	// The installation key of the keyed hashes is the profile's own, so it is read first.
	if raw, ok := p.Files["cache/observed/subscriptions.json"]; ok {
		var identity struct {
			Key string `json:"key"`
		}
		if json.Unmarshal(raw, &identity) == nil {
			x.key, _ = hex.DecodeString(identity.Key)
		}
	}
	for name, raw := range p.Files {
		area, rest, _ := strings.Cut(name, "/")
		base, ok := bases[area]
		if !ok || !filepath.IsLocal(rest) {
			return nil, fmt.Errorf("%s: unknown file %q", p.Name, name)
		}
		var value any
		d := json.NewDecoder(strings.NewReader(string(raw)))
		d.UseNumber()
		if err := d.Decode(&value); err != nil {
			return nil, err
		}
		value, err := x.expand(value)
		if err != nil {
			return nil, fmt.Errorf("%s: %s: %w", p.Name, name, err)
		}
		content, text := value.(string)
		if !text {
			encoded, err := json.Marshal(value)
			if err != nil {
				return nil, err
			}
			content = string(encoded) + "\n"
		}
		path := filepath.Join(base, filepath.FromSlash(rest))
		if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
			return nil, err
		}
		mode := os.FileMode(0o600)
		if strings.HasPrefix(content, "#!") {
			mode = 0o700
		}
		if err := os.WriteFile(path, []byte(content), mode); err != nil {
			return nil, err
		}
		if name == "config/consent.json" {
			// A store that has been used always has its lock file.
			if err := os.WriteFile(path+".lock", nil, 0o600); err != nil {
				return nil, err
			}
		}
	}
	env := map[string]string{
		"HOME": home, "MODELPLAN_PROFILE_ROOT": data,
		// Only the profile's own tools are found, never one installed on the host.
		"PATH":           filepath.Join(root, "bin") + ":/usr/bin:/bin",
		"MODELPLAN_BASE": "http://127.0.0.1:1", "MODELPLAN_AIHOT_BASE": "http://127.0.0.1:1",
		"MODELPLAN_CODEX": filepath.Join(root, "no-codex"), "MODELPLAN_CODEX_ACCOUNT": "off", "MODELPLAN_CODEXBAR": "off",
	}
	for name, value := range p.Env {
		v, err := x.text(value)
		if err != nil {
			return nil, err
		}
		env[name] = v
	}
	return env, nil
}

type expander struct {
	root, home string
	now        time.Time
	key        []byte
}

var (
	simpleToken = regexp.MustCompile(`\{\{(home|root|time|unix|unixms)(?::([-+]?[0-9hms.]+))?\}\}`)
	hashToken   = regexp.MustCompile(`\{\{hash\|([^|]+)\|([^}]*)\}\}`)
	wholeNumber = regexp.MustCompile(`^\{\{unix(ms)?:[-+]?[0-9hms.]+\}\}$`)
)

func (x expander) expand(value any) (any, error) {
	switch v := value.(type) {
	case string:
		s, err := x.text(v)
		if err == nil && wholeNumber.MatchString(v) {
			return json.Number(s), nil
		}
		return s, err
	case []any:
		for i := range v {
			e, err := x.expand(v[i])
			if err != nil {
				return nil, err
			}
			v[i] = e
		}
	case map[string]any:
		out := map[string]any{}
		for k, e := range v {
			key, err := x.text(k)
			if err != nil {
				return nil, err
			}
			if out[key], err = x.expand(e); err != nil {
				return nil, err
			}
		}
		return out, nil
	}
	return value, nil
}

func (x expander) text(s string) (string, error) {
	var failed error
	s = simpleToken.ReplaceAllStringFunc(s, func(token string) string {
		m := simpleToken.FindStringSubmatch(token)
		switch m[1] {
		case "home":
			return x.home
		case "root":
			return x.root
		}
		d, err := time.ParseDuration(m[2])
		if err != nil {
			failed = fmt.Errorf("bad time token %s", token)
			return token
		}
		at := x.now.Add(d)
		switch m[1] {
		case "unix":
			return strconv.FormatInt(at.Unix(), 10)
		case "unixms":
			return strconv.FormatInt(at.UnixMilli(), 10)
		}
		return at.Format(time.RFC3339)
	})
	// The keyed references the engine stores in place of accounts and paths.
	s = hashToken.ReplaceAllStringFunc(s, func(token string) string {
		m := hashToken.FindStringSubmatch(token)
		if len(x.key) != 32 {
			failed = errors.New("a hash token needs cache/observed/subscriptions.json with its key")
			return token
		}
		h := hmac.New(sha256.New, x.key)
		h.Write([]byte("reader:" + m[1] + "\x00" + m[2]))
		return hex.EncodeToString(h.Sum(nil))
	})
	return s, failed
}
