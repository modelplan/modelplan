// SPDX-License-Identifier: MIT
package speed

// ShareState says whether a session's share of the tokens can be stated (#4252).
type ShareState string

const (
	ShareKnown           ShareState = "known"
	ShareUnderOnePercent ShareState = "under-one-percent"
	ShareTotalIncomplete ShareState = "total-incomplete" // part of the tokens in the range is not known: no share
	ShareAccountUnknown  ShareState = "account-unknown"  // nothing says whose session it is: no share
)

// TokenShare is a session's part of the tokens counted in the same range, never of a quota. Percent is a whole number
// from 1 to 100, set only when State is known.
type TokenShare struct {
	State   ShareState `json:"state"`
	Percent int        `json:"percent"`
}

// tokenShare states tokens as a part of base. It reads 100 only when the session is the whole base.
func tokenShare(tokens, base TokenSums) TokenShare {
	if !tokens.Complete || !base.Complete || base.Total <= 0 {
		return TokenShare{State: ShareTotalIncomplete}
	}
	part := float64(tokens.Total) / float64(base.Total)
	if part < 0.01 {
		return TokenShare{State: ShareUnderOnePercent}
	}
	percent := int(part*100 + 0.5)
	if percent >= 100 && tokens.Total < base.Total {
		percent = 99
	}
	return TokenShare{State: ShareKnown, Percent: percent}
}

// stateShares sets each session's share of all tokens in the window and of its subscription's. all is the window's total,
// with the background reviews and the use under no session; a subscription's base is what its bindings count.
func stateShares(sessions []UsageRow, all TokenSums, bindings []UsageBinding) {
	bySubscription := map[string]TokenSums{}
	for _, b := range bindings {
		if b.SubscriptionRef == "" {
			continue
		}
		sum, ok := bySubscription[b.SubscriptionRef]
		if !ok {
			sum.Complete = true
		}
		sum.merge(b.Tokens)
		bySubscription[b.SubscriptionRef] = sum
	}
	for i := range sessions {
		s := &sessions[i]
		if s.SubscriptionRef == nil {
			s.ShareOfAll = TokenShare{State: ShareAccountUnknown}
			continue
		}
		s.ShareOfAll = tokenShare(s.Tokens, all)
		own := tokenShare(s.Tokens, bySubscription[*s.SubscriptionRef])
		s.ShareOfSubscription = &own
	}
}
