// SPDX-License-Identifier: MIT
package rows

import (
	"strings"
	"testing"
)

func TestUnnamedCauseTemplates(t *testing.T) {
	for code, outcome := range outcomes {
		if outcome.State == StateFresh {
			continue
		}
		for _, words := range []Text{causeText("", code, false), causeStep("", code, false)} {
			if words.EN == "" || words.ZH == "" || strings.Contains(words.EN+words.ZH, "{tool}") {
				t.Errorf("%s: incomplete unnamed wording %+v", code, words)
			}
		}
	}
	if got := causeStep("", CodeLoginExpired, false); got != (Text{"Sign in to the tool again", "重新登录 这个工具 后再读"}) {
		t.Errorf("unnamed login: %+v", got)
	}
}

func TestEveryCauseNamesItsReasonAndNextStep(t *testing.T) {
	wait := Text{"Wait for the next reading", "等下一次读取"}
	refresh := Text{"Refresh later", "稍后再刷新"}
	consent := Text{"Review reader consent in Settings", "在设置中检查读取授权"}
	keychain := Text{"Review this tool’s Keychain access in Subscriptions.", "在订阅管理中查看该工具的钥匙串访问权限"}
	access := Text{"Keychain access needed", "需要钥匙串访问权限"}
	retry := Text{"No action needed; it retries on its own", "会自动重试，不用处理"}
	reopen := Text{"It retries on its own; reopen the tool if it keeps failing", "会自动重试；一直失败就重新打开这个工具"}
	signIn := Text{"Sign in to Claude Code again", "重新登录 Claude Code 后再读"}
	cases := map[Code]struct{ reason, step Text }{
		CodeOK:                             {Text{"Reading available", "已读到用量"}, Text{}},
		CodeEstimated:                      {Text{"Estimated reading", "估算值"}, Text{}},
		CodeUsageNotReported:               {Text{"This plan reports no usage percentage; only the balance is shown", "该订阅不提供用量百分比，只显示余额"}, Text{}},
		CodeStaleReading:                   {Text{"Showing the last reading", "显示的是上次读到的数"}, refresh},
		CodeObservationTimeUnknown:         {Text{"The reading time is unknown", "读取时间未知"}, refresh},
		CodeNotReadYet:                     {Text{"Waiting for the first reading", "还没读过"}, wait},
		CodeNeverRead:                      {Text{"Never read successfully; automatic reading is paused. No subscription any more?", "从未读取成功，已暂停自动读取。订阅已经停了？"}, Text{"Try again, or switch it off", "再试一次，或关掉"}},
		CodeReaderBusy:                     {Text{"A reading is already in progress", "正在读取"}, wait},
		CodeConsentChanged:                 {Text{"Consent changed during the read", "读取期间授权已更改"}, wait},
		CodeNoManualReading:                {Text{"No manual reading has been entered", "还没填手动读数"}, Text{"Add a manual reading in Settings", "在设置中填写手动读数"}},
		CodeNoUsageWindows:                 {Text{"No usage windows were reported", "没有返回额度时段"}, wait},
		CodeConsentRequired:                {Text{"Reader consent is needed", "需要读取授权"}, Text{"Review permission in Settings", "在设置检查授权"}},
		CodeConsentDenied:                  {Text{"Reader consent is denied", "读取授权已拒绝"}, Text{"Allow it again in Settings", "在设置重新允许"}},
		CodeConsentOutdated:                {Text{"Reader consent needs to be renewed", "读取授权需要更新"}, consent},
		CodeLoginExpired:                   {Text{"Sign-in expired", "登录过期"}, signIn},
		CodeRuntimeMissing:                 {Text{"The tool runtime is missing", "缺少这个工具的运行环境"}, Text{"Install Node.js, then refresh", "安装 Node.js 后刷新"}},
		CodeUpdateRequired:                 {Text{"Update ModelPlan to read this", "更新 ModelPlan 后才能读取"}, Text{"Update ModelPlan", "更新 ModelPlan"}},
		CodeKeyMissing:                     {Text{"Add a key first", "需要先填密钥"}, Text{"Add a key in Settings", "在设置中添加密钥"}},
		CodeToolNotFound:                   {Text{"The allowed tool is not detected", "未检测到已授权的工具"}, consent},
		CodeCatalogueRetired:               {Text{"The allowed tool was retired from the catalogue", "已授权工具已从目录移除"}, consent},
		CodeHTTP401:                        {Text{"Sign-in expired", "登录过期"}, signIn},
		CodeUnsupportedLogin:               {Text{"This sign-in type is not supported", "还不支持这种登录方式"}, Text{"Use a supported sign-in, then refresh", "换一种支持的登录方式后刷新"}},
		CodeNotSignedIn:                    {Text{"Not signed in", "未登录"}, Text{"Not signed in to Claude Code. ModelPlan reads it after you sign in.", "未登录 Claude Code。登录后会自动读取。"}},
		CodePrivacyBlocked:                 {Text{"Privacy settings block this reader", "隐私设置阻止此读取器"}, consent},
		CodeCatalogueOff:                   {Text{"This way of reading is off", "这种读取方式已停用"}, consent},
		CodePolicyPending:                  {Text{"This is not available yet", "这项读取还没开放"}, consent},
		CodeNotAdmitted:                    {Text{"This is not available yet", "这项读取还没开放"}, consent},
		CodeCodexBarNotAudited:             {Text{"This way of reading has not been checked", "这种读取方式还没检查过"}, consent},
		CodeCodexBarNotRead:                {Text{"This way of reading gives no usage", "这种读取方式读不到用量"}, consent},
		CodeCodexBarAccessUnknown:          {Text{"Unknown what this way of reading accesses", "不清楚这种读取方式会访问什么"}, consent},
		CodeBrowserSessionConsentRequired:  {Text{"Separate browser-session consent is required", "需要单独的浏览器会话授权"}, consent},
		CodeNoReader:                       {Text{"ModelPlan cannot read usage for this tool yet", "还读不了这个工具的用量"}, Text{"ModelPlan cannot read this tool yet", "还读不了这个工具"}},
		CodeCleanupPending:                 {Text{"Consent was revoked; cleanup is pending", "授权已撤销，等待清理"}, consent},
		CodeOther:                          {Text{"The reading could not be completed", "这次没读到"}, refresh},
		CodeKeychainUnset:                  {access, keychain},
		CodeKeychainDenied:                 {access, keychain},
		CodeKeychainCanceled:               {access, keychain},
		CodeKeychainNotFound:               {access, keychain},
		CodeKeychainUnavailable:            {access, keychain},
		CodeKeychainTemporarilyUnavailable: {Text{"The Keychain is temporarily unavailable; it will retry on its own", "钥匙串暂时不可用，稍后自动重试"}, retry},
		CodeKeychainConfirmationNeeded:     {access, keychain},
		CodeFileMissing:                    {Text{"The file to read is missing", "找不到要读的文件"}, refresh},
		CodeFileUnreadable:                 {Text{"No permission to read", "没有读取权限"}, Text{"System Settings › Privacy & Security › Full Disk Access › ModelPlan", "系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan"}},
		CodeFileLinked:                     {Text{"No permission to read", "没有读取权限"}, Text{"The sign-in file is behind a link; not read, for safety", "登录文件的位置是链接，出于安全没有读取"}},
		CodeParseError:                     {Text{"The reader could not parse the response", "返回的数据读不懂"}, Text{"Check for updates", "检查更新"}},
		CodeSchemaChanged:                  {Text{"The vendor changed its format", "这家的接口变了"}, refresh},
		CodeSavedKeyRefused:                {Text{"Key no longer works", "密钥已失效"}, Text{"Replace or remove the key in Settings", "在设置中更换或移除密钥"}},
		CodeSavedKeyWaits:                  {Text{"Saved key needs permission", "保存的密钥需要授权"}, Text{"An older saved key may be here. Allow API key reading to show the quota.", "可能有以前保存的密钥。授权读取 API 密钥后才会显示额度。"}},
		CodeKeySaveUnconfirmed:             {Text{"Key save not confirmed", "密钥保存未确认"}, Text{"Remove both keys in Settings, then paste your key again", "在设置中移除两个密钥，再重新粘贴"}},
		CodeKeyRemovalUnfinished:           {Text{"Key removal did not finish", "密钥移除未完成"}, Text{"Paste it again, or remove it", "重新粘贴或移除"}},
		CodeHTTP403:                        {Text{"No permission to read", "没有读取权限"}, Text{"The provider denied the request; check the account's access there", "服务商拒绝了请求，请到服务商处确认账号权限"}},
		CodeHTTP429:                        {Text{"The provider is limiting requests", "服务商正在限制请求"}, retry},
		CodeHTTP5xx:                        {Text{"The provider is temporarily unavailable", "服务商暂时不可用"}, retry},
		CodeNetwork:                        {Text{"Can't reach the service", "连不上服务"}, Text{"Check the connection; it retries on its own", "请检查网络，会自动重试"}},
		CodeTimeout:                        {Text{"Can't reach the service", "连不上服务"}, retry},
		CodeNotFound:                       {Text{"The tool command was not found", "找不到工具命令"}, Text{"Check connected tools in Settings", "到设置里检查已连接的工具"}},
		CodeRPCError:                       {Text{"The tool background service returned an error", "工具后台服务返回错误"}, reopen},
		CodeClosed:                         {Text{"The quota could not be read; the reason is unknown", "读不到额度，原因未知"}, reopen},
		CodeRegionRefused:                  {Text{"This address is a third-party relay; its quota cannot be read", "这个地址是第三方转发服务，查不到额度"}, Text{"Use the official address to read its quota", "改用官方地址才能读取额度"}},
		CodeCodexCustomProvider:            {Text{"Codex uses another model provider, so there are no ChatGPT plan limits to read", "Codex 使用的是其他模型服务商，没有 ChatGPT 套餐额度可读"}, wait},
		CodeTeamUnsupported:                {Text{"Team and enterprise usage cannot be read from this tool", "团队版和企业版的用量无法从这个工具读取"}, wait},
		CodeNoPlan:                         {Text{"This account has no plan to read", "这个账号没有可读取的套餐"}, Text{"Check the plan with the provider", "到服务商处查看套餐"}},
		CodeUnsupportedClient:              {Text{"The provider no longer serves this tool for this account; use its replacement", "服务商已停止为此账户提供这个工具，请改用替代工具"}, Text{"Use the provider's replacement tool", "改用服务商的替代工具"}},
		CodeOptionRejected:                 {Text{"This tool version is too old; update it", "这个工具版本太旧，请更新"}, Text{"Update the tool, then refresh", "更新这个工具后刷新"}},
	}
	if len(cases) != len(outcomes) {
		t.Errorf("named %d of %d outcomes", len(cases), len(outcomes))
	}
	for code, outcome := range outcomes {
		want, ok := cases[code]
		if !ok {
			t.Errorf("%s has no expected reason and step", code)
			continue
		}
		t.Run(string(code), func(t *testing.T) {
			row := Row{Name: Name{EN: "Claude Code", ZH: "Claude Code"}}
			applyOutcome(&row, Input{}, &candidate{id: "claude"}, outcome)
			if row.Reason.Code != code || row.Reason.Text != want.reason {
				t.Errorf("reason %+v, want %+v", row.Reason, want.reason)
			}
			if want.step == (Text{}) {
				if row.NextStep != nil {
					t.Errorf("unexpected step %+v", row.NextStep)
				}
			} else if row.NextStep == nil || row.NextStep.Text != want.step || row.NextStep.Action != outcome.Action {
				t.Errorf("step %+v, want %s %+v", row.NextStep, outcome.Action, want.step)
			}
		})
	}
	for _, tc := range []struct {
		tool         string
		code         Code
		reason, step Text
	}{
		{"kiro", CodeRuntimeMissing,
			Text{"kiro-cli was not found or could not start", "没有找到 Kiro 命令行工具，或它无法启动"},
			Text{"Install kiro-cli, or check the kiro-cli path you configured, then refresh", "安装 Kiro 命令行工具，或检查你配置的 Kiro 命令行工具路径，然后刷新"}},
		{"antigravity", CodeUnsupportedLogin,
			Text{"Antigravity's local service could not be verified", "无法确认 Antigravity 的本地服务"},
			Text{"Quit and reopen Antigravity, then refresh", "退出并重新打开 Antigravity 后刷新"}},
		{"codex", CodeSchemaChanged,
			Text{"The Codex CLI is too old; please update it", "Codex 命令行过旧，请更新"},
			Text{"Update the Codex CLI", "更新 Codex 命令行"}},
		{"zai", CodeSavedKeyRefused,
			Text{"Key no longer works", "密钥已失效"},
			Text{"Replace the key or region in Settings", "在设置中更换密钥或区域"}},
		{"deepseek", CodeHTTP401,
			Text{"Key rejected", "密钥被拒绝"},
			Text{"Check the DeepSeek API key", "请检查 DeepSeek 的 API 密钥"}},
	} {
		t.Run(tc.tool+"/"+string(tc.code), func(t *testing.T) {
			var row Row
			applyOutcome(&row, Input{}, &candidate{id: tc.tool}, Describe(tc.code))
			if row.Reason.Text != tc.reason || row.NextStep == nil || row.NextStep.Text != tc.step {
				t.Fatalf("reason %+v and step %+v", row.Reason, row.NextStep)
			}
			failure := failureFor(tc.tool, tc.code, nil, false)
			if *failure.Text != tc.reason || *failure.NextStep != tc.step {
				t.Fatalf("retained failure %+v", failure)
			}
		})
	}
}

func TestAccountFailureRecovery(t *testing.T) {
	for _, tc := range []struct {
		tool string
		code Code
		want Action
	}{
		{"kiro", CodeSchemaChanged, ActionUpdateCLI},
		{"codex", CodeParseError, ActionUpdateCLI},
		{"codex", CodeNetwork, ActionRefresh},
		{"codex", CodeSchemaChanged, ActionRefresh},
	} {
		t.Run(tc.tool+"/"+string(tc.code), func(t *testing.T) {
			var row Row
			applyOutcome(&row, Input{}, &candidate{id: tc.tool}, Describe(tc.code))
			failure := failureFor(tc.tool, tc.code, nil, false)
			if failure.Action != tc.want || failure.Action != row.NextStep.Action {
				t.Fatalf("account %q, row %q, want %q", failure.Action, row.NextStep.Action, tc.want)
			}
		})
	}
}
