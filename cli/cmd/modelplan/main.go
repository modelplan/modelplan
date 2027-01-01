// Command modelplan is the ModelPlan thin client: a read-only view of the verified
// public publication, cached locally and shared with the Claude Code mods and Codex plugin.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/appserver"
	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/connections"
	"github.com/modelplan/modelplan/cli/internal/consent"
	"github.com/modelplan/modelplan/cli/internal/detach"
	"github.com/modelplan/modelplan/cli/internal/detect"
	"github.com/modelplan/modelplan/cli/internal/diagnostics"
	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/history"
	"github.com/modelplan/modelplan/cli/internal/localusage"
	"github.com/modelplan/modelplan/cli/internal/netproxy"
	"github.com/modelplan/modelplan/cli/internal/profile"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/quota"
	"github.com/modelplan/modelplan/cli/internal/qwenusage"
	"github.com/modelplan/modelplan/cli/internal/render"
	"github.com/modelplan/modelplan/cli/internal/snapshot"
	"github.com/modelplan/modelplan/cli/internal/speed"
	"github.com/modelplan/modelplan/cli/internal/store"
)

var version = "0.1.0-dev"

const (
	exitErr    = 1
	exitUsage  = 2
	exitNoData = 3
	exitBusy   = 75

	staleAfter      = 6 * time.Hour  // status line starts a background sync
	alarmAfter      = 48 * time.Hour // 数据过期 annunciator
	backgroundEvery = 10 * time.Minute
	firstSyncWait   = 3500 * time.Millisecond // hook timeouts are 5 s
	hookSaveBudget  = 4300 * time.Millisecond // leave time to record an error before the host timeout
)

const usage = `modelplan — ModelPlan thin client (read-only, anonymous)

  modelplan lineup [--dev anthropic]   WHICH ENGINE: a developer's models at ★ recommended effort
  modelplan plan [--dev anthropic]     decision view, with connected-plan time rates
  modelplan windows [--provider X]     public billing windows (cache only; --plan ID --model NAME)
  modelplan effort [model]             one model's effort ladder (default: Claude Code's current model),
                                       with your own measured speed per effort when there is some
  modelplan models [--dev openai]      models with ★ effort, ability and cost
  modelplan publication --json         verified public models, lineups and speed tiers; no personal data
  modelplan agent-quota --json         agent-facing quota facts from the app engine
  modelplan quota                      your own usage windows: this machine's logs, and Codex's own
                                       account reading (--refresh-account asks it and your saved logins now;
                                       each at most every 5 min; MODELPLAN_CODEX_ACCOUNT=off skips Codex)
  modelplan detect [--json]            presence-only tool detection; no credentials or network
  modelplan consent --json             read shared consent and bilingual consent text
  modelplan consent grant --json       atomically apply a per-scope JSON request from stdin
  modelplan consent init --json        establish the store epoch before mutation
  modelplan consent cleanup --json     retry interrupted scoped erasure
  modelplan consent reset confirmed --json
                                       confirmed recovery with a new epoch; grants must be given again
  modelplan connect <provider> [--backend native|codexbar] [--region …] [--key-env NAME]
  modelplan connect --detected [--privacy automatic|passive] [--json]
                                       preview or confirm the pre-checked detected-tool list once
  modelplan connect <tool> --browser-session
                                       separate advanced consent; browser Safe Storage and cookie cache explained
  modelplan disconnect <tool|--all>    revoke consent and delete that tool's cached readings
  modelplan connections [status|refresh]
                                       which reader serves each other plan (connections.json):
                                       native readers ask the vendor with an API key from an
                                       environment variable (zai: Z_AI_API_KEY, opencodego:
                                       OPENCODE_API_KEY; cursor: read-only editor sign-in; kimi: KIMI_CODE_API_KEY, --region china|international;
                                       minimax: MINIMAX_CODING_API_KEY, --region international|china;
                                       deepseek: DEEPSEEK_API_KEY (API balance);
                                       kiro asks kiro-cli); the key is never
                                       stored. Providers without one stay on CodexBar
  modelplan codexbar [status|enable <provider…>|disable [provider…]|fetch|refresh]
                                       other plans through CodexBar's CLI (copilot, cursor, zai, kiro,
                                       opencodego): off until enabled; CodexBar keeps the sign-ins,
                                       this client fetches its pinned release and reads its JSON
  modelplan advise [--source codex]    what to do about them now: step up before a reset, step down,
                                       switch back after it, peak hours, cards, public resets
                                       (--hook claude-code|codex: prompt hook; hints shown to the
                                       user once, a task-start brief for the model per thread)
  modelplan desktop                    the personal snapshot for the desktop app (JSON): sessions,
                                       quota, advice, measured speed and a year of tokens per day
                                       (docs/personal-snapshot.md; --read-only writes, refreshes
                                       and starts nothing)
  modelplan project-labels [status|on|off]
                                       name projects by their folder in the snapshot's project
                                       ranking: on by default, the names stay on this machine;
                                       off keeps only opaque references and deletes the stored names
  modelplan qwen-usage --export PATH  optional aggregated Qwen JSON export (local only)
  modelplan usage <gemini|qwen> [enable|disable|status]
                                       opt-in local Gemini/Qwen tokens/model/history (no account quota);
                                       MODELPLAN_GEMINI_HOME selects its local data root
  modelplan history                    how much of each window you used and under which model and
                                       effort, and your measured speed (output tok/s, first token,
                                       turn time and tokens) per configuration, recorded on this
                                       machine only from log timestamps and token counts
                                       (MODELPLAN_HISTORY=off stops both, and the tokens per day)
  modelplan history --effort-suggestion dismiss|off|on
                                       control local weekly effort suggestions (default off; never changes settings)
  modelplan history --import [--days N]
                                       read older Claude Code and Codex logs on this machine (timestamps, model,
                                       effort and token counts only; never prompts, replies, paths or ids) into
                                       imported.json, marked as imported; needs each tool's history consent
  modelplan history --remove-imported
                                       delete exactly the imported history
  modelplan history --repair-dry-run   count saved OpenCode and ZCode rows that can be verified
  modelplan history --repair-usage     report the same counts, then correct verified saved usage
  modelplan declare <planId> [generation] [--region ID]
                                       record which plan pays for another vendor's model (GLM through
                                       Z.ai in Claude Code) in ~/.config/modelplan/local.json, so
                                       advice follows how it counts usage (--remove takes it out)
  modelplan statusline                 one line for Claude Code / other status bars (cache only;
                                       --preview renders a sample without recording it)
  modelplan sync [--force]             refresh the local cache from the verified publication
  modelplan doctor                     show base URL, cache and publication state
  modelplan doctor shapes [--tool T] [--out DIR] [--yes]  debug: structure-only samples of reader inputs, folder + zip
  modelplan doctor readers [--refresh] sanitised native-reader verification; cache only by default
  modelplan doctor usage [--json] [--show-ids]  check admitted local usage readers (30 days; offline)
  modelplan doctor models              model ids recorded locally that the catalog does not list yet
  modelplan doctor --share             sanitised cache source/status report; no readers or network
  modelplan diagnostics --share        copy-safe versions, enabled scopes and recent error codes
  modelplan reset [--confirm]          name every setting, permission, history and cache file ModelPlan keeps here, then
                                       remove them after you confirm; other tools' files stay, and
                                       keys pasted in the app stay in the macOS Keychain
  modelplan update                     explicitly update a standalone/Skill copy from the verified publication pin
  modelplan plugin install claude-code|codex
                                       install through the host CLI; otherwise print its commands
  modelplan version

Common flags: --json  --lang zh|en  --offline  --no-color  --base URL
Env: MODELPLAN_BASE, MODELPLAN_CACHE, MODELPLAN_LANG, NO_COLOR,
     MODELPLAN_READERS=passive|off (restrict shared reader permissions),
     MODELPLAN_EFFORT_SUGGESTION=on (opt in to local weekly effort suggestions; default off),
     MODELPLAN_TASK_BRIEF=off (no task-start brief), MODELPLAN_HISTORY=off (no quota history, speed measurement or tokens per day), MODELPLAN_CODEX_ACCOUNT=off (no Codex account reading),
     MODELPLAN_CODEXBAR=off or a path (no CodexBar, or the CodexBar CLI to run),
     MODELPLAN_PROFILE_ROOT=<absolute dir> (keep all ModelPlan config and cache under dir: a fresh profile)
`

type common struct {
	json, offline, noColor bool
	lang, base             string
}

func flags(name string, c *common) *flag.FlagSet {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.BoolVar(&c.json, "json", false, "machine-readable output")
	fs.BoolVar(&c.offline, "offline", false, "never touch the network")
	fs.BoolVar(&c.noColor, "no-color", false, "disable ANSI colour")
	fs.StringVar(&c.lang, "lang", defaultLang(), "zh or en")
	fs.StringVar(&c.base, "base", env("MODELPLAN_BASE", publication.DefaultBase), "publication base URL")
	return fs
}

// printStaticFlagUsage prints flag names and compiled descriptions only. Values,
// including environment-derived defaults and rejected arguments, never appear.
func printStaticFlagUsage(w io.Writer, fs *flag.FlagSet) {
	fmt.Fprintln(w, "Options:")
	fs.VisitAll(func(f *flag.Flag) {
		_, description := flag.UnquoteUsage(f)
		fmt.Fprintf(w, "  --%s: %s\n", f.Name, description)
	})
}

const diagnosticsUsage = "usage: modelplan diagnostics --share [--app-version VERSION] [--blackbox PREVIEW_ID]\n" +
	"       modelplan diagnostics blackbox on|off|status|preview\n"

func diagnosticsCmd(args []string, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("diagnostics", flag.ContinueOnError)
	fs.SetOutput(io.Discard) // flag errors can contain untrusted argument values
	share := fs.Bool("share", false, "")
	appVersion := fs.String("app-version", "", "")
	blackBox := fs.String("blackbox", "", "") // a preview id from "diagnostics blackbox preview"
	fs.Bool("json", false, "")                // output is always JSON
	if err := fs.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			fmt.Fprint(stdout, diagnosticsUsage)
			return 0
		}
		fmt.Fprint(stderr, diagnosticsUsage)
		return exitUsage
	}
	if !*share || fs.NArg() != 0 {
		if fs.NArg() > 0 && fs.Arg(0) == "blackbox" && !*share {
			return blackboxCmd(fs.Args()[1:], stdout, stderr)
		}
		fmt.Fprint(stderr, diagnosticsUsage)
		return exitUsage
	}
	st, err := store.Locate()
	if err != nil {
		fmt.Fprintln(stderr, "diagnostics: cache_unavailable")
		return exitErr
	}
	feedback := diagnostics.CollectFeedback(st.Dir, version, *appVersion, time.Now())
	if *blackBox != "" {
		b, err := blackbox.Previewed(st.Dir, *blackBox, time.Now())
		if err != nil {
			fmt.Fprintln(stderr, "diagnostics: blackbox_preview_unavailable (run: modelplan diagnostics blackbox preview)")
			return exitErr
		}
		feedback.BlackBox = b
	}
	return printJSON(stdout, feedback)
}

