// SPDX-License-Identifier: MIT

// Package shapecapture writes structure-only samples of the local files our readers consume, so
// reader fixtures can follow real shapes. It keeps key names from a per-tool allow-list, value
// types, array lengths, short non-personal tokens and relative timestamps. Everything else is
// dropped. A final pattern guard refuses any output that still looks like a secret, an email or
// a path.
package shapecapture

import (
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Kind says how an allow-listed key's scalar value is written.
type Kind string

const (
	// Struct keeps the key; scalars become type placeholders, objects and arrays are walked.
	Struct Kind = "struct"
	// Enum keeps a short non-personal token (status, role, model id); anything else becomes a placeholder.
	Enum Kind = "enum"
	// Time turns a timestamp into an offset from capture time.
	Time Kind = "time"
	// Model keeps a model id as written: mapping real ids is what a capture is for. Only ids of
	// a model-id shape survive (no spaces, no run of 9+ digits, nothing the pattern guard flags).
	Model Kind = "model"
	// Ref keeps a colon-separated selector such as builtin:zai-coding-plan. Id-like segments, and
	// every segment after an "account" segment other than a plan family, become <id>.
	Ref Kind = "ref"
	// Label keeps a short vendor display text (an Antigravity quota group name) made of plain words.
	Label Kind = "label"
	// Endpoint reduces a URL to <url:host/path> for a known vendor host, otherwise <url>.
	Endpoint Kind = "endpoint"
	// Envelope keeps only the format prefix of a sealed value (enc:v1, enc:v2:os).
	Envelope Kind = "envelope"
	// RefMap turns an object keyed by selectors into an array of entries; each entry carries its
	// key, shaped by the Ref rules, as "$key" (and a non-object value as "$value").
	RefMap Kind = "refmap"
)

// valueKindKeys: the only key names the value-keeping kinds above may be used with. Anywhere else
// the key falls back to struct, so a mistaken allow-list entry cannot keep a value.
var valueKindKeys = map[Kind]map[string]bool{
	Model: {"model": true, "model_id": true, "modelId": true, "modelID": true, "small_model": true,
		"ANTHROPIC_MODEL": true, "ANTHROPIC_SMALL_FAST_MODEL": true, "ANTHROPIC_DEFAULT_OPUS_MODEL": true,
		"ANTHROPIC_DEFAULT_SONNET_MODEL": true, "ANTHROPIC_DEFAULT_HAIKU_MODEL": true},
	Ref:      {"providerId": true, "providerID": true, "templateId": true, "bucketId": true, "zai": true, "bigmodel": true},
	Label:    {"displayName": true, "label": true, "planName": true},
	Endpoint: {"baseUrl": true, "baseURL": true, "ANTHROPIC_BASE_URL": true},
	Envelope: {"$value": true},
	RefMap:   {"provider": true},
}

// Allow maps a key name to how its value is kept. Keys not listed are dropped.
type Allow map[string]Kind

const (
	maxDepth  = 12
	maxArray  = 20
	strPlace  = "<string>"
	idPlace   = "<id>"
	maxKeyLen = 48
)

var (
	keyShape    = regexp.MustCompile(`^[A-Za-z_$][A-Za-z0-9_$]{0,47}$`)
	enumShape   = regexp.MustCompile(`^([a-z0-9][A-Za-z0-9_.:-]{0,31}|[A-Z][A-Z0-9_]{0,39})$`)
	modelShape  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]-]{0,79}$`)
	labelShape  = regexp.MustCompile(`^[A-Z0-9][A-Za-z0-9 ._/&()+-]{0,39}$`)
	refSegment  = regexp.MustCompile(`^[a-z][a-z0-9_.-]{0,40}$`)
	planFamily  = regexp.MustCompile(`^(zai|bigmodel)(-[a-z]+)+$`)
	hexRun      = regexp.MustCompile(`[0-9a-f]{8,}`)
	shortDigit  = regexp.MustCompile(`[0-9]{5,}`)
	allDigits   = regexp.MustCompile(`^[0-9]{9,13}$`)
	lettersOnly = regexp.MustCompile(`^[A-Za-z_]+$`)
	cleanPath   = regexp.MustCompile(`^(/[a-z0-9._-]{1,40}){0,6}/?$`)
	digitRun    = regexp.MustCompile(`[0-9]{9,}`)
	denyKey     = regexp.MustCompile(`(?i)(token|secret|passw|cookie|authorization|api_?key|bearer|credential|refresh|session_?id|email|path|cwd|prompt|text|content|account|uuid|name|user|org|project|title|dir|file|url|host|ip$)`)
	guardPats   = []*regexp.Regexp{
		regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`),                   // email
		regexp.MustCompile(`(?i)(^|[^A-Za-z0-9])(/home/|/users/|/root/|/var/|/tmp/|/mnt/|~/)`), // unix path
		regexp.MustCompile(`(?i)[A-Z]:\\`),                                                     // windows path
		regexp.MustCompile(`(?i)https?://`),                                                    // url
		regexp.MustCompile(`eyJ[A-Za-z0-9_-]{8,}`),                                             // jwt
		regexp.MustCompile(`(?i)\b(sk|pk|ghp|gho|ghs|xox[a-z]|AKIA|AIza)[-_A-Za-z0-9]{10,}`),   // vendor keys
		regexp.MustCompile(`(?i)bearer\s+\S+`),                                                 // bearer
		regexp.MustCompile(`[A-Fa-f0-9]{24,}`),                                                 // long hex
		regexp.MustCompile(`[A-Za-z0-9+/_=-]{32,}`),                                            // long opaque
		regexp.MustCompile(`(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`), // uuid
		regexp.MustCompile(`(?i)-----BEGIN`),                                                   // pem
	}
)

