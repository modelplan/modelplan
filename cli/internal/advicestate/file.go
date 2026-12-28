// SPDX-License-Identifier: MIT

// Package advicestate shares the advice file and its lock between the advisor
// and quota cleanup, which cannot import the advisor.
package advicestate

import (
	"errors"
	"os"
	"path/filepath"
)

var ErrStateBusy = errors.New("advice state busy")

func Path(cache string) string {
	return filepath.Join(cache, "observed", "advice.json")
}

// Write replaces the file while its lock is held.
func Write(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".advice-*")
	if err != nil {
		return err
	}
	_, err = f.Write(append(data, '\n'))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}