func env(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

func main() {
	netproxy.Install()
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

// startDetached runs this binary again in the background; tests replace it.
var startDetached = detach.Start

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	// A fresh-profile root that is not absolute is refused before any store is touched.
	if err := profile.Check(); err != nil {
		fmt.Fprintln(stderr, err)
		return exitUsage
	}
	// A private copy of OpenCode's database left by a process that exited before its cleanup (macrevb-1388-9).
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
		fmt.Fprint(stdout, usage)
		return 0
	}
	cmd, rest := args[0], args[1:]
	switch cmd {
	case "app-server":
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
		return appServerCmd(rest, stdin, stdout, stderr)
	case "diagnostics":
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
		return diagnosticsCmd(rest, stdout, stderr)
	case "reset": // before any store is opened: opening one would create it again
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
		return resetCmd(rest, stdin, stdout, stderr)
	}
	if cmd == "app-reset-files" && resetKeychain {
		return appResetFiles(rest, stdout, stderr)
	}
	var c common
	fs := flags(cmd, &c)
	fs.SetOutput(io.Discard)
	provider := fs.String("provider", "", "windows: published provider id")
	planFlag := fs.String("plan", "", "windows: published plan id")
	dev := fs.String("dev", "", "developer id, e.g. anthropic, openai, zhipuai")
	force := fs.Bool("force", false, "sync: ignore the 10-minute check interval")
	background := fs.Bool("background", false, "sync: detach and return immediately")
	quiet := fs.Bool("quiet", false, "sync: print nothing on success")
	scheduled := fs.Bool("scheduled", false, "sync/connections/quota --refresh-account: scheduled background refresh")
	harness := fs.String("harness", "claude-code", "statusline: which harness feeds stdin")
	modelFlag := fs.String("model", "", "statusline: model id when stdin has none")
	effortFlag := fs.String("effort", "", "statusline: current effort when the harness knows it")
	recordOnly := fs.Bool("record-only", false, "statusline: record Claude Code usage windows and print nothing")
	preview := fs.Bool("preview", false, "statusline: render the input without recording it (a sample)")
	source := fs.String("source", "", "advise: only claude-code, codex or user events")
	hook := fs.String("hook", "", "advise: run as a harness hook (claude-code); print only hints not shown before")
	addSystem := fs.String("add-system", "", "advise --hook: a message for the user to show with the hints (a plugin's setup notice)")
	addContext := fs.String("add-context", "", "advise --hook: context for the model to hand over with the hints")
	refreshAccount := fs.Bool("refresh-account", false, "quota: ask now for Codex's account windows and reset credits, and the saved-login readings")
	remove := fs.Bool("remove", false, "declare: take the plan out of local.json")
	backend := fs.String("backend", "native", "connect: native (this client's own reader) or codexbar")
	region := fs.String("region", "", "connect: the provider's region (zai: global or bigmodel-cn)")
	profile := fs.String("profile", "", "connect zai: explicit local source (claude-code); no credential read during connect")
	keyEnv := fs.String("key-env", "", "connect: the environment variable that holds the API key")
	detected := fs.Bool("detected", false, "connect: choose detected tools with one consent confirmation")
	privacy := fs.String("privacy", "", "connect --detected: automatic or passive")
	browserSession := fs.Bool("browser-session", false, "connect: separately consent to one advanced browser-session provider")
	all := fs.Bool("all", false, "disconnect: revoke all tools and delete readings")
	qwenExport := fs.String("export", "", "qwen-usage: optional Qwen JSON export file or directory")
	effortSuggestion := fs.String("effort-suggestion", "", "history: dismiss for one week, off, or on (local only)")
	importHistory := fs.Bool("import", false, "history: import older Claude Code and Codex usage (metadata only) from this machine's logs")
	importDays := fs.Int("days", 0, "history --import: how many days back (7, 30 or 90; default 30, at most 371)")
	importFirstRun := fs.Bool("first-run", false, "history --import: only if the first-run import has not run yet")
	removeImported := fs.Bool("remove-imported", false, "history: delete the imported history")
	repairDryRun := fs.Bool("repair-dry-run", false, "history: report usage repair counts without changing saved history")
	repairUsage := fs.Bool("repair-usage", false, "history: report and apply verified usage repairs")
	readOnly := fs.Bool("read-only", false, "desktop: read what is on disk without writing, refreshing or starting anything")
	withHistory := fs.Bool("history", false, "desktop: include the 7/30-day performance history and rankings in the snapshot")
	showIDs := fs.Bool("show-ids", false, "doctor usage: explicitly show unpublished model IDs")
	refreshReaders := fs.Bool("refresh", false, "doctor readers: explicitly refresh admitted readers within request budgets")
	share := fs.Bool("share", false, "doctor: print a sanitised share report")
	shapeTool := fs.String("tool", "", "doctor shapes: tool to sample (codex, claude, gemini, grok, antigravity, kiro, opencode, zcode, or all)")
	shapeYes := fs.Bool("yes", false, "doctor shapes: answer yes to every per-file prompt (scripted runs)")
	shapeOut := fs.String("out", "", "doctor shapes: empty output directory (default: a new folder on the Desktop)")
	if err := fs.Parse(reorder(rest)); err != nil {
		if !errors.Is(err, flag.ErrHelp) {
			fmt.Fprintln(stderr, "invalid command flags")
		}
		printStaticFlagUsage(stderr, fs)
		return exitUsage
	}
	if c.offline {
		var action string
		switch {
		case cmd == "quota" && *refreshAccount:
			action = "quota --refresh-account"
		case cmd == "sync" && *background:
			action = "sync --background"
		case cmd == "sync":
			action = "sync"
		case cmd == "codexbar" && fs.Arg(0) == "fetch":
			action = "codexbar fetch"
		}
		if action != "" {
			fmt.Fprintf(stderr, "%s cannot be used with --offline.\n", action)
			return exitUsage
		}
	}
	// Offline commands can still record observations. Classify the actual
	// operation before opening the cache or erasing identity evidence.
	readOnlyCommand := false
	switch cmd {
	case "agent-quota", "detect", "doctor", "qwen-usage", "version", "windows":
		readOnlyCommand = true
	case "desktop":
		readOnlyCommand = *readOnly
	case "consent":
		readOnlyCommand = fs.NArg() == 0
	case "connect":
		readOnlyCommand = c.json
	case "connections", "codexbar", "project-labels":
		readOnlyCommand = fs.NArg() == 0 || fs.Arg(0) == "status" ||
			cmd == "connections" && fs.Arg(0) == "refresh" && c.offline
	case "usage":
		readOnlyCommand = fs.Arg(1) != "enable" && fs.Arg(1) != "disable"
	case "statusline":
		readOnlyCommand = *preview
	case "publication", "quota", "models", "lineup", "plan", "effort":
		readOnlyCommand = c.offline
	}
	if !readOnlyCommand && cmd != "history" {
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
	}
	if cmd == "lineup" || cmd == "plan" {
		if fs.NArg() > 1 || fs.NArg() == 1 && *dev != "" && !strings.EqualFold(*dev, fs.Arg(0)) {
			fmt.Fprintln(stderr, "usage: modelplan "+cmd+" [developer-id | --dev ID]")
			return exitUsage
		}
		if fs.NArg() == 1 {
			*dev = fs.Arg(0)
		}
		*dev = strings.ToLower(*dev)
	}
	if cmd == "windows" {
		if fs.NArg() != 0 {
			fmt.Fprintln(stderr, "usage: modelplan windows [--provider X] [--plan ID] [--model NAME] [--region REGION] [--json]")
			return exitUsage
		}
		c.offline = true
	}
	if cmd == "doctor" && fs.NArg() > 0 && fs.Arg(0) == "usage" {
		if fs.NArg() != 1 || *share || *refreshReaders {
			fmt.Fprintln(stderr, "usage: modelplan doctor usage [--json] [--show-ids]")
			return exitUsage
		}
		return doctorUsage(stdout, stderr, c, *showIDs)
	}
	if cmd == "doctor" {
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
	}
	if *showIDs {
		fmt.Fprintln(stderr, "--show-ids requires doctor usage")
		return exitUsage
	}
	if cmd == "doctor" && fs.NArg() > 0 && fs.Arg(0) == "shapes" {
		if fs.NArg() != 1 || *share || *refreshReaders {
			fmt.Fprintln(stderr, "usage: modelplan doctor shapes [--tool NAME|all] [--out DIR] [--yes]")
			return exitUsage
		}
		return doctorShapes(stdin, stdout, stderr, *shapeTool, *shapeOut, *shapeYes)
	}
	if cmd == "doctor" && fs.NArg() > 0 && fs.Arg(0) == "readers" {
		if fs.NArg() != 1 || *share || (c.offline && *refreshReaders) {
			fmt.Fprintln(stderr, "usage: modelplan doctor readers [--json] [--refresh] [--lang en|zh]; --refresh cannot be offline")
			return exitUsage
		}
		return doctorReaders(stdout, stderr, c, *refreshReaders)
	}
	if cmd == "doctor" && fs.NArg() > 0 && fs.Arg(0) == "models" {
		if fs.NArg() != 1 || *share || *refreshReaders {
			fmt.Fprintln(stderr, "usage: modelplan doctor models [--json] [--lang en|zh]")
			return exitUsage
		}
		return doctorModels(stdout, stderr, c)
	}
	if *refreshReaders {
		fmt.Fprintln(stderr, "--refresh requires doctor readers")
		return exitUsage
	}
	if *share {
		if cmd != "doctor" || fs.NArg() != 0 {
			fmt.Fprintln(stderr, "usage: modelplan doctor --share [--json]")
			return exitUsage
		}
		st, err := store.Locate()
		if err != nil {
			fmt.Fprintln(stderr, "doctor --share: cache location unavailable / 无法定位缓存")
			return exitErr
		}
		return printJSON(stdout, diagnostics.Collect(st.Dir, version))
	}
	if cmd == "update" {
		return updateCmd(fs.Args(), stdout, stderr, c)
	}
	if cmd == "plugin" {
		return pluginCmd(fs.Args(), stdin, stdout, stderr, c)
	}

	if cmd == "publication" && (!c.json || fs.NArg() != 0) {
		fmt.Fprintln(stderr, "usage: modelplan publication --json [--offline]")
		return exitUsage
	}
	if cmd == "consent" && !c.json {
		fmt.Fprintln(stderr, "usage: modelplan consent [grant] --json")
		return exitUsage
	}

	if *effortSuggestion != "" && (cmd != "history" || (*effortSuggestion != "dismiss" && *effortSuggestion != "off" && *effortSuggestion != "on")) {
		fmt.Fprintln(stderr, "usage: modelplan history --effort-suggestion dismiss|off|on")
		return exitUsage
	}

	if (*importHistory || *removeImported || *importFirstRun || *importDays != 0) && (cmd != "history" || *importHistory == *removeImported || (*removeImported && (*importFirstRun || *importDays != 0)) || (!*importHistory && (*importFirstRun || *importDays != 0)) || *importDays < 0) {
		fmt.Fprintln(stderr, "usage: modelplan history --import [--days N] [--first-run] | modelplan history --remove-imported")
		return exitUsage
	}

	if *repairDryRun || *repairUsage {
		if cmd != "history" || fs.NArg() != 0 || *repairDryRun == *repairUsage || *importHistory || *removeImported || *effortSuggestion != "" {
			fmt.Fprintln(stderr, "usage: modelplan history --repair-dry-run | --repair-usage")
			return exitUsage
		}
		return historyRepairCmd(stdout, stderr, *repairUsage)
	}
	if cmd == "history" {
		detect.RemoveStaleOpenCodeDBCopies(time.Now())
	}
	open := store.Open
	if readOnlyCommand || cmd == "consent" || cmd == "connect" || cmd == "disconnect" {
		open = store.Locate // creates nothing
	}
	st, err := open()
	if err != nil {
		fmt.Fprintln(stderr, "cache:", err)
		return exitErr
	}
	if !readOnlyCommand && quota.IdentityOff() {
		if err := quota.EraseCodexHolds(st.Dir); err != nil && !errors.Is(err, speed.ErrCodexHoldsUnreadable) {
			fmt.Fprintln(stderr, err)
			return exitErr
		}
	}
	if cmd == "detect" {
		return detectCmd(fs.Args(), stdout, stderr, st, c)
	}
	if cmd == "consent" {
		return consentCmd(fs.Args(), stdin, stdout, st, c)
	}
	if cmd == "connect" && *detected {
		if fs.NArg() != 0 || *browserSession {
			fmt.Fprintln(stderr, "usage: modelplan connect --detected [--json] [--privacy automatic|passive]")
			return exitUsage
		}
		return connectDetected(stdin, stdout, stderr, st, c, *privacy)
	}
	if cmd == "connect" {
		return connectProvider(fs.Args(), stdin, stdout, stderr, st, c, *backend, *region, *keyEnv, *privacy, *profile, *browserSession)
	}
	if cmd == "disconnect" {
		return disconnectTools(fs.Args(), *all, stdout, stderr, st, c)
	}
	client, err := publication.New(c.base, st, version)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return exitUsage
	}
	style := render.Style{Color: !c.noColor && os.Getenv("NO_COLOR") == "" && (isTTY(stdout) || cmd == "statusline"), T: render.ZH}
	if c.lang == "en" {
		style.T = render.EN
	}

	switch cmd {
	case "version":
		fmt.Fprintln(stdout, "modelplan", version)
		return 0

	case "sync":
		if *background {
			if err := startDetached("sync", "--quiet", "--base", c.base); err != nil {
				fmt.Fprintln(stderr, err)
				return exitErr
			}
			return 0
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
		defer cancel()
		client.NoCheckDelay = !*scheduled
		res, err := client.Sync(ctx, *force)
		if errors.Is(err, store.ErrBusy) {
			if !*quiet {
				fmt.Fprintln(stderr, err)
			}
			return exitBusy
		}
		if err != nil {
			fmt.Fprintln(stderr, "sync:", publication.Explain(err, c.lang))
			return exitErr
		}
		if !*quiet {
			switch {
			case res.Switched:
				fmt.Fprintln(stdout, "verified publication", res.PublicationID)
			case res.Skipped:
				fmt.Fprintln(stdout, "up to date (checked recently):", res.PublicationID)
			default:
				fmt.Fprintln(stdout, "up to date:", res.PublicationID)
			}
		}
		return 0

	case "agent-quota":
		return agentQuotaCmd(stdout)

	case "quota":
		if !*quiet {
			detectedHint(st, stderr, c)
		}
		var refreshed *quota.AccountRefresh
		if *refreshAccount {
			refreshed = &quota.AccountRefresh{Source: "codex", Status: "not_allowed"}
			if consent.Allowed("codex", consent.Runtime) {
				home, _ := os.UserHomeDir()
				ctx := context.Background()
				if *scheduled {
					ctx = quota.WithScheduledRefresh(ctx) // #3001: a paused Codex stays paused
				}
				refreshed = quota.RefreshAccountNowDiscover(ctx, st.Dir, home, time.Now())
				if *quiet {
					return 0
				}
				if refreshed.Status == "failed" {
					fmt.Fprintln(stderr, "codex account:", refreshed.Reason)
				}
			}
		} else if !c.offline {
			refreshAccountLater(st)
		}
		if !c.offline {
			// #3166: --refresh-account from a person or their agent asks the saved logins now, not
			// only at their next rhythm; hooks and the app pass --quiet and keep the schedule.
			if *refreshAccount && !*quiet {
				refreshSavedLogins(st)
			}
			refreshNativeLater(st)
		}
		r := quota.ReadPermitted(quotaPaths(st), time.Now())
		r.Refresh = refreshed
		if c.json {
			return printJSON(stdout, r)
		}
		style.Quota(stdout, r)
		return 0

	case "advise":
		if *hook != "" {
			return adviseHook(stdin, stdout, style, st, client, c, *hook, *addSystem, *addContext)
		}
		if !c.offline {
			refreshAccountLater(st)
			refreshNativeLater(st)
		}
		d, _, _ := publication.Load(st)
		now := time.Now()
		type advice struct {
			state  *advise.State
			fence  consent.Fence
			json   map[string]any
			events []advise.Event
		}
		claimed := map[string]bool{}
		view := stableOutputBeforeCheck(func(admission consent.Admission, final bool) advice {
			state := advise.Load(st.Dir) // again on every run: a discarded one leaves no mark
			report := quota.ReadPermitted(quota.ProductionPathsWithAdmission(st.Dir, version, admission), now)
			if !final {
				observeQuotaHistory(st, report, now)
				observeCodexSpeed(st, now)
				observeAgents(st, now)
			}
			es := filterSource(advise.Derive(advise.Input{Report: report, Digest: d, State: state, Now: now}), *source)
			if !c.json {
				es = claimPaceWarningsOnce(st.Dir, es, now, claimed)
			}
			view := advice{state: state, events: es, fence: admission.Fence()}
			if c.json {
				for i := range es {
					es[i].Text = map[string]string{"zh": render.Style{T: render.ZH}.AdviceLine(es[i]), "en": render.Style{T: render.EN}.AdviceLine(es[i])}
				}
				view.json = map[string]any{"schemaVersion": 1, "evaluatedAt": now.UTC(), "events": nonNil(es)}
			}
			return view
		}, func(view advice) {
			if c.json {
				// A withdrawal during contention must discard this output too.
				_ = waitForAdviceSave(view.state, st.Dir)
			}
		})
		if c.json {
			code := printJSON(stdout, view.json)
			saveJSONAdviceState(view.state, st.Dir, now, view.fence)
			return code
		}
		state, es := view.state, view.events
		style.Advice(stdout, es)
		for _, e := range es {
			if advise.IsPaceWarning(e.Type) {
				state.MarkSeen([]advise.Event{e}, now)
			}
		}
		saveAdviceState(state, st.Dir, now)
		return 0

	case "qwen-usage":
		return qwenUsageCmd(stdout, c, *qwenExport)
	case "usage":
		return usageCmd(fs.Args(), stdout, stderr, c)

	case "history":
		if *importHistory || *removeImported {
			return historyImportCmd(stdout, stderr, st, c, *importHistory, *importDays, *importFirstRun)
		}
		if *effortSuggestion != "" {
			if err := history.SetEffortSuggestion(st.Dir, *effortSuggestion, time.Now()); err != nil {
				fmt.Fprintln(stderr, err)
				return exitErr
			}
			if c.json {
				return printJSON(stdout, map[string]string{"effortSuggestion": *effortSuggestion})
			}
			if c.lang == "en" {
				fmt.Fprintln(stdout, "Local effort suggestion preference:", *effortSuggestion)
			} else {
				fmt.Fprintln(stdout, "本机档位建议设置：", *effortSuggestion)
			}
			return 0
		}
		now := time.Now()
		observeCodexSpeed(st, now)
		observeAgents(st, now)
		var d *digest.Digest
		if !c.json {
			d, _, _ = publication.Load(st)
		}
		view := readHistoryView(st, d, now)
		if c.json {
			return printJSON(stdout, map[string]any{"schemaVersion": 1, "recording": !history.Off(), "file": history.Path(st.Dir), "cycles": nonNilCycles(view.ledger.Cycles),
				"measured": view.measured, "measuredFile": speed.Path(st.Dir),
				"note": "Recorded on this machine only, never uploaded: per usage window, the use at its last reading and the points each harness configuration spent (points before the first reading are not attributed); per configuration, the measured output rate, time to first token and turn time and tokens, from the harness logs' timestamps and token counts only."})
		}
		style.History(stdout, view.ledger, d, history.Path(st.Dir), now)
		// Claimed here, where the accepted view is printed: a discarded read must not use up the week.
		if v := history.ClaimEffortSuggestion(st.Dir, view.suggestion, now); v != nil {
			if c.lang == "en" {
				fmt.Fprintln(stdout, "\nDefault effort suggestion (local only)")
			} else {
				fmt.Fprintln(stdout, "\n默认档位建议（仅本机）")
			}
			fmt.Fprintln(stdout, style.EffortSuggestionLine(v))
		}
		fmt.Fprintln(stdout)
		style.Measured(stdout, view.measured, d, true)
		return 0

	case "desktop":
		return desktopCmd(stdout, st, c, *readOnly, *withHistory)

	case "statusline":
		if *recordOnly {
			stdout = io.Discard
		}
		return statusline(stdin, stdout, style, st, c, *harness, *modelFlag, *effortFlag, *preview)

	case "project-labels":
		return projectLabelsCmd(fs.Args(), stdout, stderr, st, c)

	case "connect", "disconnect", "connections":
		return connectCmd(cmd, fs.Args(), stdout, stderr, st, c, *quiet, *scheduled, *backend, *region, *keyEnv)

	case "codexbar":
		return codexbarCmd(fs.Args(), stdout, stderr, st, c, *quiet)

	case "declare":
		return declareCmd(fs.Args(), stdout, stderr, st, c, *remove, *region)

	case "doctor":
		s, _ := st.State()
		d, _, lerr := publication.Load(st)
		s.LastError = store.CleanLastError(s.LastError)
		out := map[string]any{"version": version, "base": publication.DisplayBase(c.base), "cache": st.Dir, "state": doctorState(s), "proxy": netproxy.Default.Status()}
		if s.LastError != "" {
			out["syncReason"] = publication.Reason(s.LastError, c.lang)
		}
		if d != nil {
			out["source"], out["release"], out["models"], out["units"] = d.Source, d.Release, len(d.Models), d.Units
		}
		if lerr != nil {
			out["load"] = lerr.Error()
		}
		return printJSON(stdout, out)
	}

	d, s, code := load(client, st, c, stderr)
	if d == nil {
		return code
	}
	switch cmd {
	case "publication":
		return printJSON(stdout, d.Publication())
	case "windows":
		if calendar, _, err := publication.LoadWindows(st); err == nil {
			d = calendar
		}
		now := time.Now()
		groups := advise.Windows(d, advise.WindowFilter{Provider: *provider, Plan: *planFlag, Model: *modelFlag, Region: *region}, now)
		refused := publication.CalendarRefusalText(d.CalendarRefusal, c.lang)
		if c.json {
			out := map[string]any{"schemaVersion": 1, "publicationId": d.PublicationID, "evaluatedAt": now.UTC(), "horizon": d.MultiplierHorizon, "groups": groups}
			if refused != "" {
				out["calendarRefusal"] = map[string]string{"reason": d.CalendarRefusal, "message": refused}
			}
			return printJSON(stdout, out)
		}
		if refused != "" {
			fmt.Fprintln(stdout, refused)
		}
		style.Windows(stdout, groups)
	case "lineup", "plan":
		devs := []string{*dev}
		if *dev == "" {
			devs = []string{"anthropic", "openai"}
		}
		now := time.Now()
		var models []*digest.Model
		for _, v := range devs {
			models = append(models, d.Developer(v)...)
		}
		report := quota.Report{Accounts: quota.DeclaredPlans(quotaPaths(st).LocalFile, now)}
		billing := advise.Billing(d, report, models, now)
		if c.json {
			out := map[string]any{"billingContext": billing, "billingNote": "Context only: base API reference cost × time rate; the user decides. See modelplan windows.", "evaluatedAt": now.UTC(), "publicationId": d.PublicationID, "units": d.Units, "lineups": map[string]*digest.PublishedLineup{}}
			for _, v := range devs {
				out["lineups"].(map[string]*digest.PublishedLineup)[v] = d.PublishedLineup(v)
			}
			return printJSON(stdout, out)
		}
		for i, v := range devs {
			if i > 0 {
				fmt.Fprintln(stdout)
			}
			if err := style.Lineup(stdout, d, v, billing); err != nil {
				fmt.Fprintln(stderr, err)
				return exitErr
			}
		}
		if len(billing) == 0 {
			style.BillingFootnote(stdout)
		} else {
			style.BillingHint(stdout, billing)
		}
	case "effort":
		view := readEffortView(st, d, strings.Join(fs.Args(), " "), *harness, time.Now())
		if view.query == "" {
			fmt.Fprintln(stderr, "usage: modelplan effort <model id or name>")
			return exitUsage
		}
		m, measured := view.model, view.measured
		if m == nil {
			fmt.Fprintf(stderr, "%s: %s\n", style.T.NotListed, view.query)
			return exitErr
		}
		tiers := d.SpeedTiers(m.ID, "")
		if c.json {
			return printJSON(stdout, struct {
				*digest.Model
				SpeedTiers []digest.ModelTier `json:"speedTiers,omitempty"`
				Measured   []speed.Stat       `json:"measured"`
			}{m, tiers, measured})
		}
		style.Effort(stdout, m)
		style.Speed(stdout, tiers)
		if len(measured) > 0 {
			fmt.Fprintln(stdout)
			style.Measured(stdout, measured, d, true)
		}
	case "models":
		var ms []digest.Model
		for _, m := range d.Models {
			if *dev == "" || strings.EqualFold(m.DeveloperID, *dev) {
				ms = append(ms, m)
			}
		}
		if c.json {
			return printJSON(stdout, ms)
		}
		for _, m := range ms {
			r := m.Rec()
			a, x := "—", "—"
			if r != nil && r.Ability != nil {
				a = fmt.Sprintf("%.1f", *r.Ability)
			}
			if r != nil && r.Cost != nil {
				x = fmt.Sprintf("%.3g", *r.Cost)
			}
			label := "—"
			if r != nil {
				label = "★" + r.Label
			}
			fmt.Fprintf(stdout, "%-34s %-10s %-8s %6s  %s\n", m.ID, m.DeveloperID, label, a, x)
		}
	default:
		fmt.Fprint(stderr, usage)
		return exitUsage
	}
	if time.Since(s.CheckedAt) > alarmAfter {
		fmt.Fprintln(stderr, style.T.Stale, s.CheckedAt.Format(time.RFC3339))
	}
	return 0
}

