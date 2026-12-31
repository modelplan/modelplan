// SPDX-License-Identifier: MIT
package consent

import "strings"

// BackendDropped marks a tool record whose saved helper selection was dropped as the store was
// read (#2539). It grants nothing, and, being a backend other than native, it keeps the tool's
// undecided default scopes closed until the user decides again.
const BackendDropped = "dropped"

// helperBackend: the two names earlier versions stored for the removed helper reader.
func helperBackend(backend string) bool { return backend == "codexbar" || backend == "codexbar-compat" }

// RetiredHelperScope reports a scope earlier versions saved for the removed helper reader. It grants
// nothing; an erase still takes what it stored.
func RetiredHelperScope(id string) bool {
	_, path, ok := strings.Cut(id, ".")
	return ok && (path == "account_usage.codexbar" || path == "account_usage.browser_session")
}

// dropHelperSelections makes a saved helper selection count as not connected. An allowed one
// becomes no decision, so the tool asks for consent for its own reader; a refusal stays a refusal.
// The helper's own scope records go. Other scopes, such as local history, are left as they are.
func dropHelperSelections(s *State) {
	for tool, r := range s.Tools {
		if !helperBackend(r.Backend) {
			continue
		}
		if r.Backend = ""; r.Allowed {
			r.Backend = BackendDropped
		}
		r.Allowed, r.ReaderID, r.BrowserSession = false, "", false
		s.Tools[tool] = r
	}
	for id := range s.Scopes {
		if RetiredHelperScope(id) {
			delete(s.Scopes, id)
		}
	}
}
