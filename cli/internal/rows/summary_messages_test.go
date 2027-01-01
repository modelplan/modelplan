// SPDX-License-Identifier: MIT
package rows

import (
	"testing"

	"github.com/modelplan/modelplan/cli/internal/catalogue"
)

// A client that knows the key reads the catalogue; an older one shows the delivered pair. Both get a sentence.
func TestReadersOffSendsTheCatalogueKeyAndItsWords(t *testing.T) {
	projection := Build(Input{ReadersOff: true})
	summary := projection.RowsSummary
	if want := (Text{EN: "Reading is off", ZH: "读取已关闭"}); summary.Text != want || summary.Reason.Text != want {
		t.Fatalf("delivered text: %+v, reason %+v", summary.Text, summary.Reason.Text)
	}
	key, tools, action := SummaryMessage(summary, projection.Rows)
	if string(key) != (catalogue.Message{Key: "summary.readersOff"}).Key || tools != nil || action != nil {
		t.Fatalf("message: %q, %v, %v", key, tools, action)
	}
	if _, ok := SummaryCatalog()[key]; ok {
		t.Fatal("the generated wire catalog repeats a sentence of the text catalogue")
	}
}
