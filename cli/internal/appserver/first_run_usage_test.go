// SPDX-License-Identifier: MIT
package appserver

import (
	"fmt"
	"testing"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

func TestFirstRunUsageCopyFollowsTheOfferedScopes(t *testing.T) {
	quota := wire.ConsentScope{Scope: "codex.runtime_usage", Tool: "codex", Route: rows.RouteRuntimeRPC, Detected: true}
	history := wire.ConsentScope{Scope: consent.ScopeCodexLocalHistory, Tool: "codex", Route: rows.RouteLocalLog, Detected: true, State: wire.ConsentUnset}
	unsupportedImport := wire.ConsentScope{Scope: consent.ScopeOpenCodeGoLocalHistory, Tool: "opencodego", Route: rows.RouteLocalLog, Detected: true}
	denied, retired, cleaning := history, history, history
	denied.State = wire.ConsentDenied
	retired.Retired = true
	cleaning.CleanupPending = true

	copy := firstRunUsage([]wire.ConsentScope{quota, unsupportedImport, denied, retired, cleaning})
	if copy.Title != (rows.Text{EN: "ModelPlan reads quota and usage only", ZH: "ModelPlan 只读额度和用量"}) ||
		copy.Quota != (rows.Text{EN: "Quota: windows, what is left, reset times.", ZH: "各家的额度：窗口、余量、重置时间"}) ||
		copy.Usage != (rows.Text{EN: "Past usage: request and token counts, models, times, effort and speed.", ZH: "过往用量：请求数、令牌数、模型、时间、档位和速度"}) {
		t.Fatalf("unexpected pre-consent promise: %+v", copy)
	}
	if len(copy.ToolHistory) != 0 || copy.AfterDone != nil {
		t.Fatalf("offered import without an eligible scope: %+v", copy)
	}

	for _, state := range []wire.ConsentState{wire.ConsentUnset, wire.ConsentAllowed} {
		history.State = state
		copy := firstRunUsage([]wire.ConsentScope{quota, unsupportedImport, history})
		if len(copy.ToolHistory) != 1 || copy.ToolHistory["codex"] != (rows.Text{
			EN: "If you allow history for this tool, its past usage stays on this Mac.",
			ZH: "如果允许读取这家的用量历史，过往用量只留在这台 Mac",
		}) {
			t.Fatalf("wrong provider-specific disclosure for %s: %+v", state, copy.ToolHistory)
		}
		if copy.AfterDone == nil || *copy.AfterDone != (rows.Text{
			EN: fmt.Sprintf("After Done, ModelPlan can import up to %d days of allowed past usage in the background. While project names are shown, it also keeps each project's folder name per day on this Mac (the name only, never the full path).", speed.ImportDefaultDays),
			ZH: fmt.Sprintf("点完成后，可在后台导入最多 %d 天获准读取的过往用量；显示项目名称时，也按天记下各项目的文件夹名（不含完整路径），只留在本机", speed.ImportDefaultDays),
		}) {
			t.Fatalf("wrong conditional import note for %s: %+v", state, copy.AfterDone)
		}
	}
}