// Report is what one redaction pass kept and dropped.
type Report struct {
	Kept    map[string]Kind `json:"-"`
	Dropped int             `json:"-"`
}

func newReport() *Report { return &Report{Kept: map[string]Kind{}} }

// Redactor shapes decoded JSON against an allow-list.
type Redactor struct {
	Allow Allow
	Now   time.Time
	rep   *Report
	// Models: published catalog ids and aliases (lowercased) a model id may also equal.
	Models map[string]bool
}

// NewRedactor builds a redactor; Report accumulates over every Shape call.
func NewRedactor(a Allow, now time.Time) *Redactor {
	return &Redactor{Allow: a, Now: now, rep: newReport()}
}

// Report returns the accumulated kept keys and dropped-key count.
func (r *Redactor) Report() *Report { return r.rep }

// Shape redacts one decoded JSON value (the top level must be an object or array).
func (r *Redactor) Shape(v any) any { return r.walk(v, Struct, 0) }

// ShapeRefMap redacts a top-level object keyed by selectors (a credential store's entry names).
func (r *Redactor) ShapeRefMap(v any) any { return r.refMap(v, 0) }

// effectiveKind applies the key-name rules: an enum on a personal-sounding key, or a value-keeping
// kind on a key not approved for it, is written as struct.
func effectiveKind(k string, kind Kind) Kind {
	switch kind {
	case Struct, Time:
		return kind
	case Enum:
		if denyKey.MatchString(k) {
			return Struct
		}
		return Enum
	}
	if valueKindKeys[kind][k] {
		return kind
	}
	return Struct
}

// refMap writes an object keyed by selectors as entries sorted by key; each key is shaped by Ref.
func (r *Redactor) refMap(v any, depth int) any {
	m, ok := v.(map[string]any)
	if !ok {
		return r.walk(v, Struct, depth)
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]any, 0, len(keys))
	for i, k := range keys {
		if i >= maxArray {
			r.rep.Dropped += len(keys) - i
			break
		}
		var entry map[string]any
		if inner, ok := m[k].(map[string]any); ok {
			entry, _ = r.walk(inner, Struct, depth+1).(map[string]any)
			if entry == nil {
				entry = map[string]any{}
			}
		} else {
			kind := Struct
			if kv, ok := r.Allow["$value"]; ok {
				kind = effectiveKind("$value", kv)
				r.rep.Kept["$value"] = kind
			}
			entry = map[string]any{"$value": r.walk(m[k], kind, depth+1)}
		}
		entry["$key"] = refValue(k)
		r.rep.Kept["$key"] = Ref
		out = append(out, entry)
	}
	return out
}

