// SPDX-License-Identifier: MIT

// Package contract is the narrow surface a vendor package may depend on (D825 P1). A vendor declares
// its routes and, for each, discovers presence and parses a bounded response. The host (cli/internal/quota)
// assembles vendors, admits consent, owns locks, limits, timeouts and publication, and converts a Reading
// into its own cache types. This package imports nothing from the host and performs no I/O.
package contract

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
)

// MaxResponseBytes bounds the response a Parse call may be given; the host cuts longer bodies first.
const MaxResponseBytes = 1 << 20

// Route is one way a vendor reads an account's quota.
type Route struct {
	// ID is stable and unique: "<namespace>.<route>", lower case.
	ID string
	// Owner is the provider declaring the route, independent of its historical ID namespace.
	Owner string
	// Permission is the consent scope that admits the route; the host checks it, the vendor never does.
	Permission string
	// AdditionalPermissions are conjunctive requirements, never alternative grants.
	AdditionalPermissions []string
	// ConfigSource names where the route's key or login comes from ("" when it needs none, e.g. "env", "zcode").
	ConfigSource string
	// Priority orders a vendor's candidate routes, lowest first. Equal priorities within a vendor are rejected.
	Priority int
	// BudgetGroup names the request budget the route spends; routes of one group share it.
	BudgetGroup string
	// FallbackOn lists the reason codes after which the host may try the next candidate route; any other
	// failure stops the read. Empty means no fallback.
	FallbackOn []string
}

// Provider is a vendor: one package, several routes.
type Provider interface {
	Vendor() string
	Routes() []Route
}

// Presence is what discovery may learn: that a route's inputs exist. It carries no content.
type Presence struct {
	Present bool
	Code    string
}

// Window is one quota window as the vendor reads it. Nil pointers mean the response did not say.
type Window struct {
	Disabled           bool
	ModelIDs           []string
	ScopeName          string
	OtherModel         bool
	ScopeKnown         bool
	Kind               string // five_hour | weekly | monthly | spend | unknown
	Limit              string
	UsedPercent        *float64
	WindowMinutes      int
	ResetsAt           *time.Time
	ResetMode          string     // fixed | rolling | none (a one-time grant) | unknown
	ExpiresAt          *time.Time // when a one-time grant lapses; never a reset
	DurationUnreported bool
	ObservedAt         time.Time
	UsedUSD            *float64
	LimitUSD           *float64
	Requests           *RequestUsage
	OverageAllowed     *bool
}

// RequestUsage preserves independently reported counts and overage.
type RequestUsage struct {
	Used, Limit, Remaining *int64
	Unlimited              bool
	Reason                 string
	Over                   *float64
}

// Card is a reserve of extra resets.
type Card struct {
	Kind      string
	Count     *int
	ExpiresAt *time.Time
}

// Balance is a money or credit balance in the unit the response reports.
type Balance struct {
	Amount                  *float64
	Unit                    string
	Currency, Scope         string
	Unlimited, Exhausted    bool
	ObservedAt              time.Time
	Granted, ToppedUp, Peak *float64
	PeakSince               *time.Time
	Wallets                 []Wallet
}

// Wallet preserves each reported currency.
type Wallet struct {
	Currency          string
	Balance           float64
	Granted, ToppedUp *float64
}

// Reading is the outcome of parsing one bounded response.
type Reading struct {
	Windows []Window
	// PoolKey names the quota pool the windows belong to; "" when the response names none.
	PoolKey        string
	Balance        *Balance
	Cards          []Card
	Plan           string
	ReportedModels []string
	// Binding is evidence that ties the reading to an account (a non-reversible reference, never a credential).
	Binding    string
	ObservedAt time.Time
	// Code is a fixed reason code; empty on success.
	Code string
}

// Reader is implemented by a vendor that can discover and parse. Both calls only receive what the host
// admitted: Discover looks for existence, Parse a body already cut to MaxResponseBytes.
type Reader interface {
	Provider
	Discover(ctx context.Context, routeID string) Presence
	Parse(routeID string, body []byte, now time.Time) Reading
}

var (
	idPattern     = regexp.MustCompile(`^([a-z0-9]+)\.([a-z0-9_]+)$`)
	vendorPattern = regexp.MustCompile(`^[a-z0-9]+$`)
	codePattern   = regexp.MustCompile(`^[a-z0-9_]+$`)
)

// ValidateProvider checks a vendor's declaration without any I/O. It returns every problem found.
func ValidateProvider(p Provider) error {
	if p == nil {
		return errors.New("contract: nil provider")
	}
	vendor := p.Vendor()
	if !vendorPattern.MatchString(vendor) {
		return fmt.Errorf("contract: vendor %q must be lower-case letters and digits", vendor)
	}
	routes := p.Routes()
	if len(routes) == 0 {
		return fmt.Errorf("contract: vendor %s declares no route", vendor)
	}
	var problems []string
	ids := map[string]bool{}
	priorities := map[int]string{}
	for _, r := range routes {
		m := idPattern.FindStringSubmatch(r.ID)
		switch {
		case m == nil:
			problems = append(problems, fmt.Sprintf("route id %q is not <vendor>.<route>", r.ID))
			continue
		case r.Owner != vendor:
			problems = append(problems, fmt.Sprintf("route %s is not owned by vendor %s", r.ID, vendor))
		}
		if ids[r.ID] {
			problems = append(problems, fmt.Sprintf("route %s declared twice", r.ID))
		}
		ids[r.ID] = true
		if r.Permission == "" {
			problems = append(problems, fmt.Sprintf("route %s declares no permission", r.ID))
		}
		seenPermissions := map[string]bool{r.Permission: true}
		for _, permission := range r.AdditionalPermissions {
			if permission == "" || seenPermissions[permission] {
				problems = append(problems, fmt.Sprintf("route %s has an empty or repeated permission", r.ID))
			}
			seenPermissions[permission] = true
		}
		if r.BudgetGroup == "" {
			problems = append(problems, fmt.Sprintf("route %s declares no budget group", r.ID))
		}
		if r.Priority < 0 {
			problems = append(problems, fmt.Sprintf("route %s has a negative priority", r.ID))
		} else if other, dup := priorities[r.Priority]; dup {
			problems = append(problems, fmt.Sprintf("routes %s and %s share priority %d", other, r.ID, r.Priority))
		}
		priorities[r.Priority] = r.ID
		seen := map[string]bool{}
		for _, code := range r.FallbackOn {
			if !codePattern.MatchString(code) || seen[code] {
				problems = append(problems, fmt.Sprintf("route %s fallback code %q is malformed or repeated", r.ID, code))
			}
			seen[code] = true
		}
	}
	if len(problems) == 0 {
		return nil
	}
	sort.Strings(problems)
	return errors.New("contract: " + strings.Join(problems, "; "))
}
