package lineup

import (
	"encoding/json"
	"math"
	"os"
	"reflect"
	"testing"
)

type fixture struct {
	Tie   float64 `json:"tie"`
	Cases []struct {
		Name    string `json:"name"`
		Members []struct {
			ID      string   `json:"id"`
			Ability *float64 `json:"ability"`
			Cost    *float64 `json:"cost"`
		} `json:"members"`
		Expect *Lineup `json:"expect"`
	} `json:"cases"`
}

// The Go and JavaScript references share this fixture on display scale 0.3.
func TestMatchesReferenceFixture(t *testing.T) {
	b, err := os.ReadFile("testdata/lineup-v1.json")
	if err != nil {
		t.Fatal(err)
	}
	var f fixture
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	if f.Tie != 1 {
		t.Fatalf("fixture tie = %v, want 1", f.Tie)
	}
	for _, c := range f.Cases {
		t.Run(c.Name, func(t *testing.T) {
			var ms []Member
			for _, m := range c.Members {
				ms = append(ms, Member{ID: m.ID, Ability: m.Ability, Cost: m.Cost})
			}
			got := Compute(ms, f.Tie)
			if (got == nil) != (c.Expect == nil) {
				t.Fatalf("got %v, want %v", got, c.Expect)
			}
			if got == nil {
				return
			}
			want := c.Expect
			if got.Method != want.Method || got.Tie != want.Tie {
				t.Fatalf("method/tie = %s %v, want %s %v", got.Method, got.Tie, want.Method, want.Tie)
			}
			if got.Baseline != want.Baseline || !reflect.DeepEqual(got.Frontier, want.Frontier) {
				t.Fatalf("baseline/frontier = %s %v, want %s %v", got.Baseline, got.Frontier, want.Baseline, want.Frontier)
			}
			if len(got.Steps) != len(want.Steps) {
				t.Fatalf("steps = %v, want %v", got.Steps, want.Steps)
			}
			for i := range got.Steps {
				g, w := got.Steps[i], want.Steps[i]
				if g.From != w.From || g.To != w.To || !near(g.AbilityDelta, w.AbilityDelta) || !near(g.CostRatio, w.CostRatio) {
					t.Fatalf("step %d = %+v, want %+v", i, g, w)
				}
			}
			if len(got.Members) != len(want.Members) {
				t.Fatalf("members = %d, want %d", len(got.Members), len(want.Members))
			}
			for i, g := range got.Members {
				w := want.Members[i]
				if g.ID != w.ID || g.Status != w.Status || !reflect.DeepEqual(g.Tags, w.Tags) || !reflect.DeepEqual(g.DominatedBy, w.DominatedBy) {
					t.Fatalf("member %s = %+v %+v, want %+v %+v", g.ID, g, g.DominatedBy, w, w.DominatedBy)
				}
				if g.Status == "" && (!near(g.Ability, w.Ability) || !near(g.Cost, w.Cost) || !near(g.CostRelative, w.CostRelative)) {
					t.Fatalf("member %s ability/cost/costRelative = %v/%v/%v, want %v/%v/%v", g.ID, g.Ability, g.Cost, g.CostRelative, w.Ability, w.Cost, w.CostRelative)
				}
			}
		})
	}
}

func near(a, b float64) bool { return math.Abs(a-b) <= 1e-9*math.Max(1, math.Abs(b)) }

// The fallback tolerance is the published display-scale tie (#781).
func TestTieIsDisplayScale(t *testing.T) {
	if Tie != 0.815 {
		t.Fatalf("Tie = %v, want 0.815", Tie)
	}
}

func TestBestValue(t *testing.T) {
	member := func(id string, ability, cost float64) Member {
		return Member{ID: id, Ability: &ability, Cost: &cost}
	}
	cases := []struct {
		name    string
		members []Member
		want    map[string][]string
	}{
		{"Zhipu", []Member{
			member("glm-5.3", 32.1, 4.55),
			member("glm-5.3-flash", 27.6, 0.46),
		}, map[string][]string{"glm-5.3": {"strongest"}, "glm-5.3-flash": {"cheapest", "best_value"}}},
		{"Anthropic", []Member{
			member("fable", 55.2, 3.97),
			member("haiku", 31.9, 0.46),
			member("opus", 48.1, 2.5),
			member("sonnet", 41.7, 1.39),
		}, map[string][]string{"fable": {"strongest"}, "sonnet": {"best_value"}}},
		{"Google", []Member{
			member("neon", 55.1, 2.09),
			member("hydrogen", 40.7, 0.92),
		}, map[string][]string{"neon": {"strongest", "best_value"}}},
		{"dominated", []Member{
			member("a", 40, 1),
			member("twin", 40.5, 1.05),
			member("b", 30, 3),
		}, map[string][]string{"a": {"cheapest", "strongest", "best_value"}, "twin": {"equivalent_costlier"}, "b": {"dominated"}}},
		{"equal regret", []Member{
			member("b", 40, 1),
			member("a", 40, 1),
		}, map[string][]string{"a": {"cheapest", "strongest", "best_value"}, "b": {}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			l := Compute(c.members, Tie)
			for id, want := range c.want {
				if got := l.Row(id).Tags; !reflect.DeepEqual(got, want) {
					t.Errorf("%s tags = %v, want %v", id, got, want)
				}
			}
		})
	}
}
