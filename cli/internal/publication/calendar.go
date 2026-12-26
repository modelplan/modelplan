// SPDX-License-Identifier: MIT
package publication

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"slices"
	"time"

	"github.com/modelplan/modelplan/cli/internal/digest"
	"github.com/modelplan/modelplan/cli/internal/store"
)

// calendarBudget bounds each calendar component as fetched, unpacked and cached.
const calendarBudget = 8 << 20

// errNoCalendar: the publication carries no calendar this version could read, which is not a refusal.
var errNoCalendar = errors.New("calendar: unavailable")

func supplement(m manifest, name string, b []byte) (json.RawMessage, error) {
	ref := m.Components[name]
	if len(b) > calendarBudget {
		return nil, calendarRefusal(CalendarTooLarge)
	}
	if int64(len(b)) != ref.Bytes || sum(b) != ref.Hash {
		return nil, calendarRefusal(CalendarMismatch)
	}
	var envelope struct {
		SchemaVersion int               `json:"schemaVersion"`
		Kind          string            `json:"kind"`
		Dependencies  map[string]string `json:"dependencies"`
		Data          json.RawMessage   `json:"data"`
	}
	if (ref.SchemaVersion != 1 && ref.SchemaVersion != 2) || json.Unmarshal(b, &envelope) != nil ||
		envelope.SchemaVersion != ref.SchemaVersion || envelope.Kind != name || len(envelope.Data) == 0 {
		return nil, calendarRefusal(CalendarUnreadable)
	}
	expected := []string{"plans"}
	if name == "calendar" {
		expected = append(expected, "rules")
	}
	if len(envelope.Dependencies) != len(expected) {
		return nil, calendarRefusal(CalendarMismatch)
	}
	for _, dependency := range expected {
		if envelope.Dependencies[dependency] != m.Components[dependency].Hash {
			return nil, calendarRefusal(CalendarMismatch)
		}
	}
	if envelope.SchemaVersion == 2 {
		return expandCalendarTable(envelope.Data)
	}
	return envelope.Data, nil
}

// publishedSupplement is the manifest's size check, made before anything is read or fetched.
func publishedSupplement(m manifest, name string) error {
	ref := m.Components[name]
	if ref.Bytes <= 2 || (ref.SchemaVersion != 1 && ref.SchemaVersion != 2) {
		return errNoCalendar
	}
	if ref.Bytes > calendarBudget {
		return calendarRefusal(CalendarTooLarge)
	}
	return nil
}

func readSupplement(s *store.Store, m manifest, name string) ([]byte, error) {
	if err := publishedSupplement(m, name); err != nil {
		return nil, err
	}
	f, err := os.Open(s.ObjectPath(m.Components[name].Hash))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	b, err := io.ReadAll(io.LimitReader(f, calendarBudget+1))
	if err != nil {
		return nil, err
	}
	return b, nil
}

// syncCalendar is best effort. An unavailable optional calendar never discards
// a valid client; it simply leaves the next rate unknown outside its horizon.
// A calendar this version refuses is noted, so that a later read can say why.
func (c *Client) syncCalendar(ctx context.Context, m manifest, keep map[string]bool) {
	err := c.fetchCalendar(ctx, m, keep)
	var refused calendarRefusal
	switch {
	case err == nil:
		_ = c.Store.PutCalendarRefusal(nil)
	case errors.As(err, &refused):
		noteCalendarRefusal(c.Store, m, refused)
	}
}