// load refreshes when allowed (at most every 10 minutes) and always falls back to the last verified cache.
func load(client *publication.Client, st *store.Store, c common, stderr io.Writer) (*digest.Digest, store.State, int) {
	if !c.offline {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		client.NoCheckDelay = true
		_, err := client.Sync(ctx, false)
		cancel()
		if err != nil && !errors.Is(err, store.ErrBusy) {
			fmt.Fprintln(stderr, "sync:", publication.Explain(err, c.lang), "(using cached data)")
		}
	}
	d, s, err := publication.Load(st)
	if err != nil {
		fmt.Fprintln(stderr, err)
		return nil, s, exitNoData
	}
	return d, s, 0
}

// statuslineLockWait bounds how long a status line waits for the reader lock.
var statuslineLockWait = 400 * time.Millisecond

// statusline is cache-only: it may start a detached sync but never waits on the network.
// For Claude Code it also records the usage windows the harness passes on stdin, so the
// Skill and `modelplan quota` can read them later.
func statusline(stdin io.Reader, stdout io.Writer, style render.Style, st *store.Store, c common, harness, modelID, effort string, preview bool) int {
	// Claude Code passes the terminal width; without it the full form is used.
	if cols, err := strconv.Atoi(os.Getenv("COLUMNS")); err == nil && cols > 0 && cols < render.StatuslineWide {
		style.Narrow = true
	}
	var in quota.StatuslineInput
	if f, ok := stdin.(*os.File); !ok || !isTTY(f) {
		b, _ := io.ReadAll(io.LimitReader(stdin, 1<<16))
		_ = json.Unmarshal(b, &in)
	}
	if modelID == "" {
		modelID = in.Model.ID
	}
	if effort == "" && in.Effort != nil {
		effort = in.Effort.Level
	}
	if preview {
		return statuslineInput(in, stdout, style, st, c, harness, modelID, effort, true)
	}
	// Another session's status line or a hook may hold the lock for a moment; wait briefly
	// rather than drop this session's reading (each session keeps its own in the snapshot).
	ctx, cancel := context.WithTimeout(context.Background(), statuslineLockWait)
	unlock, err := consent.ReaderLockContext(ctx)
	cancel()
	if err != nil {
		return 0
	}
	defer unlock()
	state, err := consent.Load(consent.Path())
	if err != nil {
		return 0
	}
	code := 0
	if err := consent.Publish(state.Fence(), func() error {
		code = statuslineInput(in, stdout, style, st, c, harness, modelID, effort, false)
		return nil
	}); err != nil {
		return 0
	}
	return code
}

