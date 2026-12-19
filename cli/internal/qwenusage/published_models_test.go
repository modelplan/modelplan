// SPDX-License-Identifier: MIT
package qwenusage

import (
	"encoding/json"
	"fmt"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"testing"
)

func TestPublishedModelsInUsageReaders(t *testing.T) {
	for _, id := range []string{"auto:google:0bb591b009df2469", "qwen-next[1m]"} {
		t.Run(id, func(t *testing.T) {
			published := publication.ModelIDs([]digest.Model{{ID: id}}, "qwen")
			export := []byte(fmt.Sprintf(`{"period":"day","value":"2026-10-22","generatedAt":"2026-10-23T10:00:00Z","totals":{},"byModel":[{"model":%q,"inputTokens":1}]}`, id))
			if p, ok := parsePublished(export, now, published); !ok || len(p.Models) != 1 || p.Models[0].Model != id {
				t.Fatal("published export ID rejected")
			}
			native, _ := json.Marshal(map[string]any{"version": 1, "sessionId": "session", "timestamp": now.UnixMilli(), "models": map[string]Totals{id: {}}})
			if _, s, ok := nativeParse(native, NativeAccess{Key: []byte("synthetic")}, now, published); !ok || len(s.Models) != 1 {
				t.Fatal("published native ID rejected")
			}
		})
	}
}
