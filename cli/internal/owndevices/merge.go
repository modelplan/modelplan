package owndevices

import (
	"errors"
	"slices"
)

// A missing identity is counted separately even for equal amounts and times.
// UnknownTime is the subset without an agreed timestamp.
type Counts struct {
	Identified, Approximate, UnknownTime int64
}

func (c *Counts) add(r Record) {
	if r.Request == "" {
		c.Approximate += r.Tokens
	} else {
		c.Identified += r.Tokens
	}
	if r.At == 0 {
		c.UnknownTime += r.Tokens
	}
}

type Identity struct{ Subscription, Tool, Request string }
type Report struct {
	Seen      map[string]int64
	Exclusive map[string]Counts
	Shared    Counts // recorded on multiple devices, origin unknown
	Total     Counts
	// Conflicting requests are excluded entirely. Preserve the evidence by device.
	Conflicts map[Identity]map[string][]int64
}

type observation struct {
	record           Record
	device           string
	shared, conflict bool
}

// Merge considers complete snapshots, never increments. No clock, quota
// reset or input order can displace a later device revision. The device
// bound also keeps the largest valid aggregate within int64.
func Merge(snapshots ...Snapshot) (Report, error) {
	latest := map[string]Snapshot{}
	for _, s := range snapshots {
		if err := s.Validate(); err != nil {
			return Report{}, err
		}
		if s.Revision > latest[s.Device].Revision {
			latest[s.Device] = s
		}
		if len(latest) > 16 {
			return Report{}, errors.New("too many devices")
		}
	}
	for _, s := range snapshots {
		best := latest[s.Device]
		if s.Revision == best.Revision && (s.Seen != best.Seen || !slices.Equal(s.Records, best.Records)) {
			return Report{}, errors.New("conflicting snapshots at same revision")
		}
	}
	out := Report{Seen: map[string]int64{}, Exclusive: map[string]Counts{}, Conflicts: map[Identity]map[string][]int64{}}
	add := func(device string, r Record) {
		c := out.Exclusive[device]
		c.add(r)
		out.Exclusive[device] = c
		out.Total.add(r)
	}
	requests := map[Identity]*observation{}
	for device, s := range latest {
		out.Seen[device] = s.Seen
		for _, r := range s.Records {
			if r.Request == "" {
				add(device, r)
				continue
			}
			id := Identity{r.Subscription, r.Tool, r.Request}
			prev := requests[id]
			if prev == nil {
				requests[id] = &observation{record: r, device: device}
				continue
			}
			if prev.record.Tokens != r.Tokens {
				prev.conflict = true
			}
			if prev.record.At != r.At {
				prev.record.At = 0
			}
			if device != prev.device {
				prev.shared = true
			}
		}
	}
	for id, v := range requests {
		switch {
		case v.conflict:
			out.Conflicts[id] = map[string][]int64{}
		case v.shared:
			out.Shared.add(v.record)
			out.Total.add(v.record)
		default:
			add(v.device, v.record)
		}
	}
	if len(out.Conflicts) > 0 {
		for device, s := range latest {
			for _, r := range s.Records {
				if amounts := out.Conflicts[Identity{r.Subscription, r.Tool, r.Request}]; amounts != nil {
					amounts[device] = append(amounts[device], r.Tokens)
				}
			}
		}
	}
	return out, nil
}
