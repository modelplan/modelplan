package advise

import (
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

// Brief is what the model is handed at the start of a task (the first prompt of a thread): the
// models it could suggest, the current model's effort ladder and the quota headroom. The model
// judges the task; the rules only supply the closed set of published options and their
// arithmetic. Nothing here changes a setting.
type Brief struct {
	Harness string `json:"harness"` // claude-code | codex
	// The publication the options come from, so the model can say how current they are.
	Publication string `json:"publication,omitempty"`
	PublishedAt string `json:"publishedAt,omitempty"`
	Model       string `json:"model,omitempty"` // current model name, when resolved
	Effort      string `json:"effort,omitempty"`
	AtRec       bool   `json:"atRecommended"`
	// EffortKnown: the thread's effort was read; otherwise the ladder is against ★.
	EffortKnown bool         `json:"effortKnown"`
	Headroom    string       `json:"headroom,omitempty"`
	Window      string       `json:"window,omitempty"`
	Remaining   *float64     `json:"remainingPercent,omitempty"`
	ResetsIn    *int         `json:"resetsInMinutes,omitempty"`
	Models      []BriefModel `json:"models"`
	Ladder      []BriefStep  `json:"ladder,omitempty"`
	// Default is the configuration for ordinary tasks: the published best value at ★, unless
	// it scores more than defaultFloorTies ties below the strongest, then the strongest at ★.
	Default       *BriefModel `json:"default,omitempty"`
	DefaultReason string      `json:"defaultReason,omitempty"` // best_value | strongest
	AtDefault     bool        `json:"atDefault,omitempty"`
	DefaultLadder []BriefStep `json:"defaultLadder,omitempty"` // when the thread is on another model
	Speed         *Speed      `json:"speed,omitempty"`
	// Plan: the declared plan paying for a model on another vendor's endpoint, and what it
	// charges for each model it meters now.
	Plan           *Plan            `json:"plan,omitempty"`
	PlanRates      []PlanRate       `json:"planRates,omitempty"`
	BillingContext []BillingContext `json:"billingContext,omitempty"`
}

type BriefModel struct {
	Name         string   `json:"name"`
	Rec          string   `json:"rec"`
	Ability      float64  `json:"ability"`
	CostRelative float64  `json:"costRelative"`
	Tags         []string `json:"tags,omitempty"`
	Skip         bool     `json:"skip,omitempty"` // dominated or equivalent but costlier
}

// defaultFloor: how far below the strongest the best value may score and still be the default.
// defaultFloorTies: the floor is 3 lineup ties (3 points on the old scale where tie is 1, 2.445 on the 0.4
// display scale where tie is 0.815), so it follows the publication's scale; #781.
const defaultFloorTies = 3.0

// floorEpsilon absorbs binary rounding in the published scores: 21.960 - 19.515 is 2.4450000000000003, yet the gap
// is exactly 3 ties and the best value keeps the default (strictly more than the floor switches).
const floorEpsilon = 1e-9

type BriefStep struct {
	Label        string   `json:"label"`
	Recommended  bool     `json:"recommended,omitempty"`
	Current      bool     `json:"current,omitempty"`
	AbilityDelta *float64 `json:"abilityDelta"`
	CostRatio    *float64 `json:"costRatio"`
}

// TaskStart builds the brief for a harness account; nil without publication data for it. The
// report supplies the declared plan when the session runs another vendor's model (Link).
func TaskStart(a *quota.Account, r quota.Report, d *digest.Digest, now time.Time) *Brief {
	hn := harnessOf(a.Source)
	if d == nil || hn == "" {
		return nil
	}
	eff, plan := Link(a, r, d)
	a = &eff
	// Spend needs a fresh reading of the window that decides it too (#4078). With an old or kept
	// account reading the verdict stays as the windows give it.
	if w := deciding(a); a.Headroom == "spend" && a.ReadingFreshAt(now) && (w == nil || !freshForSurplus(a, w, now)) {
		a.Headroom = "unknown"
	}
	b := &Brief{Harness: hn, Headroom: a.Headroom, Publication: d.PublicationID, PublishedAt: d.PublishedAt, Plan: plan}
	if plan != nil {
		b.PlanRates = plan.Rates(hn, now)
	}
	cfg := current(a, d)
	cfg.plan, cfg.now = plan, now
	if w := deciding(a); w != nil {
		b.Window, b.Remaining, b.ResetsIn = w.Kind, w.RemainingPercent, w.ResetsInMinutes
	}
	dev := "openai"
	switch {
	case cfg.model != nil && cfg.model.ViaEndpoint(hn):
		dev = cfg.model.DeveloperID // e.g. GLM through Z.ai: its own lineup, not Claude's
	case hn == "claude-code":
		dev = "anthropic"
	}
	var models []*digest.Model
	floor := defaultFloorTies * tie(d.Lineup(dev))
	if l := d.Lineup(dev); l != nil {
		for _, r := range l.Members {
			m := d.Model(r.ID)
			if m == nil || r.Status != "" || len(m.HarnessIDs[hn]) == 0 {
				continue
			}
			rec := m.Rec()
			label := m.Recommended
			if rec != nil {
				label = rec.Label
			}
			b.Models = append(b.Models, BriefModel{Name: m.Name, Rec: label, Ability: r.Ability, CostRelative: r.CostRelative, Tags: r.Tags,
				Skip: r.DominatedBy != nil || r.Has("dominated") || r.Has("equivalent_costlier")})
			models = append(models, m)
		}
	}
	b.BillingContext = Billing(d, r, models, now)
	if len(b.Models) == 0 {
		return nil
	}
	best, strong := -1, -1
	for i, m := range b.Models {
		if m.Skip {
			continue
		}
		if best < 0 && contains(m.Tags, "best_value") {
			best = i
		}
		if strong < 0 && contains(m.Tags, "strongest") {
			strong = i
		}
	}
	def := best
	b.DefaultReason = "best_value"
	if best < 0 || (strong >= 0 && b.Models[strong].Ability-b.Models[best].Ability > floor+floorEpsilon) {
		def, b.DefaultReason = strong, "strongest"
	}
	var defModel *digest.Model
	if def >= 0 {
		x := b.Models[def]
		b.Default, defModel = &x, models[def]
	} else {
		b.DefaultReason = ""
	}
	if cfg.model != nil && cfg.cur != nil {
		b.EffortKnown = a.Harness.Effort != "" && cfg.model.Effort(a.Harness.Effort) != nil
		b.Model, b.Effort, b.AtRec = cfg.model.Name, cfg.cur.Label, cfg.cur == cfg.rec && b.EffortKnown
		if !b.EffortKnown {
			b.Effort = ""
		}
		b.Ladder = ladder(cfg.model, cfg.rec, cfg.cur, plan)
		b.AtDefault = defModel != nil && cfg.model.ID == defModel.ID && b.AtRec
		if a.Headroom == "spend" {
			b.Speed = quotaSpeed(cfg, d, a.Source)
		}
	}
	if defModel != nil && (cfg.model == nil || cfg.model.ID != defModel.ID) {
		b.DefaultLadder = ladder(defModel, defModel.Rec(), defModel.Rec(), plan)
	}
	return b
}

// ladder: every effort of m against base. Within one model a plan charges in step with the API
// price, except per request (every effort costs the same) and unpublished rates (unknown).
func ladder(m *digest.Model, rec, base *digest.Effort, plan *Plan) []BriefStep {
	var out []BriefStep
	for i := range m.Efforts {
		e := &m.Efforts[i]
		s := BriefStep{Label: e.Label, Recommended: e == rec, Current: e == base}
		s.AbilityDelta, s.CostRatio = ratio(e, base, true)
		if plan != nil && plan.Basis == digest.BasisRequest && s.CostRatio != nil {
			one := 1.0
			s.CostRatio = &one
		} else if plan != nil && plan.Basis != digest.BasisAPI && plan.Basis != digest.BasisTariff && plan.Basis != digest.BasisRelative && plan.Basis != digest.BasisPool {
			s.CostRatio = nil
		}
		out = append(out, s)
	}
	return out
}

// Once reports whether key is new, and remembers it (for "once per thread" context).
func (s *State) Once(key string, now time.Time) bool {
	if _, ok := s.Seen[key]; ok {
		return false
	}
	s.Seen[key] = now.UTC()
	s.changed = true
	return true
}
