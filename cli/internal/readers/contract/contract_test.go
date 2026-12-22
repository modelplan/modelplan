// SPDX-License-Identifier: MIT
package contract

import (
	"strings"
	"testing"
)

type fake struct {
	vendor string
	routes []Route
}

func (f fake) Vendor() string  { return f.vendor }
func (f fake) Routes() []Route { return f.routes }

func good(id string, priority int) Route {
	return Route{ID: id, Owner: strings.SplitN(id, ".", 2)[0], Permission: "x.runtime_usage", BudgetGroup: "x.runtime", Priority: priority}
}

func TestD825_P1_ContractAcceptsSeveralRoutesOfOneVendor(t *testing.T) {
	p := fake{"x", []Route{good("x.a", 1), good("x.b", 2), {Owner: "x", ID: "x.c", Permission: "x.local_history", BudgetGroup: "x.local", Priority: 3, FallbackOn: []string{"not_found"}}}}
	if err := ValidateProvider(p); err != nil {
		t.Fatal(err)
	}
}

func TestD825_P1_ContractRejectsMalformedDeclarations(t *testing.T) {
	cases := map[string]fake{
		"no routes":          {"x", nil},
		"bad vendor":         {"X-1", []Route{good("x.a", 1)}},
		"id outside vendor":  {"x", []Route{good("y.a", 1)}},
		"id shape":           {"x", []Route{good("x", 1)}},
		"duplicate id":       {"x", []Route{good("x.a", 1), good("x.a", 2)}},
		"no permission":      {"x", []Route{{Owner: "x", ID: "x.a", BudgetGroup: "g"}}},
		"no budget group":    {"x", []Route{{Owner: "x", ID: "x.a", Permission: "p"}}},
		"negative priority":  {"x", []Route{good("x.a", -1)}},
		"equal priority":     {"x", []Route{good("x.a", 1), good("x.b", 1)}},
		"malformed fallback": {"x", []Route{{Owner: "x", ID: "x.a", Permission: "p", BudgetGroup: "g", FallbackOn: []string{"Not Found"}}}},
		"repeated fallback":  {"x", []Route{{Owner: "x", ID: "x.a", Permission: "p", BudgetGroup: "g", FallbackOn: []string{"a", "a"}}}},
	}
	for name, p := range cases {
		if err := ValidateProvider(p); err == nil || !strings.HasPrefix(err.Error(), "contract:") {
			t.Errorf("%s: accepted (%v)", name, err)
		}
	}
	if ValidateProvider(nil) == nil {
		t.Error("nil provider accepted")
	}
}

func TestExplicitRouteOwner(t *testing.T) {
	p := fake{"zai", []Route{{ID: "zcode.signin", Owner: "zai", Permission: "zai.account_usage.saved_login", BudgetGroup: "zai", Priority: 1}}}
	if err := ValidateProvider(p); err != nil {
		t.Fatal(err)
	}
	p.routes[0].Owner = "zcode"
	if err := ValidateProvider(p); err == nil {
		t.Fatal("accepted a different owner")
	}
}
