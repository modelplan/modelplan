package localusage

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Kiro CLI session headers, ~/.kiro/sessions/cli/<session>.json (D542, Kiro L2).
// Ported from Pulse KiroReader.swift (read(_:), modelID(_:)): the header's per-turn
// input_token_count / output_token_count are the only measured counters in Kiro's formats.
// Context-window percentages, character counts, the IDE session tree and the kiro-cli SQLite
// are estimates and are not read. A turn whose counters are both zero produces no row.
// Conversation text, cwd, session ids and the .jsonl sidecar are never decoded.

// kiroFallbackModel is Kiro's own routing name; a header that names no model ran on it.
const kiroFallbackModel = "auto"

// kiroSessionName admits only <uuid>.json; settings, credentials and other stores in the tree are not headers.
var kiroSessionStem = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.json$`)

func kiroSessionName(name string) bool { return kiroSessionStem.MatchString(name) }

type kiroTurn struct {
	Input  *float64 `json:"input_token_count"`
	Output *float64 `json:"output_token_count"`
	End    *float64 `json:"end_timestamp"`
}

type kiroHeader struct {
	State struct {
		RTS struct {
			Info struct {
				ID string `json:"model_id"`
			} `json:"model_info"`
		} `json:"rts_model_state"`
		Conversation struct {
			Turns []kiroTurn `json:"user_turn_metadatas"`
		} `json:"conversation_metadata"`
	} `json:"session_state"`
}

// kiroModel never returns "": a model named in the log keeps its (sanitised) name so the model
// layer can list it as not-yet-catalogued, and a header with none is Kiro's "auto" route.
// Provider routing prefixes ("provider/id") are dropped; characters outside the model alphabet
// become hyphens (D541: the name is shown, never "unknown").
func kiroModel(raw string) string {
	raw = strings.TrimSpace(raw)
	if i := strings.LastIndex(raw, "/"); i >= 0 {
		raw = raw[i+1:]
	}
	var b strings.Builder
	for _, r := range raw {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune("._:-", r) {
			b.WriteRune(r)
		} else if b.Len() > 0 && !strings.HasSuffix(b.String(), "-") {
			b.WriteByte('-')
		}
		if b.Len() >= 96 {
			break
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return kiroFallbackModel
	}
	return out
}

func kiroCount(p *float64) *int64 {
	if p == nil || math.IsNaN(*p) || *p < 0 || *p > 1e15 {
		return nil
	}
	n := int64(*p)
	return &n
}

// kiroEpoch reads seconds or milliseconds (Pulse DatabaseReaderSupport.epoch: below 1e12 is
// seconds). Missing or non-positive stays undated; no mtime is used.
func kiroEpoch(p *float64) time.Time {
	if p == nil || math.IsNaN(*p) || math.IsInf(*p, 0) || *p <= 0 {
		return time.Time{}
	}
	s := *p
	if s >= 1e12 {
		s /= 1000
	}
	if s > 1e11 {
		return time.Time{}
	}
	return time.Unix(int64(s), 0).UTC()
}

func decodeKiro(b []byte) ([]historyDatum, error) {
	var h kiroHeader
	if json.Unmarshal(b, &h) != nil {
		return nil, fmt.Errorf("unsupported history")
	}
	turns := h.State.Conversation.Turns
	if len(turns) > 20000 {
		return nil, fmt.Errorf("unsupported history")
	}
	model := kiroModel(h.State.RTS.Info.ID)
	var out []historyDatum
	for i, t := range turns {
		in, o := kiroCount(t.Input), kiroCount(t.Output)
		if (in == nil || *in == 0) && (o == nil || *o == 0) {
			continue
		}
		out = append(out, historyDatum{ID: "turn:" + strconv.Itoa(i), Model: model, At: kiroEpoch(t.End), Counts: HistoryCounts{Input: in, Output: o}})
	}
	return out, nil
}