func statuslineInput(in quota.StatuslineInput, stdout io.Writer, style render.Style, st *store.Store, c common, harness, modelID, effort string, preview bool) int {
	now := time.Now()
	style.QuotaRed, style.QuotaYellow = statuslineThresholds()
	var acct *quota.Account
	if harness == "codex" && !preview {
		acct = quota.CodexStatusAccount(st.Dir, now)
	}
	if harness == "claude-code" && (preview || consent.Allowed("claude", consent.Local)) {
		// A custom endpoint (GLM through Z.ai) decides which model an id means and which plan pays.
		in.Endpoint, in.RanOn = digest.Endpoint(os.Getenv("ANTHROPIC_BASE_URL")), quota.ClaudeProcessEndpoint()
		if !preview && consent.Allowed("claude", consent.Local) {
			_ = quota.RecordClaudeCode(st.Dir, in, now)
		}
		a := in.Account(now)
		if !preview && consent.Allowed("claude", consent.Local) {
			quota.AttachRecent(st.Dir, &a)
			// PRIV-09: statusline() runs this inside consent.Publish under the reader lock, with the fence
			// it loaded after taking that lock. The Allowed check above is therefore the current admission,
			// and a Forget can neither commit (consent lock) nor run its cleanup (reader lock) until this
			// write is done. Do not wrap it in LocalWrite: that takes the reader lock again and the write
			// is dropped as busy (macrevb-1583-1).
			_ = history.Observe(st.Dir, quota.Report{Accounts: []quota.Account{a}}, now)
			_ = speed.ObserveClaude(st.Dir, in.TranscriptPath, true, speed.Ingest{Labels: projectLabels(), Subscription: quota.ClaudeSubscription(st.Dir), Endpoint: quota.ClaudeReadEndpoint(st.Dir, in.TranscriptPath)}, now)
		}
		quota.Evaluate(&a, now)
		acct = &a
	}
	d, s, err := publication.Load(st)
	if harness != "codex" && !preview && !c.offline && scheduledPublicationSyncDue(st, d, s, c.base, now) {
		_ = startDetached("sync", "--quiet", "--scheduled", "--base", c.base)
	}
	tail := ""
	if in.FastMode != nil && *in.FastMode {
		tail += " ⚡fast"
	}
	hint := ""
	if acct != nil && harness == "claude-code" {
		// Explicit status-line flags also identify the current configuration for
		// personal advice; do not substitute the publication's recommended effort.
		if modelID != "" {
			acct.Harness.Model = modelID
		}
		if effort != "" {
			acct.Harness.Effort = effort
		}
		var report quota.Report
		report, acct = linkedReport(st, d, *acct, now)
		if style.QuotaSegment(acct, "") != "" {
			hint = statuslineHint(style, st, d, report, now, !preview && stdout != io.Discard)
		}
	}
	q := style.QuotaSegment(acct, hint)
	if q != "" {
		tail += " │ " + q
	}
	if err != nil {
		fmt.Fprintln(stdout, style.Statusline(nil, nil, "", false, "", q != "")+" · "+style.T.Syncing+tail)
		return 0
	}
	m := d.MatchAt(harness, in.Endpoint, modelID, in.Model.DisplayName)
	raw := in.Model.DisplayName
	if raw == "" {
		raw = modelID
	}
	fmt.Fprintln(stdout, style.Statusline(d, m, effort, time.Since(s.CheckedAt) > alarmAfter, raw, q != "")+tail)
	return 0
}

