// SPDX-License-Identifier: MIT
package appserver

import (
	"fmt"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
	"github.com/modelplan/modelplan/cli/internal/speed"
)

// firstRunUsage describes the consent the first-run screen offers. It does
// not report an import as completed or promise that local history exists.
func firstRunUsage(scopes []wire.ConsentScope) *wire.FirstRunUsage {
	copy := &wire.FirstRunUsage{
		Title:       rows.Text{EN: "ModelPlan reads quota and usage only", ZH: "ModelPlan 只读额度和用量"},
		Quota:       rows.Text{EN: "Quota: windows, what is left, reset times.", ZH: "各家的额度：窗口、余量、重置时间"},
		Usage:       rows.Text{EN: "Past usage: request and token counts, models, times, effort and speed.", ZH: "过往用量：请求数、令牌数、模型、时间、档位和速度"},
		ToolHistory: make(map[string]rows.Text),
	}
	for _, scope := range scopes {
		if !scope.Detected || scope.Retired || scope.CleanupPending || scope.Disabled != nil ||
			scope.State == wire.ConsentDenied || !speed.ImportsHistoryScope(scope.Scope) {
			continue
		}
		copy.ToolHistory[scope.Tool] = rows.Text{
			EN: "If you allow history for this tool, its past usage stays on this Mac.",
			ZH: "如果允许读取这家的用量历史，过往用量只留在这台 Mac",
		}
	}
	if len(copy.ToolHistory) != 0 {
		copy.AfterDone = &rows.Text{
			EN: fmt.Sprintf("After Done, ModelPlan can import up to %d days of allowed past usage in the background. While project names are shown, it also keeps each project's folder name per day on this Mac (the name only, never the full path).", speed.ImportDefaultDays),
			ZH: fmt.Sprintf("点完成后，可在后台导入最多 %d 天获准读取的过往用量；显示项目名称时，也按天记下各项目的文件夹名（不含完整路径），只留在本机", speed.ImportDefaultDays),
		}
	}
	return copy
}
