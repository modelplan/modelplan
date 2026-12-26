// SPDX-License-Identifier: MIT
package rows

import "testing"

// P2-54: when the Keychain does not give a pasted key, the row of a tool that takes one says so and asks to
// paste the key again. Any other tool keeps the general wording of the same code.
func TestPastedKeyKeychainRowTexts(t *testing.T) {
	needed := Text{EN: "Keychain access needed", ZH: "需要允许读取钥匙串"}
	paste := Text{EN: "Paste the key again in Settings", ZH: "在设置中重新粘贴密钥"}
	for _, c := range []struct {
		tool         string
		reason, step Text
	}{
		{"zai", needed, paste},
		{"opencodego", needed, paste},
		{"minimax", Text{EN: "The Keychain item was not found", ZH: "钥匙串里没找到需要的项目"}, actionTexts[ActionOpenSettingsKeychain]},
	} {
		t.Run(c.tool, func(t *testing.T) {
			in := sampleInput()
			in.Catalogue = append(in.Catalogue, CatalogueEntry{ToolID: c.tool, Detected: true, ReaderExists: true})
			in.Consents = append(in.Consents, ConsentRecord{ToolID: c.tool, Generation: 7, State: ConsentAllowed})
			in.Sources = append(in.Sources, SourceState{ToolID: c.tool, Source: "native:" + c.tool, Status: "error", ErrorCode: "keychain_not_found"})
			out := Build(in)
			if err := Validate(in, out); err != nil {
				t.Fatal(err)
			}
			row := rowByID(t, out, c.tool)
			if row.State != StateNeedsKeychain || row.Reason.Code != CodeKeychainNotFound || row.Reason.Text != c.reason {
				t.Fatalf("state=%s reason=%+v", row.State, row.Reason)
			}
			if row.NextStep == nil || row.NextStep.Action != ActionOpenSettingsKeychain || row.NextStep.Text != c.step {
				t.Fatalf("next step = %+v", row.NextStep)
			}
			if len(row.Accounts) != 0 {
				t.Fatal("numbers shown without a reading")
			}
		})
	}
}