// linkedReport: what the status line advises on. Usually the session alone; a session on another
// vendor's model (GLM through Z.ai) also needs the declared plan and that vendor's reading, and
// its quota segment shows that plan's windows.
func linkedReport(st *store.Store, d *digest.Digest, acct quota.Account, now time.Time) (quota.Report, *quota.Account) {
	r := quota.Report{Accounts: []quota.Account{acct}}
	if d == nil || acct.Harness == nil {
		return r, &acct
	}
	if m := d.MatchAt("claude-code", acct.Harness.Endpoint, acct.Harness.Model); m == nil || !m.ViaEndpoint("claude-code") {
		return r, &acct
	}
	p := quotaPaths(st)
	p.CodexHome = ""
	full := quota.ReadPermitted(p, now)
	for _, a := range full.Accounts {
		if a.Source != "claude-code" {
			r.Accounts = append(r.Accounts, a)
		}
	}
	eff, _ := advise.Link(&acct, r, d)
	return r, &eff
}

// statuslineHint: the most urgent Claude Code advice as a few characters ("↑High ×1.37",
// "↺★Med", "→Opus 5.5 ★Med ×0.52"). It remembers advised windows so the switch-back hint appears
// after the reset, for 90 minutes from when it first shows, and a better model for a week.
func statuslineHint(style render.Style, st *store.Store, d *digest.Digest, report quota.Report, now time.Time, save bool) string {
	state := advise.Load(st.Dir)
	es := advise.Derive(advise.Input{Report: report, Digest: d, State: state, Now: now})
	hint := ""
	personalAllowed := true
	paceByWindow := map[string][]advise.Event{}
	if save {
		for _, e := range es {
			if e.Source == "claude-code" && advise.IsPaceWarning(e.Type) && e.InStatusLine(now) {
				group := advise.PaceGroup(e.Key)
				paceByWindow[group] = append(paceByWindow[group], e)
			}
		}
	}
	for _, e := range es {
		if e.Source != "claude-code" {
			continue
		}
		inStatusLine := e.InStatusLine(now)
		if e.Type == advise.WindowExhausted || e.Type == advise.WindowTight || inStatusLine {
			personalAllowed = false
		}
		if !inStatusLine {
			continue
		}
		short := style.AdviceShort(e)
		if short == "" {
			continue
		}
		if save && advise.IsPaceWarning(e.Type) {
			// Eligible kinds in this window share one line. Leave the other windows
			// available for the next status line or hook.
			group := advise.PaceGroup(e.Key)
			claimed := claimPaceWarnings(st.Dir, paceByWindow[group], now)
			delete(paceByWindow, group)
			if len(claimed) == 0 {
				continue
			}
			e = claimed[0]
			short = style.AdviceShort(e)
		}
		if save {
			state.NoteShown(e, now)
		}
		hint = short
		break
	}
	if save {
		saveAdviceState(state, st.Dir, now)
		if hint == "" && personalAllowed {
			hint = defaultEffortHint(style, st, d, report, now)
		}
	}
	return hint
}

// defaultEffortHint is user-only and cache-only. It matches the current weekly
// pool and explicit harness configuration, so another subscription's history or
// another model's past default cannot supply the status-line hint.
// An unknown plan label matches only other unknown labels.
func defaultEffortHint(style render.Style, st *store.Store, d *digest.Digest, report quota.Report, now time.Time) string {
	if history.Off() || d == nil {
		return ""
	}
	for _, a := range report.Accounts {
		if a.Source != "claude-code" || a.Harness == nil || a.Harness.Endpoint != "" {
			continue
		}
		for _, w := range a.Windows {
			if w.Kind != "weekly" {
				continue
			}
			var cycles []history.Cycle
			for _, c := range history.Load(st.Dir).Cycles {
				if c.Source == a.Source && c.Plan == a.Plan && c.Limit == w.Limit && c.Kind == "weekly" && c.Done(now) &&
					(w.WindowMinutes == 0 || c.WindowMinutes == 0 || c.WindowMinutes == w.WindowMinutes) {
					cycles = append(cycles, c)
				}
			}
			current := history.Share{Model: a.Harness.Model, Effort: a.Harness.Effort,
				Fast: a.Harness.IsFast()}
			v := history.SuggestDefaultEffort(cycles, current, d, now)
			if v = history.ClaimEffortSuggestion(st.Dir, v, now); v != nil {
				return style.EffortSuggestionShort(v)
			}
		}
	}
	return ""
}

// adviseHook is a UserPromptSubmit hook for Claude Code or Codex (both accept the same
// output). What the user decides on (quota hints, once per event; the question which plan pays
// for another vendor's model) is shown to the user as the hook's systemMessage and never reaches
// the model. The model gets the task-start brief, a ladder for a new model, and one factual
// notice per low quota window and one surplus line per reason per thread. A plugin may pass its setup notice so the
// hook prints one object. It never fails the prompt and never waits on the network.
func adviseHook(stdin io.Reader, stdout io.Writer, style render.Style, st *store.Store, client *publication.Client, c common, harness, system, notice string) int {
	return adviseHookAt(stdin, stdout, style, st, client, c, harness, system, notice, time.Now())
}

func adviseHookAt(stdin io.Reader, stdout io.Writer, style render.Style, st *store.Store, client *publication.Client, c common, harness, system, notice string, now time.Time) int {
	deadline := time.Now().Add(hookSaveBudget)
	b, _ := io.ReadAll(io.LimitReader(stdin, 1<<20))
	if harness != "claude-code" && harness != "codex" {
		return 0
	}
	// Hook input names the prompting thread; nothing else is decoded from it.
	var in struct {
		SessionID      string `json:"session_id"`
		Model          string `json:"model"`
		TranscriptPath string `json:"transcript_path"` // Claude Code: read for local speed measurement; also this session's key in the ledgers
		Event          string `json:"hook_event_name"`
		Source         string `json:"source"`   // SessionStart: startup | resume | clear | compact
		AgentID        string `json:"agent_id"` // set inside a subagent
		ToolInput      struct {
			Model string `json:"model"`
		} `json:"tool_input"`
	}
	_ = json.Unmarshal(b, &in)
	switch in.Event {
	case "SessionStart":
		return sessionStartHook(stdout, style, st, harness, in.SessionID, in.Model, in.Source, now)
	case "PreToolUse":
		return spendHook(stdout, style, st, harness, in.SessionID, in.Model, in.AgentID, in.ToolInput.Model, now, deadline)
	}
	// Without the status line nothing else keeps the publication fresh for Claude Code. With no
	// publication at all (just installed) the first prompt waits briefly for one, so it gets the
	// brief. Further checks run in the background when due.
	d, s, _ := publication.Load(st)
	if !c.offline && scheduledPublicationSyncDue(st, d, s, c.base, now) {
		if d == nil {
			ctx, cancel := context.WithTimeout(context.Background(), firstSyncWait)
			client.NoCheckDelay = true
			_, _ = client.Sync(ctx, false)
			cancel()
			d, s, _ = publication.Load(st)
			if d == nil && !time.Now().Before(publication.StateFor(s, c.base).NextCheckAt) {
				_ = startDetached("sync", "--quiet", "--scheduled", "--base", c.base)
			}
		} else {
			_ = startDetached("sync", "--quiet", "--scheduled", "--base", c.base)
		}
	}
	if !c.offline {
		refreshNativeLater(st)
		if harness == "claude-code" {
			refreshCodexBarLater(st, now)
		} else {
			refreshAccountLater(st) // the prompt uses the cached reading; the next one gets a fresher one
		}
	}
	type reply struct {
		state *advise.State
		line  []byte
	}
	claimed := map[string]bool{}
	view := stableOutput(func(admission consent.Admission, final bool) reply {
		state := advise.Load(st.Dir) // again on every run: a discarded one leaves no mark
		paths := quota.ProductionPathsWithAdmission(st.Dir, version, admission)
		if harness == "claude-code" {
			paths.CodexHome = "" // Codex advice belongs to Codex; skip scanning its logs on every prompt
			if in.SessionID != "" {
				paths.ClaudeSession = in.SessionID
			}
		} else if in.SessionID != "" {
			paths.CodexThread = in.SessionID
		}
		var es []advise.Event
		report := quota.ReadPermitted(paths, now)
		if !final {
			observeQuotaHistory(st, report, now)
		}
		switch {
		case final: // every reader is off: nothing to record
		case harness == "claude-code":
			if consent.Allowed("claude", consent.Local) {
				_ = consent.LocalWrite("claude", func() error {
					return speed.ObserveClaude(st.Dir, in.TranscriptPath, false, speed.Ingest{Labels: projectLabels(), Subscription: quota.ClaudeSubscription(st.Dir), Endpoint: quota.ClaudeReadEndpoint(st.Dir, in.TranscriptPath)}, now)
				})
			}
		default:
			observeCodexSpeed(st, now)
			observeAgents(st, now)
		}
		for _, e := range advise.Derive(advise.Input{Report: report, Digest: d, State: state, Now: now}) {
			if e.Source == harness || (harness == "claude-code" && e.Source == "user") {
				es = append(es, e)
			}
		}
		// The user's configuration marks must not hide a fact from a new thread.
		events := es
		// Configuration advice once per model and effort, in whichever thread; account news once.
		for i := range es {
			es[i].Key = advise.ConfigKey(es[i])
		}
		es = state.Unseen(es)
		es = claimPaceWarningsOnce(st.Dir, es, now, claimed)
		var parts, shown []string
		if system != "" {
			shown = append(shown, system)
		}
		if notice != "" {
			parts = append(parts, notice)
		}
		// A session on another vendor's model with no declared plan: tell the user once per model.
		if harness == "claude-code" && d != nil {
			for i := range report.Accounts {
				a := &report.Accounts[i]
				if a.Source != harness || a.Harness == nil || a.Harness.Attribution == "recent-thread" {
					continue
				}
				if m, plans := advise.Undeclared(a, report, d); m != nil && state.Once("declare|"+m.ID, now) {
					self, _ := os.Executable()
					shown = append(shown, declareNotice(m, plans, a.Harness.Endpoint, codexbarCommand(self), style.T == render.EN))
				}
			}
		}
		if len(es) > 0 {
			shown = append(shown, style.AdviceNotice(es))
			state.MarkSeen(es, now)
		}
		// The first prompt of a thread gets the task-start brief: the model judges the task, the
		// publication supplies the options.
		if in.SessionID != "" && os.Getenv("MODELPLAN_TASK_BRIEF") != "off" {
			acct := threadAccount(report, harness, in.Model)
			model := ""
			if acct.Harness != nil {
				model = acct.Harness.Model
			}
			if brief := advise.TaskStart(acct, report, d, now); brief != nil {
				switch state.BriefDue(in.SessionID, model, now) {
				case advise.BriefFull:
					parts = append(parts, render.TaskBrief(brief))
				case advise.BriefSwitch:
					if l := render.TaskBriefUpdate(brief); l != "" {
						parts = append(parts, l)
					}
				}
			}
			endpoint := ""
			if acct.Harness != nil {
				endpoint = acct.Harness.Endpoint
			}
			facts := nameTopSession(st, harness, in.TranscriptPath, endpoint, state.QuotaNotices(in.SessionID, acct, now), now, deadline)
			parts = append(parts, style.PromptNotices(facts)...)
			if n := state.SurplusNotice(in.SessionID, acct, events, now, false); n != nil {
				parts = append(parts, style.AgentSurplus(*n))
			}
		}
		// Personal default-effort suggestions stay in text history and the status
		// line. Hooks must neither expose them to plugins nor consume their notice.
		var line []byte
		if len(parts) > 0 || len(shown) > 0 {
			out := map[string]any{}
			if len(shown) > 0 {
				out["systemMessage"] = strings.Join(shown, "\n")
			}
			if len(parts) > 0 {
				out["hookSpecificOutput"] = map[string]any{"hookEventName": "UserPromptSubmit", "additionalContext": strings.Join(parts, "\n\n")}
			}
			line, _ = json.Marshal(out)
		}
		return reply{state, line}
	})
	if view.line != nil {
		fmt.Fprintln(stdout, string(view.line))
	}
	saveAdviceStateUntil(view.state, st.Dir, now, deadline)
	return 0
}

