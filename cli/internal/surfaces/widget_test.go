// SPDX-License-Identifier: MIT
package surfaces

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/rows"
)

func TestMonthlyCreditsTile(t *testing.T) {
	now := time.Date(2026, 11, 4, 12, 0, 0, 0, time.UTC)
	reset := now.Add(time.Hour)
	for _, tc := range []struct {
		used float64
		want string
	}{{0, "0"}, {1, "1"}, {12.5, "12.5"}, {19614.375, "19,614"}, {0.2, "<1"}} {
		account := rows.Account{ValueState: rows.ValueStateCurrent, Windows: []rows.Window{
			{ID: "monthly", Role: rows.RoleMonthly, LimitKey: "credits", UsedCredits: &tc.used, DisplayUntil: &reset},
		}, QuotaDisplay: []rows.QuotaDisplay{{State: rows.QuotaStateNormal, Windows: []rows.QuotaWindowDisplay{
			{ID: "monthly", State: rows.QuotaStateNormal},
		}}}}
		projection := rows.Projection{Rows: []rows.Row{{ID: "codex", State: rows.StateFresh,
			Surfaces: []rows.Surface{rows.SurfaceDock}, Accounts: []rows.Account{account}}}}
		in := Input{Now: now, Zone: time.UTC, Projection: projection}
		tile := Build(in).Widget.Rows[0]
		if tile.Tile != wire.SurfaceTileAmount || tile.Value != same(tc.want) || tile.Label != text("本月已用", "mo used") ||
			tile.Detail != tile.Label || tile.Unit != (rows.Text{}) || tile.Bar != nil || tile.Reset != nil {
			t.Fatalf("monthly credits %v: %+v", tc.used, tile)
		}
		in.Now = reset
		if tile := Build(in).Widget.Rows[0]; tile.Tile == wire.SurfaceTileAmount {
			t.Fatalf("amount survived reset: %+v", tile)
		}
	}
}

func TestMonthlyCreditsSpeechKeepsAgeAndFailure(t *testing.T) {
	for _, code := range []rows.Code{"", rows.CodeNetwork, rows.CodeLoginExpired} {
		reading := sub{tool: "codex", plan: "pro", age: 45 * time.Minute, failed: string(code),
			windows: []rows.WindowInput{{Kind: "monthly", Limit: "credits", UsedCredits: ptr(12.5), ResetsAt: in(hour)}}}
		tile := at(project(reading), now).Widget.Rows[0]
		if tile.Tile != wire.SurfaceTileKept || tile.SpokenPlain == nil || tile.Speech == nil {
			t.Fatalf("%q: missing kept tile or speech: %+v", code, tile)
		}
		for _, get := range []func(rows.Text) string{func(t rows.Text) string { return t.EN }, func(t rows.Text) string { return t.ZH }} {
			said, plain := get(tile.Spoken), get(*tile.SpokenPlain)
			age := get(tile.Speech.LastRead)
			if age == "" || !strings.Contains(said, age) || !strings.Contains(plain, age) ||
				!strings.Contains(said, "12.5") || strings.Contains(plain, "12.5") {
				t.Errorf("%q: age %q, spoken %q, hidden figures %q", code, age, said, plain)
			}
			if code != "" && (!strings.Contains(said, get(tile.Card.Cause)) || !strings.Contains(plain, get(tile.Card.Cause))) {
				t.Errorf("%q: missing failure in %q", code, said)
			}
			if step := strings.TrimRight(get(tile.Card.NextStep), ".。"); step != "" && (!strings.Contains(said, step) || !strings.Contains(plain, step)) {
				t.Errorf("%q: missing remedy in %q or %q", code, said, plain)
			}
		}
	}
}

