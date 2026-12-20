package quota

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

// Shared by the readers that have a second budget file in addition to readerAttempt.
// Both original files use schema 1. The reservation ID is optional for existing files.
type readBudget struct {
	SchemaVersion int       `json:"schemaVersion"`
	NextAttemptAt time.Time `json:"nextAttemptAt"`
	Reservation   string    `json:"reservation,omitempty"`
}

var errReadBudget = errors.New("usage budget unavailable")

func readReadBudget(path string) (readBudget, []byte, error) {
	b, status := readBounded(path, 4096)
	if status == "missing" {
		return readBudget{SchemaVersion: 1}, nil, nil
	}
	var budget readBudget
	if status != "" || json.Unmarshal(b, &budget) != nil || budget.SchemaVersion != 1 {
		return readBudget{}, nil, errReadBudget
	}
	return budget, b, nil
}

func readBudgetDue(path string, now time.Time) bool {
	budget, _, err := readReadBudget(path)
	return err == nil && !now.Before(budget.NextAttemptAt)
}

func writeReadBudget(path string, budget readBudget) error {
	if os.MkdirAll(filepath.Dir(path), 0o700) != nil {
		return errReadBudget
	}
	b, _ := json.Marshal(budget)
	if writeAtomic(path, append(b, '\n')) != nil {
		return errReadBudget
	}
	return nil
}

// The caller holds native.lock across reserve, finish and settlement, including
// when the same file is used by two routes or two providers.
type budgetReservation struct {
	path, id string
	prior    []byte
}

func reserveReadBudget(path string, next time.Time) (*budgetReservation, error) {
	_, prior, err := readReadBudget(path)
	if err != nil {
		return nil, err
	}
	r := &budgetReservation{path: path, id: rand.Text(), prior: prior}
	if err := writeReadBudget(path, readBudget{SchemaVersion: 1, NextAttemptAt: next.UTC(), Reservation: r.id}); err != nil {
		return nil, err
	}
	return r, nil
}

func (r *budgetReservation) finish(next time.Time) error {
	if r == nil {
		return nil
	}
	budget, _, err := readReadBudget(r.path)
	if err != nil || budget.Reservation != r.id {
		return err
	}
	budget.NextAttemptAt = next.UTC()
	return writeReadBudget(r.path, budget)
}

func (r *budgetReservation) release() {
	if r == nil {
		return
	}
	budget, _, err := readReadBudget(r.path)
	if err != nil || budget.Reservation != r.id {
		return
	}
	if r.prior == nil {
		_ = os.Remove(r.path)
		return
	}
	_ = writeAtomic(r.path, r.prior)
}
