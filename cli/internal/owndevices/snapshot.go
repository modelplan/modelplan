// Package owndevices studies sharing recorded tokens independently of transport.
package owndevices

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
)

const (
	MaxBytes   = 4 << 20
	MaxRecords = 20000
	maxTime    = 253402300799
)

// Use a common random subscription alias only for explicitly matched accounts.
func NewAlias() string {
	var b [16]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func validAlias(s string) bool {
	if len(s) != 32 {
		return false
	}
	for _, c := range s {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	return true
}

// Each revision replaces the previous snapshot. From and Through bound
// observed records without implying continuous coverage. Times are Unix
// seconds, zero means unknown. Seen is the publication time.
type Snapshot struct {
	Version             int
	Device              string
	Revision            uint64
	Seen, From, Through int64
	Records             []Record
}

// Request is an opaque digest, empty for approximate records. V1 omits
// model labels because local labels can be user-defined.
type Record struct {
	Subscription, Tool, Request string
	At, Tokens                  int64
}

var ErrInvalid = errors.New("invalid own-device snapshot")

func bounds(records []Record) (first, last int64) {
	for _, r := range records {
		if r.At > 0 && (first == 0 || r.At < first) {
			first = r.At
		}
		last = max(last, r.At)
	}
	return
}

func (s Snapshot) Validate() error {
	if s.Version != 1 || !validAlias(s.Device) || s.Revision == 0 || s.Seen <= 0 || s.Seen > maxTime ||
		s.Records == nil || len(s.Records) > MaxRecords {
		return ErrInvalid
	}
	for _, r := range s.Records {
		if r.Tool != "claude-code" && r.Tool != "codex" || !validAlias(r.Subscription) || r.Request != "" && !validAlias(r.Request) ||
			r.Tokens <= 0 || r.Tokens > 1e12 || r.At < 0 || r.At > maxTime {
			return ErrInvalid
		}
	}
	first, last := bounds(s.Records)
	if s.From != first || s.Through != last {
		return ErrInvalid
	}
	return nil
}

func Encode(s Snapshot) ([]byte, error) {
	if err := s.Validate(); err != nil {
		return nil, err
	}
	b, err := json.Marshal(s)
	if len(b) > MaxBytes {
		return nil, ErrInvalid
	}
	return b, err
}

// V1 requires compact JSON in declaration order. Re-encoding also rejects
// duplicate, case-folded, missing and null fields.
func Decode(b []byte) (Snapshot, error) {
	var s Snapshot
	if len(b) > MaxBytes || bytes.Count(b, []byte("{")) > MaxRecords+1 || bytes.Count(b, []byte(",")) > 6+5*MaxRecords || json.Unmarshal(b, &s) != nil {
		return Snapshot{}, ErrInvalid
	}
	canonical, err := Encode(s)
	if err != nil || !bytes.Equal(b, canonical) {
		return Snapshot{}, ErrInvalid
	}
	return s, nil
}