func TestCountedUsedUpCardShowsBothReturns(t *testing.T) {
	scene := sceneNamed(t, "card_counted_used_up")
	tiles := scene.Surfaces.Widget.Rows
	if scene.Basis != wire.SurfaceBasisUsed || len(tiles) != 1 || tiles[0].Card == nil {
		t.Fatalf("expected one card counting used: %+v", tiles)
	}
	windows := tiles[0].Card.Windows
	if len(windows) != 2 {
		t.Fatalf("expected both windows: %+v", windows)
	}
	for i, want := range []struct {
		name, detail rows.Text
		emphasis     wire.SurfaceEmphasis
	}{
		{text("周", "Week"), text("1天2时后恢复", "back in 1d 2h"), wire.SurfaceEmphasisDetail},
		{text("5时", "5h"), text("2时后恢复", "back in 2h"), wire.SurfaceEmphasisNone},
	} {
		w := windows[i]
		if w.Name != want.name || w.Value != text("用完", "Used") || w.Unit != (rows.Text{}) ||
			w.Detail != want.detail || w.Emphasis != want.emphasis || w.Bar.Lit != 0 {
			t.Errorf("window %d: %+v, want %+v", i, w, want)
		}
	}
}

// tileText is every fact of a tile that a client draws: state, twin word | word/counted word | value unit/word under it |
// reset | mark | lit cells.
func tileText(row wire.SurfaceRow, get func(rows.Text) string) string {
	reset, bar := "-", "-"
	if row.Reset != nil {
		reset = get(*row.Reset)
	}
	if row.Bar != nil {
		bar = fmt.Sprint(row.Bar.Lit)
		if row.Bar.Needle != nil {
			bar += "|"
		}
	}
	word, figure, flags := get(row.Label), get(row.Value)+get(row.Unit), ""
	if row.Counted != nil {
		word += "/" + get(*row.Counted)
	}
	if under := get(row.Detail); under != "" {
		figure += "/" + under
	}
	if row.Emphasis == wire.SurfaceEmphasisNone {
		flags += " grey"
	}
	if row.MarkDimmed {
		flags += " dimmed"
	}
	if row.NeedsUser {
		flags += " act"
	}
	return fmt.Sprintf("%s: %s, %s, %s, %s, %s, %s%s", row.Tile, get(row.Plan), word, figure, reset, row.Mark, bar, flags)
}

func TestRetainedWalletTileSpeaksItsDrawnBalanceAfterKeyRejection(t *testing.T) {
	kept := wallet
	kept.age = 70 * time.Minute
	kept.failed = string(rows.CodeHTTP401)
	row := at(project(kept), now).Widget.Rows[0]
	if row.Tile != wire.SurfaceTileKept || row.Value != same("$18.46") || !row.NeedsUser {
		t.Fatalf("expected a retained balance after rejection: %+v", row)
	}
	if !strings.Contains(row.Spoken.EN, row.Value.EN) || !strings.Contains(row.Spoken.ZH, row.Value.ZH) {
		t.Fatalf("tile draws %+v but speaks %+v", row.Value, row.Spoken)
	}
	if row.SpokenPlain == nil || strings.Contains(row.SpokenPlain.EN+row.SpokenPlain.ZH, "18.46") {
		t.Fatalf("hidden numbers must stay silent: %+v", row.SpokenPlain)
	}
}