func (c *Client) fetchCalendar(ctx context.Context, m manifest, keep map[string]bool) error {
	data := map[string]json.RawMessage{}
	objects := map[string][]byte{}
	for _, name := range []string{"rules", "calendar"} {
		ref := m.Components[name]
		if err := publishedSupplement(m, name); err != nil {
			return err
		}
		b, err := readSupplement(c.Store, m, name)
		var payload json.RawMessage
		if err == nil {
			payload, err = supplement(m, name, b)
		}
		if err != nil {
			b, _, _, err = c.getLimit(ctx, "/publications/objects/"+ref.Hash+".json", "", calendarBudget)
			if errors.Is(err, errResponseTooLarge) || errors.Is(err, errStorageBudget) {
				return calendarRefusal(CalendarTooLarge)
			}
			if err != nil {
				return err
			}
			payload, err = supplement(m, name, b)
			if err != nil {
				return err
			}
		}
		data[name], objects[name] = payload, b
	}
	if _, _, _, err := digest.CalendarIntervals(data["rules"], data["calendar"]); err != nil {
		return calendarRefusal(CalendarUnreadable)
	}
	for name, b := range objects {
		ref := m.Components[name]
		if c.Store.PutObject(ref.Hash, b) == nil {
			keep[ref.Hash] = true
		}
	}
	return nil
}

func loadCalendar(s *store.Store, m manifest) ([]digest.MultiplierWindow, time.Time, time.Time, error) {
	payload := map[string]json.RawMessage{}
	for _, name := range []string{"rules", "calendar"} {
		b, err := readSupplement(s, m, name)
		if err != nil {
			return nil, time.Time{}, time.Time{}, err
		}
		if payload[name], err = supplement(m, name, b); err != nil {
			return nil, time.Time{}, time.Time{}, err
		}
	}
	intervals, from, to, err := digest.CalendarIntervals(payload["rules"], payload["calendar"])
	if err != nil {
		err = calendarRefusal(CalendarUnreadable)
	}
	return intervals, from, to, err
}

// attachCalendar adds the cached calendar to d. When the publication's calendar was refused it adds nothing
// and returns why; a calendar that is merely not there returns "".
func attachCalendar(s *store.Store, m manifest, d *digest.Digest) string {
	intervals, from, to, err := loadCalendar(s, m)
	if err != nil {
		var refused calendarRefusal
		switch {
		case errors.As(err, &refused):
			return string(refused)
		case errors.Is(err, errNoCalendar):
			return ""
		}
		return notedCalendarRefusal(s, m)
	}
	scoped := []digest.MultiplierWindow{}
	for _, interval := range intervals {
		if len(interval.PlanIDs) > 0 {
			scoped = append(scoped, interval)
			continue
		}
		// Raw calendar rules may name plans only through published timeRules.
		// Keep each generation separate rather than inventing an all-plan scope.
		if d.PlanMetering == nil {
			continue
		}
		for _, plan := range d.PlanMetering.Plans {
			if !slices.Contains(plan.TimeRules, interval.RuleID) || len(interval.Generations) > 0 && !slices.Contains(interval.Generations, plan.Generation) {
				continue
			}
			bound := interval
			bound.PlanIDs = []string{plan.PlanID}
			if plan.Generation != "" {
				bound.Generations = []string{plan.Generation}
			}
			scoped = append(scoped, bound)
		}
	}
	d.CalendarIntervals, d.CalendarFrom, d.CalendarTo = scoped, from, to
	return ""
}

// Backfill an older cache on an explicit/interval sync even if the pointer did
// not change. Cache-only Load never fetches or writes a missing supplement.
func (c *Client) syncCachedCalendar(ctx context.Context, st store.State, displayed bool) {
	if m, ok := calendarManifest(c.Store, st, displayed); ok {
		c.syncCalendar(ctx, m, map[string]bool{})
	}
}

func calendarManifest(s *store.Store, st store.State, displayed bool) (manifest, bool) {
	var m manifest
	mb, err := readManifest(s, st.PublicationID, st.ManifestHash, displayed)
	if err != nil {
		return m, false
	}
	ok := json.Unmarshal(mb, &m) == nil && m.PublicationID == st.PublicationID
	return m, ok
}

// LoadWindows is the cache-only public calendar view. Ordinary publication,
// quota, hook and status-line reads do not parse the larger supplement.
func LoadWindows(s *store.Store) (*digest.Digest, store.State, error) {
	d, st, err := Load(s)
	if err != nil {
		return d, st, err
	}
	if m, ok := calendarManifest(s, st, true); ok {
		d.CalendarRefusal = attachCalendar(s, m, d)
	}
	return d, st, nil
}
