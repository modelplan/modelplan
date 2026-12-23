// SPDX-License-Identifier: MIT
package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"path"
	"runtime"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/cleanreset"
	"github.com/modelplan/modelplan/cli/internal/toolcli"
)

const resetUsage = "usage: modelplan reset [--confirm] [--json] [--lang en|zh]\n"

// resetWord is what an interactive user types to confirm.
const resetWord = "reset"

type resetText struct {
	title, nothing, keys, kept, tools, programs, loginItem, otherCache string
	appOpen, prompt, unchanged, howTo, done, failed                    string
	kinds                                                              map[cleanreset.Kind]string
}

var resetTexts = map[string]resetText{
	"en": {
		title:   "A reset removes ModelPlan's own settings, permissions and history on this computer. It cannot be undone.\nIt removes:",
		nothing: "Nothing to remove: this profile is already in its first-run state.",
		keys:    "This includes the API keys you pasted into ModelPlan.", kept: "It keeps:",
		tools:      "your other tools' files and sign-ins, including a ModelPlan status line or hook set in them",
		programs:   "the ModelPlan programs and plugins themselves",
		loginItem:  "the login item and the notification permission (change them in System Settings)",
		otherCache: "the data folder that MODELPLAN_CACHE does not select: ",
		appOpen:    "Quit the ModelPlan app first: while it is open it would write its settings back. Nothing was removed.",
		prompt:     "Type " + resetWord + " to remove all of this: ", unchanged: "Nothing was removed.",
		howTo: "Nothing was removed. To remove all of this, run: modelplan reset --confirm",
		done:  "Reset done. ModelPlan starts as on its first run.", failed: "Reset incomplete; run it again. Not removed:",
		kinds: map[cleanreset.Kind]string{
			cleanreset.Settings: "Settings: permissions, connections, declared plans, plugin choices", cleanreset.LocalData: "Local data: usage history, readings, saved keys, downloaded publication",
			cleanreset.NodeSetting: "Codex plugin's Node setting", cleanreset.ClaudePlugin: "Claude Code plugin's notices", cleanreset.CodexPlugin: "Codex plugin's notices",
			cleanreset.AppSettings: "Mac app: settings and notification records", cleanreset.AppLogs: "Mac app: logs", cleanreset.AppCache: "Mac app: cache", cleanreset.AppDefaults: "Mac app: window and menu-bar positions",
		},
	},
	"zh": {
		title:   "重置会删除 ModelPlan 自己在这台电脑上的设置、授权和记录，无法撤销。\n将删除：",
		nothing: "没有可删除的内容：当前已是首次运行的状态。",
		keys:    "其中包括你粘贴到 ModelPlan 的 API 密钥。", kept: "将保留：",
		tools:      "其他工具的文件和登录，包括在其中设置的 ModelPlan 状态栏或钩子",
		programs:   "ModelPlan 程序和插件本身",
		loginItem:  "登录项和通知权限（请在“系统设置”中更改）",
		otherCache: "MODELPLAN_CACHE 没有选中的数据文件夹：",
		appOpen:    "请先退出 ModelPlan 应用：应用打开时会把设置写回来。没有删除任何内容。",
		prompt:     "输入 " + resetWord + " 删除以上全部内容：", unchanged: "没有删除任何内容。",
		howTo: "没有删除任何内容。要删除以上全部内容，请运行：modelplan reset --confirm",
		done:  "重置完成。ModelPlan 将像首次运行一样启动。", failed: "重置未完成，请再运行一次。未能删除：",
		kinds: map[cleanreset.Kind]string{
			cleanreset.Settings: "设置：授权、连接、声明的套餐、插件选择", cleanreset.LocalData: "本机数据：用量记录、读数、保存的密钥、已下载的发布数据",
			cleanreset.NodeSetting: "Codex 插件的 Node 设置", cleanreset.ClaudePlugin: "Claude Code 插件的提示记录", cleanreset.CodexPlugin: "Codex 插件的提示记录",
			cleanreset.AppSettings: "Mac 应用：设置和通知记录", cleanreset.AppLogs: "Mac 应用：日志", cleanreset.AppCache: "Mac 应用：缓存", cleanreset.AppDefaults: "Mac 应用：窗口和菜单栏位置",
		},
	},
}

// Test seams: the process list and macOS's preferences tool are never touched by a test.
var (
	resetAppRunning    = macAppRunning
	resetClearDefaults = clearMacDefaults
	resetInteractive   = func(stdin io.Reader) bool { return isTTY(stdin) }
)