// #3272: the row states every fact of a tile, so the client derives none.
func TestEveryStateOfATileIsStated(t *testing.T) {
	kept := func(s sub, code rows.Code) sub { s.failed, s.age = string(code), 70*time.Minute; return s }
	one := func(w ...rows.WindowInput) sub { return sub{tool: "codex", plan: "pro", windows: w} }
	unknown := week(0, hour)
	unknown.ResetsAt = nil
	old := one(week(34, 4*day))
	old.age = 45 * time.Minute
	oldSpent := one(week(0, 4*day))
	oldSpent.age = 45 * time.Minute
	keptWallet := kept(wallet, rows.CodeHTTP401)
	oldWallet := wallet
	oldWallet.age = 45 * time.Minute
	key := sub{tool: "deepseek", key: true}
	for _, c := range []struct {
		name   string
		sub    sub
		change func(*Input)
		zh, en string
	}{
		{"normal", one(week(34, 4*day)), nil, "normal: , 周, 34%, 4天后, none, 5|", "normal: , wk, 34%, in 4d, none, 5|"},
		{"counted as used", one(week(34, 4*day)), func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "normal: , 周/已用, 66%, 4天后, none, 5|", "normal: , wk/used, 66%, in 4d, none, 5|"},
		{"runs out early", one(runsOut(week(34, 4*day), day)), nil, "normal: , 周, 34%, 4天后, inverted, 5|", "normal: , wk, 34%, in 4d, inverted, 5|"},
		{"used up", one(week(0, 140*hour)), nil, "used_up: , 恢复, 5.9天, -, none, 0|", "used_up: , back, 5.9d, -, none, 0|"},
		{"used up, return unknown", one(unknown), nil, "used_up: , 恢复, —, -, none, 0", "used_up: , back, —, -, none, 0"},
		{"paid use", one(full(week(0, 2*hour))), nil, "paid_use: , 恢复, 2时/超额, -, none, 0|", "paid_use: , back, 2h/Overage, -, none, 0|"},
		{"paid use counted as used", one(full(week(0, 2*hour))), func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "paid_use: , 恢复, 2时/超额, -, none, 0|", "paid_use: , back, 2h/Overage, -, none, 0|"},
		{"paid use, return unknown", one(full(unknown)), nil, "paid_use: , 恢复, —/超额, -, none, 0", "paid_use: , back, —/Overage, -, none, 0"},
		{"old, counted as used", old, func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "kept: , 旧/已用, 66%, -, none, 5| grey", "kept: , old/used, 66%, -, none, 5| grey"},
		{"kept after a failure, counted as used", kept(one(week(34, 4*day)), rows.CodeNetwork), func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "kept: , 旧/已用, 66%, -, none, 5| grey", "kept: , old/used, 66%, -, none, 5| grey"},
		{"kept, the user must act, counted as used", kept(one(week(34, 4*day)), rows.CodeLoginExpired), func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "kept: , 旧/已用, 66%, -, question, 5 grey act", "kept: , old/used, 66%, -, question, 5 grey act"},
		{"wallet kept after a failure, counted as used", keptWallet, func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "kept: , 旧, $18.46/余额, -, question, - grey act", "kept: , old, $18.46/Balance, -, question, - grey act"},
		{"old", old, nil, "kept: , 旧, 34%, -, none, 5| grey", "kept: , old, 34%, -, none, 5| grey"},
		// The return time belongs to a current reading only: an old one keeps its number.
		{"used up, old", oldSpent, nil, "kept: , 旧, 0%, -, none, 0| grey", "kept: , old, 0%, -, none, 0| grey"},
		{"used up, old, counted as used", oldSpent, func(in *Input) { in.Params.Basis = wire.SurfaceBasisUsed }, "kept: , 旧/已用, 100%, -, none, 0| grey", "kept: , old/used, 100%, -, none, 0| grey"},
		{"kept after a failure, nothing to do", kept(one(week(34, 4*day)), rows.CodeNetwork), nil, "kept: , 旧, 34%, -, none, 5| grey", "kept: , old, 34%, -, none, 5| grey"},
		{"kept after a failure, the user must act", kept(one(week(34, 4*day)), rows.CodeLoginExpired), nil, "kept: , 旧, 34%, -, question, 5 grey act", "kept: , old, 34%, -, question, 5 grey act"},
		{"wallet", wallet, nil, "amount: , 余额, $18.46/余额, -, none, -", "amount: , Balance, $18.46/Balance, -, none, -"},
		{"wallet kept after a failure", keptWallet, nil, "kept: , 旧, $18.46/余额, -, question, - grey act", "kept: , old, $18.46/Balance, -, question, - grey act"},
		{"wallet kept after a failure, nothing to do", kept(wallet, rows.CodeNetwork), nil, "kept: , 旧, $18.46/余额, -, none, - grey", "kept: , old, $18.46/Balance, -, none, - grey"},
		{"wallet, old", oldWallet, nil, "kept: , 旧, $18.46/余额, -, none, - grey", "kept: , old, $18.46/Balance, -, none, - grey"},
		{"spend without a balance", key, func(in *Input) { in.SpentToday = map[string]float64{"0000000000000001": 3.4} }, "nothing: 1, , —, -, none, - grey", "nothing: 1, , —, -, none, - grey"},
		{"a balance comes before what was spent", wallet, func(in *Input) { in.SpentToday = map[string]float64{"0000000000000001": 3.4} }, "amount: , 余额, $18.46/余额, -, none, -", "amount: , Balance, $18.46/Balance, -, none, -"},
		{"another account's spend", key, func(in *Input) { in.SpentToday = map[string]float64{"0000000000000002": 3.4} }, "nothing: 1, , —, -, none, - grey", "nothing: 1, , —, -, none, - grey"},
		{"reading", sub{tool: "codex", unread: true}, nil, "reading: , 读取中, , -, none, - grey dimmed", "reading: , Reading, , -, none, - grey dimmed"},
		{"waits for consent", sub{tool: "codex", consent: rows.ConsentUnset}, nil, "add: , 接入, +, -, none, -", "add: , Add, +, -, none, -"},
		{"never read", sub{tool: "codex", never: true, failed: string(rows.CodeNetwork)}, nil, "add: , 接入, +, -, none, -", "add: , Add, +, -, none, -"},
		{"hidden", one(week(34, 4*day)), func(in *Input) { in.Params.Hidden = []string{"0000000000000001"} }, "add: , 已隐藏, —, -, none, -", "add: , Hidden, —, -, none, -"},
	} {
		change := c.change
		if change == nil {
			change = func(*Input) {}
		}
		subs := []sub{c.sub}
		if c.sub.key {
			subs = append(subs, wallet) // a tool without any reading has no place of its own (D76)
		}
		tiles := at(project(subs...), now, change).Widget.Rows
		if len(tiles) != len(subs) {
			t.Errorf("%s: %d tiles", c.name, len(tiles))
			continue
		}
		zh, en := tileText(tiles[0], func(t rows.Text) string { return t.ZH }), tileText(tiles[0], func(t rows.Text) string { return t.EN })
		if zh != c.zh || en != c.en {
			t.Errorf("%s:\n got %s\n     %s\nwant %s\n     %s", c.name, zh, en, c.zh, c.en)
		}
	}
	for state, want := range map[wire.SurfaceState]string{
		wire.SurfaceLoading:    "reading: , Reading, , -, none, - grey dimmed",
		wire.SurfaceUnreadable: "unreadable: , No data, —, -, question, - grey dimmed",
	} {
		if got := tileText(Offline(state).Widget.Rows[0], func(t rows.Text) string { return t.EN }); got != want {
			t.Errorf("without an engine, %s: %s, want %s", state, got, want)
		}
	}
}

