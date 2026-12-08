// SPDX-License-Identifier: MIT
package consent

import "os"

// Gate is the authority one credential read runs under (AUD-02/AUD-03 design I1): the consent fence
// the read was admitted at, the credential scope it reads under, and the capture stamp the reading it
// produces would carry. Live checks all three on ONE load of the store, so a revoke and a re-grant
// between admission and the read (the fence moves) cannot revive an older admission.
type Gate struct {
	Fence Fence
	Scope string
	Stamp *CaptureStamp
}

// Live: the store still has Fence, Scope is allowed in the current mode, and Stamp is still admitted
// for Scope. Callers check it immediately before opening a credential source and again once the bytes
// are in memory; a false second check discards them.
func (g Gate) Live() bool {
	if g.Scope == "" || g.Stamp == nil || g.Stamp.Scope != g.Scope {
		return false
	}
	s, err := Load(Path())
	if err != nil || s.Fence() != g.Fence {
		return false
	}
	return s.AllowsScope(g.Scope, s.Effective(os.Getenv("MODELPLAN_READERS"))) && s.CaptureAllowed(g.Stamp, g.Scope)
}