// topSessionReserve is what naming the top session leaves of the hook's budget for the output
// and the state save.
const topSessionReserve = time.Second

// nameTopSession adds to each pace notice which session used the most of its window, from the
// ledgers the current consent admits. It opens no log. When they cannot tell, or not in time, the
// notices stay as they are.
func nameTopSession(st *store.Store, harness, transcript, endpoint string, ns []advise.QuotaNotice, now, deadline time.Time) []advise.QuotaNotice {
	due := false
	for _, n := range ns {
		due = due || !n.Began.IsZero()
	}
	wait := time.Until(deadline) - topSessionReserve
	if !due || wait <= 0 || endpoint != "" { // another endpoint's window is not the signed-in account's
		return ns
	}
	named := make(chan []advise.QuotaNotice, 1)
	go func() {
		subscription := quota.ClaudeSubscription(st.Dir)
		if harness == "codex" {
			subscription = quota.CodexSubscription(st.Dir, now)
		}
		out := append([]advise.QuotaNotice(nil), ns...)
		admission := consent.Capture()
		for i, n := range out {
			if n.Began.IsZero() {
				continue
			}
			top, ok := speed.TopSessionSince(st.Dir, harness, transcript, subscription, n.Began, admission, now)
			switch {
			case !ok:
			case top.This:
				out[i].Most = advise.MostThis
			default:
				out[i].Most, out[i].MostFirstAt = advise.MostOther, top.FirstAt
			}
		}
		if consent.Capture().Fence() != admission.Fence() {
			out = ns // the permission changed while reading
		}
		named <- out
	}()
	select {
	case out := <-named:
		return out
	case <-time.After(wait):
		return ns
	}
}

// threadAccount is the prompting thread's account with only that thread's model and effort.
// Without a reading yet (a first thread, an API-key login, no status line) the quota and the
// current model are unknown.
func threadAccount(report quota.Report, harness, model string) *quota.Account {
	acct := &quota.Account{Source: harness, Headroom: "unknown"}
	for i := range report.Accounts {
		if report.Accounts[i].Source == harness {
			acct = &report.Accounts[i]
		}
	}
	switch {
	case model != "" && (acct.Harness == nil || acct.Harness.Model != model):
		// The hook names the thread's model (Codex); its effort is known only from that thread's log.
		x := *acct
		x.Harness = &quota.Harness{Model: model}
		acct = &x
	case harness == "claude-code" && acct.Harness != nil && acct.Harness.Attribution != "current-thread":
		// The status line's model and effort are another session's (or of unknown session).
		x := *acct
		x.Harness = nil
		acct = &x
	}
	return acct
}

// sessionStartHook: after Claude Code or Codex compacted or resumed a thread, the model gets
// back the quota facts that thread was sent, when they still hold. Nothing else
// is sent, refreshed or marked; the next prompt carries on as usual.
func sessionStartHook(stdout io.Writer, style render.Style, st *store.Store, harness, session, model, source string, now time.Time) int {
	if session == "" || os.Getenv("MODELPLAN_TASK_BRIEF") == "off" {
		return 0
	}
	lines := stableOutput(func(admission consent.Admission, _ bool) []string {
		paths := quota.ProductionPathsWithAdmission(st.Dir, version, admission)
		if harness == "claude-code" {
			paths.CodexHome, paths.ClaudeSession = "", session
		} else {
			paths.CodexThread = session
		}
		report := quota.ReadPermitted(paths, now)
		if harness == "claude-code" {
			model = "" // as on a prompt: the status line's reading for this session, not the start's default
		}
		acct := threadAccount(report, harness, model)
		// A fresh session start says nothing.
		var lines []string
		if source == "compact" || source == "resume" {
			state := advise.Load(st.Dir)
			for _, n := range state.QuotaResend(session, acct, now) {
				lines = append(lines, style.QuotaNotice(n))
			}
			d, _, _ := publication.Load(st)
			events := advise.Derive(advise.Input{Report: report, Digest: d, State: state, Now: now})
			if n := state.SurplusNotice(session, acct, events, now, true); n != nil {
				lines = append(lines, style.AgentSurplus(*n))
			}
		}
		return lines
	})
	if len(lines) == 0 {
		return 0
	}
	b, _ := json.Marshal(map[string]any{"hookSpecificOutput": map[string]any{"hookEventName": "SessionStart", "additionalContext": strings.Join(lines, "\n")}})
	fmt.Fprintln(stdout, string(b))
	return 0
}

// spendHook is a PreToolUse hook on the tools that spawn subagents (Claude Code's Agent and
// Workflow, Codex's spawn_agent). When a window of the main thread will not last to its
// reset it tells the user and the model the same facts, nothing added. Notices share the
// prompt's rule and marks and are capped per thread; in Claude Code a pace notice in force is
// stated once per cycle here even when a prompt told it. A subagent's own
// spawns say nothing. It reads cached readings only: no network, no refresh, and it never
// blocks or changes the tool call.
func spendHook(stdout io.Writer, style render.Style, st *store.Store, harness, session, model, agentID, spawnModel string, now, deadline time.Time) int {
	if session == "" || agentID != "" || os.Getenv("MODELPLAN_TASK_BRIEF") == "off" {
		return 0
	}
	var told *quota.Account
	var owed []advise.QuotaNotice
	ns := stableOutput(func(admission consent.Admission, _ bool) []advise.QuotaNotice {
		paths := quota.ProductionPathsWithAdmission(st.Dir, version, admission)
		if harness == "claude-code" {
			paths.CodexHome = "" // as on a prompt; Codex is read only when a warning is due
			paths.ClaudeSession = session
			model = "" // as on a prompt: the status line's reading for this session
		} else {
			// A Codex subagent is a thread of its own and its hook input names no agent: its log does.
			// Only that log tells a subagent from the user's own thread, so with Codex local history
			// refused (or readers off), up front or found mid-lookup, the hook says nothing at all
			// (audit G1.4, macrevb-1408-3).
			if quota.ClassifyCodexThread(paths.CodexHome, session) != quota.CodexThreadUser {
				return nil
			}
			paths.CodexThread = session
		}
		report := quota.ReadPermitted(paths, now)
		acct := threadAccount(report, harness, model)
		if told != nil {
			// The discarded run already marked these as told. They still hold only when the account
			// reads the same without what was withdrawn.
			if !reflect.DeepEqual(acct, told) {
				return nil
			}
			return owed
		}
		ns := advise.ClaimSpendNotices(st.Dir, session, acct, now, time.Until(deadline))
		if len(ns) > 0 {
			told, owed = acct, ns
		}
		return ns
	})
	if len(ns) == 0 {
		return 0
	}
	line := style.SpendNotice(ns)
	b, _ := json.Marshal(map[string]any{
		"systemMessage":      line,
		"hookSpecificOutput": map[string]any{"hookEventName": "PreToolUse", "additionalContext": line},
	})
	fmt.Fprintln(stdout, string(b))
	return 0
}

// refreshAccountLater asks Codex for the account reading (and CodexBar for the enabled
// providers) in the background when the cached one is due, so hooks and the plugin never wait.
func refreshAccountLater(st *store.Store) {
	now := time.Now()
	if consent.Allowed("codex", consent.Runtime) && quota.AccountDue(st.Dir, now) {
		_ = startDetached("quota", "--refresh-account", "--quiet", "--scheduled")
	}
	refreshCodexBarLater(st, now)
}

// refreshCodexBarLater runs CodexBar in the background for the enabled providers when the cached
// reading is due (both hooks, quota and advise), so nothing waits for it.
func refreshCodexBarLater(st *store.Store, now time.Time) {
	p := quotaPaths(st)
	if len(quota.CodexBarActive(p)) == 0 {
		return
	}
	switch {
	case quota.CodexBarFetchDue(st.Dir, now):
		_ = startDetached("codexbar", "fetch", "--quiet") // refreshes once fetched
	case quota.CodexBarDue(p, now):
		_ = startDetached("codexbar", "refresh", "--quiet")
	}
}

// claimPaceWarnings keeps the user pace notices this caller newly claimed. The hook
// and status line share a claim, so either can show the first notice for the cycle.
func claimPaceWarnings(cache string, events []advise.Event, now time.Time) []advise.Event {
	return claimPaceWarningsOnce(cache, events, now, map[string]bool{})
}