// A tile's number may be hidden, and then VoiceOver does not speak it either (#3272).
func TestTheNumberOfATileCanBeLeftUnspoken(t *testing.T) {
	kept := codexOK
	kept.failed, kept.age = string(rows.CodeNetwork), 70*time.Minute
	for _, c := range []struct {
		sub    sub
		number string
		zh, en string
	}{
		{sub: codexOK, number: "64", zh: "Codex，周额度，4天3时后重置，运行中", en: "Codex, weekly quota, resets in 4d 3h, running"},
		{sub: codexOut, number: "1d 2h", zh: "Codex，周额度用完", en: "Codex, weekly quota used up"},
		{sub: wallet, number: "18.46", zh: "DeepSeek API，按量付费", en: "DeepSeek API, pay as you go"},
		{sub: kept, number: "64", zh: "Codex，周额度，4天3时后重置。读不到 · 上次成功 09:20", en: "Codex, weekly quota, resets in 4d 3h. can't read · last ok 09:20"},
	} {
		row := at(project(c.sub), now).Widget.Rows[0]
		if row.SpokenPlain == nil || *row.SpokenPlain != text(c.zh, c.en) || !strings.Contains(row.Spoken.EN, c.number) {
			t.Errorf("%s: %+v, %+v", row.Name.EN, row.Spoken, row.SpokenPlain)
		}
	}
	for _, s := range scenes() {
		for _, row := range s.Surfaces.Widget.Rows {
			has := row.MemberID != "" && row.Value != same("—") || row.Tile == wire.SurfaceTileUsedUp || row.Tile == wire.SurfaceTilePaidUse || row.Tile == wire.SurfaceTileRest
			if s.Name == "nine" && row.Tile == wire.SurfaceTileRest {
				checkRestTilePlainSentence(t, row)
			}
			if (row.SpokenPlain != nil) != has {
				t.Errorf("%s: %s %s, plain %+v", s.Name, row.Tile, row.Name.EN, row.SpokenPlain)
			}
			if row.SpokenPlain != nil && strings.Contains(row.SpokenPlain.EN+row.SpokenPlain.ZH, "%") {
				t.Errorf("%s: a percentage is spoken: %+v", s.Name, row.SpokenPlain)
			}
		}
		for _, row := range s.Surfaces.Glance.Rows {
			if row.Tile != "" || row.Reset != nil || row.Counted != nil || row.NeedsUser || row.SpokenPlain != nil {
				t.Errorf("%s: a Glance row has a tile's facts: %+v", s.Name, row)
			}
		}
	}
}