// refValue shapes a selector: segments of plain lowercase tokens are kept; an id-like segment
// (digits, hex, encoded text, capitals) becomes <id>, as does every segment after "account"
// unless it names a plan family (zai-individual-coding-plan).
func refValue(s string) string {
	if s == "" {
		return ""
	}
	parts := strings.Split(s, ":")
	if len(s) > 200 || len(parts) > 10 {
		return idPlace
	}
	for i, p := range parts {
		after := i > 0 && parts[i-1] == "account"
		switch {
		case p == "":
		case !refSegment.MatchString(p) || shortDigit.MatchString(p) || hexRun.MatchString(p) || GuardHit(p) || !refPublic(p):
			parts[i] = idPlace
		case after && !planFamily.MatchString(p):
			parts[i] = idPlace
		}
	}
	out := strings.Join(parts, ":")
	if GuardHit(out) {
		return idPlace
	}
	return out
}

// refPublic: every hyphen or underscore part of the segment is a public selector word.
func refPublic(p string) bool {
	for _, w := range strings.FieldsFunc(p, func(r rune) bool { return r == '-' || r == '_' || r == '.' }) {
		if !refParts[w] && !versionToken.MatchString(w) {
			return false
		}
	}
	return true
}

// vendorHosts: endpoints a capture may name. Any other host (a relay, a company gateway, a local
// proxy) is written as <url> alone.
var vendorHosts = map[string]bool{
	"api.z.ai": true, "z.ai": true, "zcode.z.ai": true, "open.bigmodel.cn": true, "bigmodel.cn": true,
	"api.anthropic.com": true, "api.openai.com": true, "generativelanguage.googleapis.com": true,
	"api.moonshot.ai": true, "api.moonshot.cn": true, "api.deepseek.com": true, "openrouter.ai": true,
	"api.minimax.io": true, "api.minimaxi.com": true, "dashscope.aliyuncs.com": true,
}

// endpointValue: a known vendor host keeps host and a plain path (scheme other than https is
// marked); any other URL, or one with credentials or a port, is <url>.
func endpointValue(s string) string {
	u, err := url.Parse(strings.TrimSpace(s))
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
		return "<url>"
	}
	host := strings.ToLower(u.Hostname())
	if !vendorHosts[host] || u.Port() != "" {
		return "<url>"
	}
	if u.Scheme != "https" {
		host = "http:" + host
	}
	path := strings.ToLower(u.Path)
	if p := strings.TrimSuffix(path, "/"); p == "" || vendorPaths[p] {
		path = p
	} else {
		return "<url:" + host + ">"
	}
	if u.RawQuery != "" || u.Fragment != "" || !cleanPath.MatchString(path) {
		return "<url:" + host + ">"
	}
	return "<url:" + host + path + ">"
}

func envelopeValue(s string) string {
	switch {
	case strings.HasPrefix(s, "enc:v1:"):
		return "enc:v1:<sealed>"
	case strings.HasPrefix(s, "enc:v2:os:"):
		return "enc:v2:os:<sealed>"
	case strings.HasPrefix(s, "enc:"):
		return "enc:<other>"
	}
	return strPlace
}

// KeyOK reports whether name is a legal, non-personal key spelling.
func KeyOK(name string) bool {
	if !keyShape.MatchString(name) || len(name) > maxKeyLen {
		return false
	}
	// A letters-only name (providerFamilyConnectionSelections) is a word, not an opaque value; only
	// allow-listed names are ever written, so the long-opaque guard is not applied to it.
	if lettersOnly.MatchString(name) {
		return true
	}
	return !GuardHit(name)
}

// GuardHit reports whether s looks like an email, path, URL, secret or id.
func GuardHit(s string) bool {
	for _, p := range guardPats {
		if p.MatchString(s) {
			return true
		}
	}
	return false
}

