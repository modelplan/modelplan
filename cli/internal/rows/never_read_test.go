// SPDX-License-Identifier: MIT
package rows

import "testing"

func TestChangedAnswersAndParseFailures(t *testing.T) {
	for _, tc := range []struct {
		tool         string
		code         Code
		reason, step Text
	}{
		{"kiro", CodeSchemaChanged, Text{"Answer format changed; needs a ModelPlan update", "返回格式变了，需更新 ModelPlan"}, Text{"Update ModelPlan", "更新 ModelPlan"}},
		{"kiro", CodeParseError, Text{"The reader could not parse the response", "返回的数据读不懂"}, Text{"Check for updates", "检查更新"}},
		{"grok", CodeParseError, Text{"The reader could not parse the response", "返回的数据读不懂"}, Text{"Check for updates", "检查更新"}},
	} {
		in := failedInput(tc.tool, string(tc.code))
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatal(err)
		}
		row := rowByID(t, out, tc.tool)
		if row.Reason.Text != tc.reason || row.NextStep.Action != ActionUpdateCLI || row.NextStep.Text != tc.step {
			t.Errorf("%s %s: %+v, %+v", tc.tool, tc.code, row.Reason, row.NextStep)
		}
	}
}

// #3001: a paused row says that automatic reading has stopped and how the last try ended, and asks
// about the subscription only when that does not explain the failure.
func TestNeverReadRowNamesTheLastCause(t *testing.T) {
	const en, zh = "Never read successfully; automatic reading is paused.", "从未读取成功，已暂停自动读取。"
	for _, c := range []struct {
		failure string
		cause   Code
		en, zh  string
	}{
		{"not_signed_in", CodeNotSignedIn, en + " Last try: not signed in.", zh + "上次尝试：未登录。"},
		{"network", CodeNetwork, en + " Last try: can't reach the service.", zh + "上次尝试：连不上服务。"},
		{"login_expired", CodeLoginExpired, en + " Last try: sign-in expired.", zh + "上次尝试：登录过期。"},
		{"runtime_missing", CodeRuntimeMissing, en + " Last try: kiro-cli was not found or could not start.", zh + "上次尝试：没有找到 Kiro 命令行工具，或它无法启动。"},
		{"keychain_temporarily_unavailable", CodeKeychainTemporarilyUnavailable, en + " Last try: the Keychain is temporarily unavailable.", zh + "上次尝试：钥匙串暂时不可用。"},
		{"closed", CodeClosed, en + " Last try: the quota could not be read; the reason is unknown. No subscription any more?", zh + "上次尝试：读不到额度，原因未知。订阅已经停了？"},
		{"rpc_error", CodeRPCError, en + " Last try: the tool background service returned an error. No subscription any more?", zh + "上次尝试：工具后台服务返回错误。订阅已经停了？"},
	} {
		in := failedInput("kiro", c.failure)
		in.Catalogue[0].NeverRead = true
		out := Build(in)
		if err := Validate(in, out); err != nil {
			t.Fatalf("%s: %v", c.failure, err)
		}
		row := rowByID(t, out, "kiro")
		want := Reason{Code: CodeNeverRead, Class: ClassNotApplicable, Text: Text{EN: c.en, ZH: c.zh}, LastCause: c.cause}
		if row.Reason != want || row.State != StateOff {
			t.Errorf("%s: state %s, reason %+v", c.failure, row.State, row.Reason)
		}
	}
}

func TestKiroPausedRowNamesExitAndRejectsUnknownSteps(t *testing.T) {
	in := failedInput("kiro", "closed")
	in.Catalogue[0].NeverRead = true
	exit := &KiroExit{Step: "initialize", ExitCode: 2}
	in.Sources = []SourceState{{ToolID: "kiro", Source: "native:kiro", ErrorCode: "closed", KiroExit: exit}}
	out := Build(in)
	if err := Validate(in, out); err != nil {
		t.Fatal(err)
	}
	row := rowByID(t, out, "kiro")
	if row.Reason.Text.EN != "Never read successfully; automatic reading is paused. Last try: Kiro CLI exited during startup (exit code 2)." ||
		row.Reason.Text.ZH != "从未读取成功，已暂停自动读取。上次尝试：Kiro CLI 在启动时退出（退出码 2）。" ||
		row.Reason.LastCause != CodeClosed || row.NextStep.Action != ActionRefresh ||
		row.NextStep.Text.EN != "Update Kiro CLI, then refresh" || row.NextStep.Text.ZH != "更新 Kiro CLI 后刷新" {
		t.Fatalf("reason = %+v, step = %+v", row.Reason, row.NextStep)
	}
	exit.Step = "untrusted"
	if Validate(in, out) == nil {
		t.Fatal("accepted a reason without matching diagnostics")
	}
	row = rowByID(t, Build(in), "kiro")
	if row.Reason != neverReadReason("kiro", CodeClosed, nil, false) {
		t.Fatalf("reason = %+v", row.Reason)
	}
}

// A paused row with no failed read to name has no cause, and keeps the question.
func TestNeverReadRowWithoutAFailedRead(t *testing.T) {
	in := failedInput("kiro", "closed")
	in.Catalogue[0].NeverRead = true
	in.Profiles = nil
	out := Build(in)
	if err := Validate(in, out); err != nil {
		t.Fatal(err)
	}
	if got := rowByID(t, out, "kiro").Reason; got != reasonForTool("kiro", Describe(CodeNeverRead), false) {
		t.Fatalf("reason %+v", got)
	}
}

// #3192: a reworded cause reads mid-sentence after "Last try:", and a name keeps its capital.
func TestMidSentenceLowersACauseThatOpensWithNoName(t *testing.T) {
	for said, want := range map[string]string{
		"Can't reach the service":                   "can't reach the service",
		"Sign-in expired":                           "sign-in expired",
		"Unknown what this way of reading accesses": "unknown what this way of reading accesses",
		"ModelPlan cannot read this tool yet":       "ModelPlan cannot read this tool yet",
		"Keychain access was denied":                "Keychain access was denied",
	} {
		if got := midSentence(said); got != want {
			t.Errorf("midSentence(%q) = %q, want %q", said, got, want)
		}
	}
}
