// SPDX-License-Identifier: MIT
package publication_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/advise"
	"github.com/modelplan/modelplan/cli/internal/publication"
	"github.com/modelplan/modelplan/cli/internal/render"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// The calendar published when #3371 was filed used about 85% of the then 64 MiB count, and that count
// would have run out at about 2.9 MB of calendar data.
const (
	earlierCountLimit = 64 << 20
	todaysCount       = earlierCountLimit * 85 / 100
	todaysBytes       = 2_900_000 * 85 / 100
)

// syntheticCalendar builds record tables with eight providers, two language views each and `events` events
// per view, all raised ×3 on Monday 2026-11-02 06:00-10:00 UTC. Every event is its own entry and carries a
// shared note, which gives about the published calendar's count per byte.
func syntheticCalendar(t *testing.T, events int) calendarTables {
	t.Helper()
	providers := []string{"zai"}
	for i := 1; i < 8; i++ {
		providers = append(providers, fmt.Sprintf("synthetic-%d", i))
	}
	rules, views := make([]string, len(providers)), make([]string, len(providers))
	for p, provider := range providers {
		rules[p] = fmt.Sprintf(`{"o":[1,"weekday-peak","%s","peak",["GLM-5.3"],[],[],["synthetic-pro"],"global","Asia/Shanghai",10]}`, provider)
		var languages []string
		for _, language := range []string{"en", "zh"} {
			list := make([]string, events)
			for i := range list {
				list[i] = fmt.Sprintf(`{"o":[1,{"s":0},{"s":1},"peak",3,"CONFIRMED","eligible",["weekday-peak"],"synthetic-event-%s-%s-%06d",{"s":%d}]}`, provider, language, i, 2+i%16)
			}
			languages = append(languages, fmt.Sprintf(`{"o":[2,"%s","UTC","2026-10-31","2026-11-04",[%s]]}`, provider, strings.Join(list, ",")))
		}
		views[p] = `{"o":[3,` + strings.Join(languages, ",") + `]}`
	}
	texts := []string{"2026-11-02T06:00:00Z", "2026-11-02T10:00:00Z"}
	for i := range 16 {
		texts = append(texts, fmt.Sprintf("note %02d: %s", i, strings.Repeat("synthetic schedule text ", 11)))
	}
	return calendarTables{
		rules: `{"format":"record-table-v1","shapes":[["rules"],["id","provider","kind","models","clients","generations","planIds","region","timezone","priority"]],"texts":[],"records":[],"data":{"o":[0,[` +
			strings.Join(rules, ",") + `]]}}`,
		calendar: fmt.Sprintf(`{"format":"record-table-v1","shapes":[["from","to","providers"],["start","end","kind","multiplier","status","eligibility","ruleIds","id","note"],["provider","timezone","from","to","events"],["en","zh"],%s],"texts":%s,"records":[],"data":{"o":[0,"2026-10-31T00:00:00Z","2026-11-04T00:00:00Z",{"o":[4,%s]}]}}`,
			calJSON(t, providers), calJSON(t, texts), strings.Join(views, ",")),
	}
}

func TestCalendarTwiceTodaysSizeExpandsAndShowsItsWindows(t *testing.T) {
	const perView = 2550
	tables := syntheticCalendar(t, perView)
	count, err := publication.CalendarCount(json.RawMessage(tables.calendar))
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("synthetic calendar: %d bytes, count %d (today's: %d bytes, %d)", len(tables.calendar), count, todaysBytes, todaysCount)
	if count < 2*todaysCount || len(tables.calendar) < 2*todaysBytes || count <= earlierCountLimit {
		t.Fatalf("fixture is not twice today's size: %d bytes, count %d", len(tables.calendar), count)
	}
	t.Setenv("MODELPLAN_CACHE", t.TempDir())
	st, err := store.Open()
	if err != nil {
		t.Fatal(err)
	}
	srv, at, calendarHash, _ := calendarServer(t, "compact", tables)
	client, err := publication.New(srv.URL, st, "test")
	if err != nil {
		t.Fatal(err)
	}
	client.Now = func() time.Time { return at }
	client.Jitter = func() time.Duration { return 0 }
	if _, err := client.Sync(context.Background(), true); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Object(calendarHash); err != nil {
		t.Fatal("calendar was not fetched and cached:", err)
	}
	d, _, err := publication.LoadWindows(st)
	if err != nil || d.CalendarRefusal != "" || len(d.CalendarIntervals) != 8*perView {
		t.Fatal("calendar unavailable", err, d.CalendarRefusal, len(d.CalendarIntervals))
	}
	groups := advise.Windows(d, advise.WindowFilter{Provider: "zai"}, at)
	if len(groups) != 1 || len(groups[0].Series) != 1 || groups[0].Series[0].Next == nil || *groups[0].Series[0].Next.Multiplier != 3 {
		t.Fatal(groups)
	}
	var out bytes.Buffer
	render.Style{T: render.EN}.Windows(&out, groups)
	if !strings.Contains(out.String(), "×3") {
		t.Fatal(out.String())
	}
}