func (r *Redactor) walk(v any, kind Kind, depth int) any {
	if depth > maxDepth {
		r.rep.Dropped++
		return nil
	}
	switch x := v.(type) {
	case map[string]any:
		out := map[string]any{}
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			kk, ok := r.Allow[k]
			if !ok || !KeyOK(k) {
				r.rep.Dropped++
				continue
			}
			kk = effectiveKind(k, kk)
			r.rep.Kept[k] = kk
			if kk == RefMap {
				out[k] = r.refMap(x[k], depth+1)
				continue
			}
			out[k] = r.walk(x[k], kk, depth+1)
		}
		return out
	case []any:
		n := len(x)
		if n > maxArray {
			n = maxArray
		}
		out := make([]any, 0, n)
		for _, e := range x[:n] {
			out = append(out, r.walk(e, kind, depth+1))
		}
		return out
	case string:
		return r.str(x, kind)
	case json.Number:
		f, err := x.Float64()
		if err != nil {
			return 0
		}
		return r.num(f, x.String(), kind)
	case float64:
		return r.num(x, strconv.FormatFloat(x, 'f', -1, 64), kind)
	case bool, nil:
		return x
	}
	r.rep.Dropped++
	return nil
}

func (r *Redactor) str(s string, kind Kind) any {
	if s == "" {
		return ""
	}
	switch kind {
	case Time:
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
			if t, err := time.Parse(layout, s); err == nil {
				return offset(t, r.Now)
			}
		}
		if allDigits.MatchString(s) {
			// protobuf JSON writes int64 epochs as strings; the offset keeps the string form
			if f, err := strconv.ParseFloat(s, 64); err == nil {
				return fmt.Sprint(r.num(f, s, Time))
			}
		}
	case Model:
		if modelShape.MatchString(s) && !digitRun.MatchString(s) && !GuardHit(s) && modelPublic(s, r.Models) {
			return s
		}
	case Ref:
		return refValue(s)
	case Label:
		if labelShape.MatchString(s) && !shortDigit.MatchString(s) && len(strings.Fields(s)) <= 6 && !GuardHit(s) && labelPublic(s) {
			return s
		}
	case Endpoint:
		return endpointValue(s)
	case Envelope:
		return envelopeValue(s)
	case Enum:
		if enumShape.MatchString(s) && !digitRun.MatchString(s) && !GuardHit(s) {
			return s
		}
	}
	return strPlace
}

func offset(t, now time.Time) string {
	d := int64(math.Round(t.Sub(now).Seconds()/60)) * 60
	return strconv.FormatInt(d, 10) + "s"
}

// num keeps type and sign: 0 stays 0, other integers become +/-1, fractions +/-0.5.
// A Time number is an epoch (seconds or milliseconds) and becomes its offset in the same unit.
func (r *Redactor) num(f float64, lit string, kind Kind) any {
	if kind == Time && f > 0 {
		if f > 1e11 {
			return int64(math.Round((f-float64(r.Now.UnixMilli()))/60000)) * 60000
		}
		if f > 1e8 {
			return int64(math.Round((f-float64(r.Now.Unix()))/60)) * 60
		}
	}
	isInt := f == math.Trunc(f) && !containsAny(lit, ".eE")
	switch {
	case f == 0:
		if isInt {
			return 0
		}
		return 0.0
	case f > 0 && isInt:
		return 1
	case f < 0 && isInt:
		return -1
	case f > 0:
		return 0.5 // inside [0, 1], so a captured remaining fraction replays as a valid one
	}
	return -0.5
}

func containsAny(s, chars string) bool {
	for _, c := range s {
		for _, d := range chars {
			if c == d {
				return true
			}
		}
	}
	return false
}

// Verify is the last guard over a serialized sample: it fails if any string value or key in the
// output looks like a secret, email, path, URL or id, whatever the allow-list said.
func Verify(doc []byte) error {
	var v any
	dec := json.NewDecoder(bytesReader(doc))
	dec.UseNumber()
	if err := dec.Decode(&v); err != nil {
		return errUnreadable
	}
	return verifyValue(v)
}
