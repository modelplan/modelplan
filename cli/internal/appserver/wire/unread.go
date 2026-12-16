// SPDX-License-Identifier: MIT
package wire

import "time"

const UnreadRecordLimit = 128

// UnreadState is the live set shared by the Widget, menu bar, Deck and Glance.
type UnreadState struct {
	Records []UnreadRecord `json:"records" schema:"maxItems=128"`
}

// UnreadRecord identifies one occurrence of an admitted condition. Its ID can
// only acknowledge that occurrence, even if the condition later returns.
type UnreadRecord struct {
	ID              string         `json:"id" schema:"pattern=^[a-f0-9]{32}$,maxLength=32"`
	Source          string         `json:"source" schema:"minLength=1,maxLength=32"`
	SubscriptionRef string         `json:"subscriptionRef" schema:"pattern=^[a-f0-9]{16}$,maxLength=16"`
	WindowID        string         `json:"windowId" schema:"minLength=1,maxLength=128"`
	Severity        UnreadSeverity `json:"severity"`
	ExpiresAt       time.Time      `json:"expiresAt"`
}

// UnreadAcknowledgeParams carries the IDs captured when the list was opened.
type UnreadAcknowledgeParams struct {
	IDs []string `json:"ids" schema:"minItems=1,maxItems=128,uniqueItems=true"`
}
