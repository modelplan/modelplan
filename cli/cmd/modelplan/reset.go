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
	// The reset neither reads nor removes the Mac app's Keychain items.
	keychain, macNothing, macDone, macIncomplete    string
	appOpen, prompt, unchanged, howTo, done, failed string
	kinds                                           map[cleanreset.Kind]string
}

var resetTexts = map[string]resetText{
	"en": {
		title:   "A reset removes ModelPlan's own settings, permissions and history on this computer. It cannot be undone.\nIt removes:",
		nothing: "Nothing to remove: this profile is already in its first-run state.",
		keys:    "This includes ModelPlan's own file of the API keys you pasted (reader-keys-v1.json).", kept: "It keeps:",
		keychain: "keys pasted in the app stay in the macOS Keychain. This command does not remove them or look for them there. " +
			"To remove them after the reset, open the signed ModelPlan app, go to Subscriptions, open the API key entry of GLM Coding Plan (z.ai) and of OpenCode Go, and choose Remove where it says that the Keychain holds a ModelPlan key.",
		macNothing:    "No ModelPlan files to remove in this profile. This may still not be a complete reset:",
		macDone:       "ModelPlan's files listed above are removed. ModelPlan had no record of a key in the Keychain, but one can be there without a record, so this may not be a complete reset:",
		macIncomplete: "The reset is not complete. ModelPlan's files listed above are removed, but its key file named a key that the app holds, or could not be read:",
		tools:         "your other tools' files and sign-ins, including a ModelPlan status line or hook set in them",
		programs:      "the ModelPlan programs and plugins themselves",
		loginItem:     "the login item and the notification permission (change them in System Settings)",
		otherCache:    "the data folder that MODELPLAN_CACHE does not select: ",
		appOpen:       "Quit the ModelPlan app first: while it is open it would write its settings back. Nothing was removed.",
		prompt:        "Type " + resetWord + " to remove all of this: ", unchanged: "Nothing was removed.",
		howTo: "Nothing was removed. To remove all of this, run: modelplan reset --confirm",
		done:  "Reset done. ModelPlan starts as on its first run.", failed: "Reset incomplete; run it again. Not removed:",
		kinds: map[cleanreset.Kind]string{
			cleanreset.Settings: "Settings: permissions, connections, declared plans, plugin choices", cleanreset.LocalData: "Local data: usage history, readings, file of pasted keys, downloaded publication",
			cleanreset.NodeSetting: "Codex plugin's Node setting", cleanreset.ClaudePlugin: "Claude Code plugin's notices", cleanreset.CodexPlugin: "Codex plugin's notices",
			cleanreset.AppSettings: "Mac app: settings and notification records", cleanreset.AppLogs: "Mac app: logs", cleanreset.AppCache: "Mac app: cache", cleanreset.AppDefaults: "Mac app: window and menu-bar positions",
		},
	},
	"zh": {
		title:   "重置会删除 ModelPlan 自己在这台电脑上的设置、授权和记录，无法撤销。\n将删除：",
		nothing: "没有可删除的内容：当前已是首次运行的状态。",
		keys:    "其中包括 ModelPlan 保存你所粘贴 API 密钥的文件（reader-keys-v1.json）。", kept: "将保留：",
		keychain: "在应用中粘贴的密钥会留在 macOS 钥匙串中。此命令不会删除它们，也不会在钥匙串中查找。" +
			"要移除它们：重置后打开已签名的 ModelPlan 应用，进入“订阅”，分别打开 GLM 编程套餐（z.ai）和 OpenCode Go 的 API 密钥输入；如果提示钥匙串里有 ModelPlan 保存的密钥，选择“移除”。",
		macNothing:    "当前配置中没有可删除的 ModelPlan 文件。但这仍可能不是完整的重置：",
		macDone:       "以上列出的 ModelPlan 文件已删除。ModelPlan 没有钥匙串密钥的记录，但没有记录时也可能存在密钥，所以这可能不是完整的重置：",
		macIncomplete: "重置不完整。以上列出的 ModelPlan 文件已删除，但密钥文件记录了由应用保管的密钥，或无法读取：",
		tools:         "其他工具的文件和登录，包括在其中设置的 ModelPlan 状态栏或钩子",
		programs:      "ModelPlan 程序和插件本身",
		loginItem:     "登录项和通知权限（请在“系统设置”中更改）",
		otherCache:    "MODELPLAN_CACHE 没有选中的数据文件夹：",
		appOpen:       "请先退出 ModelPlan 应用：应用打开时会把设置写回来。没有删除任何内容。",
		prompt:        "输入 " + resetWord + " 删除以上全部内容：", unchanged: "没有删除任何内容。",
		howTo: "没有删除任何内容。要删除以上全部内容，请运行：modelplan reset --confirm",
		done:  "重置完成。ModelPlan 将像首次运行一样启动。", failed: "重置未完成，请再运行一次。未能删除：",
		kinds: map[cleanreset.Kind]string{
			cleanreset.Settings: "设置：授权、连接、声明的套餐、插件选择", cleanreset.LocalData: "本机数据：用量记录、读数、粘贴密钥的文件、已下载的发布数据",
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
	// Only macOS has the app, and so its Keychain items (service ai.modelplan.reader-keys). The command
	// does not look for them, so on macOS they may always be there and no reset is called complete.
	// Where the engine's own key file names one, the reset ends as incomplete (keychainKept).
	resetKeychain = runtime.GOOS == "darwin"
)

// The signed app replaces itself with the bundled helper after removing its Keychain items.
// This step reports only file removal. The file can still contain the old Keychain records.
func appResetFiles(args []string, stdout, stderr io.Writer) int {
	if len(args) != 1 || (args[0] != "--confirm" && args[0] != "--preview") {
		fmt.Fprintln(stderr, "usage: modelplan app-reset-files --preview | --confirm / 用法：modelplan app-reset-files --preview | --confirm")
		return exitUsage
	}
	plan, err := cleanreset.New()
	if err != nil {
		fmt.Fprintln(stderr, "Could not plan the file reset. / 无法生成文件重置计划。", err)
		return exitErr
	}
	if args[0] == "--preview" {
		for _, item := range plan.Items {
			fmt.Fprintln(stdout, item.Path)
		}
		printAppRetainedCache(stdout, plan)
		return 0
	}
	if running, err := resetAppRunning(); running || err != nil {
		fmt.Fprintln(stderr, "File reset stopped. Quit ModelPlan and retry. / 文件重置已停止。请退出 ModelPlan 后重试。")
		return exitBusy
	}
	if len(plan.Items) == 0 {
		fmt.Fprintln(stdout, "No ModelPlan files to remove. / 没有可删除的 ModelPlan 文件。")
		printAppRetainedCache(stdout, plan)
		return 0
	}
	if _, err := plan.Apply(resetClearDefaults); err != nil {
		fmt.Fprintln(stderr, "File reset incomplete. / 文件重置未完成。", err)
		return exitErr
	}
	fmt.Fprintln(stdout, "ModelPlan files removed. / 已删除 ModelPlan 文件。")
	printAppRetainedCache(stdout, plan)
	return 0
}

func printAppRetainedCache(w io.Writer, plan cleanreset.Plan) {
	if plan.OtherCache != "" {
		fmt.Fprintln(w, "Default cache stays here / 默认缓存保留在这里："+plan.OtherCache)
	}
}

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
	recorded := keychainKept(plan)
	if !c.json {
		printResetPlan(stdout, t, plan, recorded)
	}
	if len(plan.Items) == 0 {
		if c.json {
			status := "first_run"
			if resetKeychain {
				status = "no_files"
			}
			return printJSON(stdout, resetReport(plan, status, nil, recorded))
		}
		return 0
	}
	interactive := !*confirm && !c.json && resetInteractive(stdin)
	if !*confirm && !interactive {
		if c.json {
			return printJSON(stdout, resetReport(plan, "preview", nil, recorded))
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
	// The record goes with the files, so this is the last moment to read it.
	recorded = recorded || keychainKept(plan)
	removed, err := plan.Apply(resetClearDefaults)
	if err != nil {
		if c.json {
			_ = printJSON(stdout, resetReport(plan, "incomplete", removed, recorded))
		}
		fmt.Fprintln(stderr, t.failed)
		fmt.Fprintln(stderr, err)
		if resetKeychain || recorded {
			fmt.Fprintln(stderr, t.keychain)
		}
		return exitErr
	}
	status, done, code := "done", t.done, 0
	if recorded {
		status, done, code = "incomplete_keychain_keys", t.macIncomplete+"\n"+t.keychain, exitErr
	} else if resetKeychain {
		status, done = "files_removed", t.macDone+"\n"+t.keychain
	}
	if c.json {
		if failed := printJSON(stdout, resetReport(plan, status, removed, recorded)); failed != 0 {
			return failed
		}
		return code
	}
	fmt.Fprintln(stdout, done)
	return code
}

// keychainKept: the engine's record names a pasted key that the Mac app holds, so the reset cannot be
// complete. On macOS a record that cannot be read counts too: it may name one, and it is about to go.
func keychainKept(plan cleanreset.Plan) bool {
	record := plan.KeychainRecord()
	return record == cleanreset.KeychainRecorded || resetKeychain && record == cleanreset.KeychainUnreadable
}

func resetReport(plan cleanreset.Plan, status string, removed []string, recorded bool) map[string]any {
	if removed == nil {
		removed = []string{}
	}
	return map[string]any{"schemaVersion": 1, "status": status, "items": plan.Items, "removed": removed, "keychainKeysMayRemain": resetKeychain || recorded}
}

func printResetPlan(w io.Writer, t resetText, plan cleanreset.Plan, recorded bool) {
	if len(plan.Items) == 0 {
		if resetKeychain {
			fmt.Fprintln(w, t.macNothing)
			fmt.Fprintln(w, t.keychain)
			return
		}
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
	if resetKeychain || recorded {
		fmt.Fprintln(w, t.keychain)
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