func checkRestTilePlainSentence(t *testing.T, row wire.SurfaceRow) {
	t.Helper()
	want := text("其余 2 个，有的会提前用完，打开完整面板看它们", "2 more, some run out early, opens the Deck")
	if row.Tile != wire.SurfaceTileRest || row.SpokenPlain == nil || *row.SpokenPlain != want {
		t.Errorf("rest tile %s: plain %+v, want %+v", row.Tile, row.SpokenPlain, want)
	}
}

func TestTheRestTileHasAPlainSentenceWhenCountedAsUsed(t *testing.T) {
	nine := sceneNamed(t, "nine")
	tiles := at(nine.Projection, now, func(in *Input) {
		// Keep the same subscriptions behind +N in both modes.
		for _, row := range nine.Surfaces.Widget.Rows {
			if row.MemberID != "" {
				in.Params.Order = append(in.Params.Order, row.MemberID)
			}
		}
		in.Params.Basis = wire.SurfaceBasisUsed
	}).Widget.Rows
	checkRestTilePlainSentence(t, tiles[len(tiles)-1])
}

// State table, "widget-twins": the user's own name, else the first plan word the other does not have, else the number.
func TestTwinsAreToldApart(t *testing.T) {
	plan := func(tool, plan string) sub {
		return sub{tool: tool, plan: plan, windows: []rows.WindowInput{week(60, 4*day)}}
	}
	words := func(s wire.Surfaces) string {
		out := []string{}
		for _, row := range s.Widget.Rows {
			out = append(out, row.Plan.EN)
		}
		return strings.Join(out, ",")
	}
	for _, c := range []struct {
		name, want string
		subs       []sub
		change     func(*Input)
	}{
		{"one of each provider", ",", []sub{plan("codex", "pro"), plan("claude", "max")}, func(*Input) {}},
		{"the plans", ",Pro,Plus", []sub{plan("codex", "pro"), plan("codex", "plus"), plan("claude", "max")}, func(*Input) {}},
		{"the same plan", "1,2", []sub{plan("codex", "pro"), plan("codex", "pro")}, func(*Input) {}},
		{"the user's own name", "Work,Plus", []sub{plan("codex", "pro"), plan("codex", "plus")}, func(in *Input) {
			in.Params.Aliases = []wire.SurfaceAlias{{MemberID: "0000000000000001", Alias: " Work "}}
		}},
		{"the other one is hidden", "", []sub{plan("codex", "pro"), plan("codex", "plus")}, func(in *Input) { in.Params.Hidden = []string{"0000000000000002"} }},
	} {
		if got := words(at(project(c.subs...), now, c.change)); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}

// #3272: number, bar and return time are those of the previewed instant; an old reading and the lamp stay with now.
func TestATilePreviewsTheAskedInstant(t *testing.T) {
	falls := sub{tool: "codex", plan: "pro", running: true, windows: []rows.WindowInput{runsOut(week(40, 4*day), 2*day)}}
	stays := sub{tool: "codex", plan: "pro", windows: []rows.WindowInput{week(40, 4*day)}}
	two := sub{tool: "codex", plan: "pro", windows: []rows.WindowInput{five(10, hour), week(40, 4*day)}}
	old := stays
	old.age = 45 * time.Minute
	for _, c := range []struct {
		name  string
		sub   sub
		after time.Duration
		want  string
	}{
		{"now", falls, 0, "normal: , wk, 40%, in 4d, inverted, 5|"},
		{"halfway to the run-out", falls, day, "normal: , wk, 20%, in 3d, inverted, 3|"},
		{"run out by then", falls, 3 * day, "used_up: , back, 24h, -, none, 0|"},
		{"started again by then", falls, 5 * day, "normal: , wk, 100%, -, none, 12"},
		{"no pace is known", stays, day, "normal: , wk, 40%, in 3d, none, 5|"},
		{"the short window has started again", two, 2 * hour, "normal: , wk, 40%, in 4d, none, 5|"},
		{"an old reading", old, day, "kept: , old, 40%, -, none, 5| grey"},
	} {
		got := at(project(c.sub), now, func(in *Input) {
			if c.after > 0 {
				in.Params.At = ptr(now.Add(c.after))
			}
		})
		row := got.Widget.Rows[0]
		if text := tileText(row, func(t rows.Text) string { return t.EN }); text != c.want {
			t.Errorf("%s: %s, want %s", c.name, text, c.want)
		}
		if (row.RunningUntil != nil) != c.sub.running {
			t.Errorf("%s: the lamp left with the preview: %v", c.name, row.RunningUntil)
		}
		if plain := at(project(c.sub), now); !slices.EqualFunc(got.Glance.Rows, plain.Glance.Rows, func(a, b wire.SurfaceRow) bool { return a.Spoken == b.Spoken && a.Value == b.Value }) {
			t.Errorf("%s: the preview changed the Glance", c.name)
		}
	}
}

// D943: a kept tile asks the user, with "?", exactly where the class of the cause says that the user must act. The class
// table is the one of the rows; this surface has no list of its own.
func TestAKeptTileAsksExactlyWhereTheUserMustAct(t *testing.T) {
	asks := map[string]bool{"login_expired": true, "http_401": true, "http_403": true, "file_unreadable": true, "keychain_denied": true,
		"timeout": false, "network": false, "http_429": false, "http_5xx": false, "rpc_error": false, "schema_changed": false, "something_new": false}
	for _, tool := range []string{"codex", "claude"} {
		for code, want := range asks {
			kept := sub{tool: tool, plan: "pro", age: 20 * time.Minute, failed: code, windows: []rows.WindowInput{week(34, 4*day)}}
			row := at(project(kept), now).Widget.Rows[0]
			mark := wire.SurfaceMarkNone
			if want {
				mark = wire.SurfaceMarkQuestion
			}
			if row.Tile != wire.SurfaceTileKept || row.NeedsUser != want || row.Mark != mark || row.Value != same("34") || row.Label != text("旧", "old") {
				t.Errorf("%s %s: %+v, want the user asked: %t", tool, code, row, want)
			}
			if failure := project(kept).Rows[0].Accounts[0].LastFailure; failure == nil || (rows.Describe(failure.Code).Class == rows.ClassUserMustAct) != want {
				t.Errorf("%s %s: the class table says otherwise: %+v", tool, code, failure)
			}
		}
	}
}

// #4159: a pay-as-you-go tool without a balance has no number on its tile, but no reading of it is missing. The whole
// sentence VoiceOver reads says how it is paid; where a reading really is missing, it still says that.
func TestATileWithoutABalanceSaysPayAsYouGo(t *testing.T) {
	// A tool without any reading has no place of its own (D76), so another account of its tool stands beside it.
	key := sub{tool: "deepseek", key: true}
	past := now.Add(-time.Second)
	for _, c := range []struct {
		name   string
		subs   []sub
		zh, en string
	}{
		{"no balance", []sub{key, wallet}, "DeepSeek API，1，按量付费", "DeepSeek API, 1, pay as you go"},
		{"a plan without a reading", []sub{{tool: "codex", plan: "prolite"}, codexOK}, "Codex，1，还没有读数", "Codex, 1, no reading yet"},
		{"a balance that is out of date", []sub{{tool: "deepseek", balance: ptr(42.0), keepUntil: &past, before: true}},
			"DeepSeek API，读数已过期", "DeepSeek API, reading is out of date"},
	} {
		row := at(project(c.subs...), now).Widget.Rows[0]
		if row.Tile != wire.SurfaceTileNothing || row.Spoken != text(c.zh, c.en) || row.SpokenPlain != nil {
			t.Errorf("%s: %s, spoken %+v, plain %+v", c.name, row.Tile, row.Spoken, row.SpokenPlain)
		}
	}
}