// claimPaceWarningsOnce is claimPaceWarnings for an output that may be built twice (stableOutput):
// held carries the claims of the discarded build, which are still owed to this output.
func claimPaceWarningsOnce(cache string, events []advise.Event, now time.Time, held map[string]bool) []advise.Event {
	for key := range paceClaims(cache, events, now) {
		held[key] = true
	}
	keep := maps.Clone(held)
	out := make([]advise.Event, 0, len(events))
	for _, event := range events {
		if advise.IsPaceWarning(event.Type) {
			if !keep[event.Key] {
				continue
			}
			delete(keep, event.Key)
		}
		out = append(out, event)
	}
	return out
}

// paceClaims returns the keys of the pace events this call may show: the first newly claimed
// event per tool and window cycle. A busy or unwritable claim state shows nothing.
func paceClaims(cache string, events []advise.Event, now time.Time) map[string]bool {
	var keys []string
	var resets []time.Time
	type candidate struct {
		index  int
		weekly bool
	}
	candidates := map[string]candidate{}
	groups := map[string]bool{}
	for _, event := range events {
		if !advise.IsPaceWarning(event.Type) || event.At == nil {
			continue
		}
		group := advise.PaceGroup(event.Key)
		if groups[group] {
			continue
		}
		groups[group] = true
		weekly := event.Window == "weekly"
		candidates[event.Key] = candidate{index: len(keys), weekly: weekly}
		keys, resets = append(keys, event.Key), append(resets, *event.At)
		if weekly {
			// Both keys are reserved atomically. Either may already exist from an older CLI.
			keys, resets = append(keys, advise.OtherWeeklyPaceKey(event.Key)), append(resets, *event.At)
		}
	}
	keep := map[string]bool{}
	if len(keys) == 0 {
		return keep
	}
	claimed := history.ClaimPaceWarnings(cache, keys, resets, now)
	for key, c := range candidates {
		if claimed[c.index] && (!c.weekly || claimed[c.index+1]) {
			keep[key] = true
		}
	}
	return keep
}

func filterSource(es []advise.Event, source string) []advise.Event {
	if source == "" {
		return es
	}
	var out []advise.Event
	for _, e := range es {
		if e.Source == source {
			out = append(out, e)
		}
	}
	return out
}

// desktopCmd prints the personal snapshot (docs/personal-snapshot.md) for the desktop app: one
// call gives it the sessions, quota, advice and measured speed. Like the hooks it refreshes the
// Codex account reading, native readers, CodexBar and the publication in the background when due, records the quota
// history and Codex speed, and arms switch-back; it marks nothing as told, which the app does
// for its own notifications.
func desktopCmd(stdout io.Writer, st *store.Store, c common, readOnly, withHistory bool) int {
	now := time.Now()
	d, ps, _ := publication.Load(st)
	if !c.offline && !readOnly {
		refreshAccountLater(st)
		refreshNativeLater(st)
		if scheduledPublicationSyncDue(st, d, ps, c.base, now) {
			_ = startDetached("sync", "--quiet", "--scheduled", "--base", c.base)
		}
	}
	result := consent.BuildStable(func(admission consent.Admission) snapshot.Snapshot {
		paths := quota.ProductionPathsWithAdmission(st.Dir, version, admission)
		report := quota.ReadPermitted(paths, now)
		if !readOnly {
			observeQuotaHistory(st, report, now)
			observeCodexSpeed(st, now)
			observeAgents(st, now)
			observeLiveSessions(st, paths, report, now)
		}
		state := advise.Load(st.Dir)
		es := advise.Derive(advise.Input{Report: report, Digest: d, State: state, Now: now})
		if !readOnly {
			saveAdviceState(state, st.Dir, now)
		}
		ledger := speed.Load(st.Dir)
		perf, ok := speed.LoadPerf(st.Dir)
		long, longOK := speed.LoadLong(st.Dir)
		ledger, perf, long = speed.LegacyAdmitted(ledger, perf, long, admission)
		if quota.IdentityOff() {
			// Rankings and live sessions also carry references from earlier runs.
			// Suppress them in this snapshot without changing the saved ledger.
			for i := range perf.Sessions {
				perf.Sessions[i].SubscriptionRef = ""
				perf.Sessions[i].Held = nil
			}
			for i := range perf.Live {
				perf.Live[i].SubscriptionRef = ""
			}
		}
		pace, paceOK := history.LoadPace(st.Dir)
		home, _ := os.UserHomeDir()
		localUsageFor := func(tool string) localusage.Report {
			status, read := localusage.GeminiStatus, localusage.ReadGemini
			if tool == "qwen" {
				status, read = localusage.QwenStatus, localusage.ReadQwen
			}
			if admission.Allows(tool, consent.Local) {
				return read(home, now)
			}
			r := status(home, now)
			r.Status, r.Enabled, r.Reason = "off", false, "reader-consent-or-privacy"
			return r
		}
		localUsage := localUsageFor("gemini")
		qwenLocal := localUsageFor("qwen")
		var qwenExport *qwenusage.Report
		if path := qwenusage.Configured(); path != "" && admission.Allows("qwen", consent.Local) {
			r := qwenusage.Read(path, now)
			qwenExport = &r
		}
		connectionEnv := connections.Local(paths)
		connectionEnv.Gemini = &localUsage
		connectionEnv.Qwen = &qwenLocal
		// This machine-readable feed is also consumed by plugins. Keep personal
		// default-effort suggestions out, even when explicitly enabled locally.
		boundaries := advise.Boundaries(advise.Input{Report: report, Digest: d, State: state, Now: now})
		perfView := speed.PerfView{Ledger: perf, OK: ok, Long: long, LongOK: longOK, Recording: !history.Off(), Now: now}
		var perfHistory *snapshot.PerfHistory
		if withHistory {
			perfHistory = snapshot.BuildPerfHistory(&perfView, report.Accounts, admittedHistorySources(admission), now)
		}
		return snapshot.Build(snapshot.Input{LocalHistory: localusage.ProductionHistoriesWithAdmission(home, st.Dir, true, now, admission), LocalUsage: []localusage.Report{localUsage, qwenLocal}, Report: report, Digest: d, State: ps, Events: es,
			Measured: speed.Summarize(ledger, now), Ledger: ledger.Rows, Perf: &perfView,
			QwenUsage:   qwenExport,
			Connections: connections.DiagnoseWithAdmission(connectionEnv, report, admission),
			Pace:        &history.PaceView{Ledger: pace, OK: paceOK, Recording: !history.Off(), Now: now}, Boundaries: boundaries,
			PerfHistory: perfHistory, Recording: !history.Off(), ProjectLabels: projectLabels(), CLIVersion: version, Now: now})
	}, func(admission consent.Admission) snapshot.Snapshot {
		// A second change publishes only the user's own declarations. No tool
		// account, connection, history, session or advice survives a discarded build.
		home, _ := os.UserHomeDir()
		report := quota.ReadDeclared(quota.Paths{LocalFile: profile.ConfigFile(home, "local.json")}, now)
		report.ConsentGeneration = admission.Generation()
		report.ConsentStoreEpoch = admission.Fence().StoreEpoch
		report.Sources = append(report.Sources, quota.SourceStatus{Source: "readers", Status: "off", Reason: "consent-changed"})
		return snapshot.Build(snapshot.Input{Report: report, Digest: d, State: ps, CLIVersion: version, Now: now})
	})
	return printJSON(stdout, result)
}

// observeLiveSessions never queries accounts; it only reuses local bindings already read above.
func observeLiveSessions(st *store.Store, paths quota.Paths, report quota.Report, now time.Time) {
	refs := quota.UniqueSubscriptionRefs(report.Accounts)
	observeLive(st, paths.CodexHome, func() map[string]string { return refs }, report, now, observeIndex{})
}

// observeLiveLogs is observeLiveSessions for a caller without a report: the current consent fences it.
// The app-server's pass hands in its inventory and memo; the zero index discovers afresh.
func observeLiveLogs(st *store.Store, codexHome string, refs func() map[string]string, now time.Time, x observeIndex) appserver.ObserveOutcome {
	fence := consent.Capture().Fence()
	if x.inventory != nil {
		fence = x.fence
	}
	return observeLive(st, codexHome, refs, quota.Report{ConsentStoreEpoch: fence.StoreEpoch, ConsentGeneration: fence.Generation}, now, x)
}

// refs resolves the subscription bindings; it is called again inside the commit, so what is
// published is bound under the fence that publishes it (macrevb-1222-5).
func observeLive(st *store.Store, codexHome string, refs func() map[string]string, report quota.Report, now time.Time, x observeIndex) appserver.ObserveOutcome {
	if refs == nil {
		refs = func() map[string]string { return nil }
	}
	// Each harness's logs are read under its own grant: a Codex-only user still gets live Codex sessions (owner
	// build 13), and Claude Code's logs stay unread without its grant. An empty home disables that root.
	claudeAllowed, codexAllowed := consent.Allowed("claude", consent.Local), consent.Allowed("codex", consent.Local)
	if speed.Off() {
		return appserver.ObserveSkippedOff
	}
	if !claudeAllowed && !codexAllowed {
		return appserver.ObserveSkippedConsent
	}
	claude := ""
	if claudeAllowed {
		home, _ := os.UserHomeDir()
		if claude = os.Getenv("CLAUDE_CONFIG_DIR"); claude == "" {
			claude = filepath.Join(home, ".claude")
		}
	}
	if !codexAllowed {
		codexHome = ""
	}
	logs := x.activeLogs(claude, codexHome, now)
	logs = append(logs, x.idleLogs(claude, codexHome, now)...)
	paths := make([]string, len(logs))
	for i, log := range logs {
		paths[i] = log.Path
	}
	labels := projectLabels()
	// The live records age by the clock while their logs are recent, so only a pass with no
	// recent log at all is skipped when nothing changed.
	return x.memo.skipUnchanged("live", st.Dir, x.fence, labels, subscriptionKey(refs()), paths, speed.LiveWithin, now, func() appserver.ObserveOutcome {
		beforeObserveCommit("live")
		return observeOutcome(reportWrite(report, func() error {
			// Right before the opens: every remembered path is still under its admitted root.
			confined := speed.ConfinedLogs(logs, claude, codexHome)
			if len(logs) > 0 && len(confined) == 0 {
				return errNoConfinedLogs
			}
			for i := range confined {
				if confined[i].Source == "claude-code" {
					confined[i].Endpoint = quota.ClaudeSessionEndpoint(st.Dir, speed.ClaudeSessionLog(confined[i]))
				}
			}
			beforeObserveOpen("live")
			return speed.ObserveLive(st.Dir, confined, labels, refs(), now)
		}))
	})
}

