package rows

import (
	"testing"
	"time"
)

// macrev2-1369-1 (D507): Kiro's two monthly pools keep distinct identities and reviewed labels.
func TestKiroPoolsAreDistinctRows(t *testing.T) {
	now := time.Now()
	ws := buildWindows([]WindowInput{
		{Kind: "monthly", Limit: "Credit"},
		{Kind: "monthly", Limit: "Agentic request"},
		{Kind: "monthly", Limit: "Agentic requests"},
	}, Account{}, now)
	if len(ws) != 3 || ws[0].ID == ws[1].ID && ws[0].ID == ws[2].ID {
		t.Fatalf("%+v", ws)
	}
	labels := map[string]string{}
	for _, w := range ws {
		labels[w.LimitKey] = w.Label.EN
	}
	if labels["kiro_credits"] != "Credits" || labels["kiro_agentic_requests"] != "Agentic requests" || len(labels) != 2 {
		t.Fatalf("labels = %v", labels)
	}
}