// resetCmd names everything a reset removes, and removes it only after --confirm or the typed word.
func resetCmd(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	var c common
	fs := flags("reset", &c)
	fs.SetOutput(io.Discard) // flag errors can contain untrusted argument values
	confirm := fs.Bool("confirm", false, "remove what the reset lists")
	if err := fs.Parse(args); err != nil || fs.NArg() != 0 {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(stdout, resetUsage)
			return 0
		}
		fmt.Fprint(stderr, resetUsage)
		return exitUsage
	}
	t := resetTexts["en"]
	if c.lang != "en" {
		t = resetTexts["zh"]
	}
	plan, err := cleanreset.New()
	if err != nil {
		fmt.Fprintln(stderr, "reset:", err)
		return exitErr
	}
	if !c.json {
		printResetPlan(stdout, t, plan)
	}
	if len(plan.Items) == 0 {
		if c.json {
			return printJSON(stdout, resetReport(plan, "first_run", nil))
		}
		return 0
	}
	interactive := !*confirm && !c.json && resetInteractive(stdin)
	if !*confirm && !interactive {
		if c.json {
			return printJSON(stdout, resetReport(plan, "preview", nil))
		}
		fmt.Fprintln(stdout, t.howTo)
		return 0
	}
	appOpen := func() (stop bool) {
		running, err := resetAppRunning()
		if err != nil {
			fmt.Fprintln(stderr, "reset: cannot tell whether the ModelPlan app is open; nothing was removed / 无法确认 ModelPlan 应用是否已退出，没有删除任何内容")
		} else if running {
			fmt.Fprintln(stderr, t.appOpen)
		}
		return err != nil || running
	}
	if appOpen() {
		return exitBusy
	}
	if interactive {
		fmt.Fprint(stdout, t.prompt)
		answer, _ := bufio.NewReader(io.LimitReader(stdin, 1<<10)).ReadString('\n')
		if strings.TrimSpace(answer) != resetWord {
			fmt.Fprintln(stdout, t.unchanged)
			return exitErr
		}
		if appOpen() { // it may have been opened while the question waited
			return exitBusy
		}
	}
	removed, err := plan.Apply(resetClearDefaults)
	if err != nil {
		if c.json {
			_ = printJSON(stdout, resetReport(plan, "incomplete", removed))
		}
		fmt.Fprintln(stderr, t.failed)
		fmt.Fprintln(stderr, err)
		return exitErr
	}
	if c.json {
		return printJSON(stdout, resetReport(plan, "done", removed))
	}
	fmt.Fprintln(stdout, t.done)
	return 0
}

func resetReport(plan cleanreset.Plan, status string, removed []string) map[string]any {
	if removed == nil {
		removed = []string{}
	}
	return map[string]any{"schemaVersion": 1, "status": status, "items": plan.Items, "removed": removed}
}

func printResetPlan(w io.Writer, t resetText, plan cleanreset.Plan) {
	if len(plan.Items) == 0 {
		fmt.Fprintln(w, t.nothing)
		return
	}
	fmt.Fprintln(w, t.title)
	for _, i := range plan.Items {
		fmt.Fprintf(w, "  - %s\n    %s\n", t.kinds[i.Kind], i.Path)
		if len(i.Contents) > 0 {
			fmt.Fprintln(w, "    "+strings.Join(i.Contents, ", "))
		}
	}
	if plan.HasSavedKeys() {
		fmt.Fprintln(w, t.keys)
	}
	fmt.Fprintln(w, t.kept)
	fmt.Fprintln(w, "  - "+t.tools)
	fmt.Fprintln(w, "  - "+t.programs)
	if runtime.GOOS == "darwin" {
		fmt.Fprintln(w, "  - "+t.loginItem)
	}
	if plan.OtherCache != "" {
		fmt.Fprintln(w, "  - "+t.otherCache+plan.OtherCache)
	}
}

// macAppRunning looks for the Mac app among the processes. Only macOS has the app; process names
// are compared and nothing about them is printed or kept.
func macAppRunning() (bool, error) {
	if runtime.GOOS != "darwin" {
		return false, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd, err := toolcli.Command(ctx, "/bin/ps", "-x", "-o", "comm=")
	if err != nil {
		return false, err
	}
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := toolcli.Run(cmd); err != nil {
		return false, err
	}
	return listsMacApp(out.String()), nil
}

// listsMacApp: a line is an executable's full path, which may contain spaces. Only the program's
// name is compared: the app is ModelPlan wherever it is installed, and the CLI is modelplan.
func listsMacApp(processes string) bool {
	for _, line := range strings.Split(processes, "\n") {
		switch path.Base(strings.TrimSpace(line)) {
		case "ModelPlan", "ModelPlanCommunity": // the second is the name from before the rename; both write the same settings
			return true
		}
	}
	return false
}

// clearMacDefaults names the domain by its file's full path, so a redirected home can never reach
// the real user's preferences.
func clearMacDefaults(plist string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd, err := toolcli.Command(ctx, "/usr/bin/defaults", "delete", strings.TrimSuffix(plist, ".plist"))
	if err != nil {
		return err
	}
	return toolcli.Run(cmd)
}
