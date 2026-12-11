// SPDX-License-Identifier: MIT
package quota

import (
	"context"
	"encoding/json"
	"time"

	"github.com/modelplan/modelplan/cli/internal/consent"
)

// readerAdapter is the contract for native quota providers. Discovery returns
// only paths or process metadata. Read supplies the existing admitted collector
// and ParseWindows returns window facts or a bounded reader error code.
type readerAdapter interface {
	Detect(context.Context) adapterTarget
	ConsentScope() string
	DiagnosticRoute() string
	Read() *nativeReader
	ParseWindows(json.RawMessage, time.Time) codexbarEntry
}

type adapterTarget struct {
	profiles []ReaderProfile
	runtime  string
	servers  []AntigravityServer
}

var readerAdapters = map[string]readerAdapter{}

func registerReaderAdapter(adapter readerAdapter) {
	scope, ok := consent.Definition(adapter.ConsentScope())
	if !ok || scope.Class == consent.Local {
		panic("invalid reader adapter scope")
	}
	if readerAdapters[scope.Tool] != nil {
		panic("duplicate reader adapter")
	}
	readerAdapters[scope.Tool] = adapter
	nativeReaders[scope.Tool] = adapter.Read()
}