// subscriptionKey is the memo's view of the cached subscription references.
func subscriptionKey(refs map[string]string) string {
	keys := make([]string, 0, len(refs))
	for k, v := range refs {
		keys = append(keys, k+"="+v)
	}
	sort.Strings(keys)
	return strings.Join(keys, ",")
}

// observeCodexSpeed measures what is new in the most recent Codex threads, skipping the ones Codex
// runs by itself.
func observeCodexSpeed(st *store.Store, now time.Time) {
	observeCodexHomeSpeed(st, quotaPaths(st).CodexHome, now)
}

func observeCodexHomeSpeed(st *store.Store, home string, now time.Time) appserver.ObserveOutcome {
	return observeCodexHome(st, home, now, observeIndex{})
}

func observeCodexHome(st *store.Store, home string, now time.Time, x observeIndex) appserver.ObserveOutcome {
	if quota.IdentityOff() {
		if err := quota.EraseCodexHolds(st.Dir); err != nil {
			return observeOutcome(err)
		}
	}
	if !consent.Allowed("codex", consent.Local) {
		return appserver.ObserveSkippedConsent
	}
	if speed.Off() {
		return appserver.ObserveSkippedOff
	}
	var rollouts []string
	if x.inventory != nil {
		rollouts = quota.RecentRolloutsIn(x.inventory, x.fence, x.ticket, home, 8, now)
	} else {
		rollouts = quota.RecentRollouts(home, 8)
	}
	if len(rollouts) == 0 {
		return appserver.ObserveSkippedNoLogs
	}
	labels := projectLabels()
	// The memo keys on the binding seen now; the commit binds again under its own fence, which
	// must still be the one the rollouts were discovered under (macrevb-1222-5).
	return x.memo.skipUnchanged("codex", st.Dir, x.fence, labels, quota.CodexSubscription(st.Dir, now), rollouts, observeSettle, now, func() appserver.ObserveOutcome {
		beforeObserveCommit("codex")
		return observeOutcome(consent.LocalWriteUnder("codex", x.fence, func() error {
			// Right before the opens: every remembered path is still under the sessions root.
			confined := quota.ConfinedRollouts(home, rollouts)
			if len(confined) == 0 {
				return errNoConfinedLogs
			}
			beforeObserveOpen("codex")
			in := quota.CodexSessionIngest(st.Dir, now)
			in.Labels = labels
			return speed.ObserveCodex(st.Dir, confined, func(p string) bool { return quota.Background(quota.ThreadOrigin(p), "") }, in, now)
		}))
	})
}

// projectLabelsCmd shows or sets the project-label switch: on unless the user turned it off (the
// desktop offers it in its settings).
func projectLabelsCmd(args []string, stdout, stderr io.Writer, st *store.Store, c common) int {
	home, _ := os.UserHomeDir()
	file := speed.ProjectLabelsFile(home)
	sub := "status"
	if len(args) > 0 {
		sub = args[0]
	}
	switch sub {
	case "on", "off":
		if err := speed.SetProjectLabels(file, st.Dir, sub == "on"); err != nil {
			fmt.Fprintln(stderr, err)
			return exitErr
		}
	case "status":
	default:
		fmt.Fprintln(stderr, "usage: modelplan project-labels [status|on|off]")
		return exitUsage
	}
	on := speed.ProjectLabels(file)
	if c.json {
		return printJSON(stdout, map[string]any{"projectLabels": on, "file": file})
	}
	switch {
	case on && c.lang == "en":
		fmt.Fprintln(stdout, "Project labels are on: the project ranking names projects by their folder. The names stay on this machine; `modelplan project-labels off` deletes them.")
	case on:
		fmt.Fprintln(stdout, "项目名称已开启：项目排行按文件夹名称显示。名称只留在本机；`modelplan project-labels off` 会删除已记下的名称。")
	case c.lang == "en":
		fmt.Fprintln(stdout, "Project labels are off: projects are kept only as opaque references.")
	default:
		fmt.Fprintln(stdout, "项目名称已关闭：项目只以不透明的引用记录。")
	}
	return 0
}

// observeAgents measures what is new in the other agents' databases (ZCode, OpenCode V2); each
// is read at most every 30 seconds and only when it changed.
func observeAgents(st *store.Store, now time.Time) []appserver.ObserveResult {
	home, _ := os.UserHomeDir()
	in := speed.Ingest{Labels: projectLabels()}
	results := []appserver.ObserveResult{{Source: "zai", Outcome: appserver.ObserveSkippedConsent}, {Source: "opencodego", Outcome: appserver.ObserveSkippedConsent}}
	if consent.Allowed("zai", consent.Local) {
		results[0].Outcome = observeOutcome(consent.LocalWrite("zai", func() error {
			// b11-owner-7 (D632): ZCode's database has no account. Its new sessions bind to the ZCode
			// subscription under the same gate as its activity (consent, the verified account the
			// selected route names now, a GLM endpoint), whichever route read it; else they stay unbound.
			zcode := quota.ZCodeActivityAttribution(st.Dir, consent.Capture(), now)
			zin := in
			zin.Subscription, zin.SubscriptionSince, zin.ZCodeAllows = zcode.Ref, zcode.Since, zcode.Allows
			return speed.ObserveZCode(st.Dir, home, zin, now)
		}))
	}
	if consent.Allowed("opencodego", consent.Local) {
		results[1].Outcome = observeOutcome(consent.LocalWrite("opencodego", func() error { return speed.ObserveOpenCode(st.Dir, home, in, now) }))
	}
	return results
}

// projectLabels: project labels are on, unless the user turned them off (`modelplan project-labels off`).
func projectLabels() bool {
	home, _ := os.UserHomeDir()
	return speed.ProjectLabels(speed.ProjectLabelsFile(home))
}

// historyView is everything `history` prints from the local ledgers.
type historyView struct {
	ledger     history.Ledger
	suggestion *history.EffortSuggestion
	measured   []speed.Stat
}

// viewBuiltHook runs after a local view is read and before its consent is checked again (tests
// only: a Forget another process commits in that gap must not be printed over).
var viewBuiltHook func()

// readLocalView reads what a command prints from the local ledgers under one admission and checks
// the consent again as its last step, so the caller prints the result and reads nothing more. A
// consent change during the read discards it and reads once more. After a second change, or when
// the consent store cannot be read, read runs with every reader off and final set: it returns only
// what needs no reader scope.
func readLocalView[T any](read func(admission consent.Admission, final bool) T) T {
	return consent.BuildStable(func(admission consent.Admission) T {
		v := read(admission, false)
		if viewBuiltHook != nil {
			viewBuiltHook()
		}
		return v
	}, func(admission consent.Admission) T {
		return read(consent.NewAdmission(admission.State(), consent.Off), true)
	})
}

// admittedMeasured is the measured speed of the tools whose local history may be read now.
func admittedMeasured(cache string, admission consent.Admission, now time.Time) []speed.Stat {
	ledger, _, _ := speed.LegacyAdmitted(speed.Load(cache), speed.PerfLedger{}, speed.LongLedger{}, admission)
	return speed.Summarize(ledger, now)
}

// readHistoryView claims no weekly notice; its caller does that when it prints the suggestion.
// d is nil for JSON, which carries none.
func readHistoryView(st *store.Store, d *digest.Digest, now time.Time) historyView {
	return readLocalView(func(admission consent.Admission, final bool) historyView {
		v := historyView{ledger: history.LoadAdmitted(st.Dir, admission), measured: admittedMeasured(st.Dir, admission, now)}
		if !final {
			v.suggestion = history.ReadEffortSuggestion(st.Dir, d, now).Suggestion
		}
		return v
	})
}

// effortView is what `effort` prints: the model asked for, or the one Claude Code last reported to
// the status line, and its measured speed here.
type effortView struct {
	query    string
	model    *digest.Model
	measured []speed.Stat
}

func readEffortView(st *store.Store, d *digest.Digest, query, harness string, now time.Time) effortView {
	return readLocalView(func(admission consent.Admission, _ bool) effortView {
		v, harness := effortView{query: query}, harness
		if v.query == "" {
			for _, a := range quota.ReadPermitted(quota.ProductionPathsWithAdmission(st.Dir, version, admission), now).Accounts {
				if a.Source == "claude-code" && a.Harness != nil && a.Harness.Model != "" {
					v.query, harness = a.Harness.Model, "claude-code"
				}
			}
		}
		if v.query == "" {
			return v
		}
		if v.model = d.Model(v.query); v.model == nil {
			v.model = d.Match(harness, v.query)
		}
		v.measured = render.MeasuredFor(admittedMeasured(st.Dir, admission, now), d, v.model)
		return v
	})
}

func nonNilCycles(cs []history.Cycle) []history.Cycle {
	if cs == nil {
		return []history.Cycle{}
	}
	return cs
}

func nonNil(es []advise.Event) []advise.Event {
	if es == nil {
		return []advise.Event{}
	}
	return es
}

// quotaPaths: the shared cache, $CODEX_HOME (default ~/.codex), ~/.config/modelplan/local.json and
// ~/.config/modelplan/codexbar.json.
func quotaPaths(st *store.Store) quota.Paths {
	return quota.ProductionPaths(st.Dir, version)
}

// reorder lets flags follow positional args: `modelplan effort opus --json`.
func reorder(args []string) []string {
	var fl, pos []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if strings.HasPrefix(a, "-") {
			fl = append(fl, a)
			name := strings.TrimLeft(a, "-")
			if !strings.Contains(name, "=") && takesValue[name] && i+1 < len(args) {
				fl = append(fl, args[i+1])
				i++
			}
			continue
		}
		pos = append(pos, a)
	}
	return append(fl, pos...)
}

var takesValue = map[string]bool{"provider": true, "plan": true, "profile": true, "privacy": true, "effort-suggestion": true, "days": true, "export": true, "backend": true, "region": true, "key-env": true, "lang": true, "base": true, "dev": true, "harness": true, "model": true, "effort": true, "source": true, "hook": true, "add-system": true, "add-context": true, "tool": true, "out": true}

func printJSON(w io.Writer, v any) int {
	e := json.NewEncoder(w)
	e.SetIndent("", "  ")
	e.SetEscapeHTML(false)
	if err := e.Encode(v); err != nil {
		return exitErr
	}
	return 0
}

func isTTY(w any) bool {
	f, ok := w.(*os.File)
	if !ok {
		return false
	}
	fi, err := f.Stat()
	return err == nil && fi.Mode()&os.ModeCharDevice != 0
}
