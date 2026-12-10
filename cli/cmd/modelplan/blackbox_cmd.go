// SPDX-License-Identifier: MIT
package main

import (
	"errors"
	"fmt"
	"io"
	"time"

	"github.com/modelplan/modelplan/cli/internal/blackbox"
	"github.com/modelplan/modelplan/cli/internal/store"
)

const blackboxAbout = `The reader black box records, on this Mac only, one line per quota read of ZCode / Z.ai and Codex:
route, trigger, HTTP status or skip reason, duration, window count, what happened to the last good
reading and what the card showed. When a read looks wrong it also keeps the SHAPE of the answer: key
names, value types, empty lists and reset-time offsets. Daily health records types and whether a
percentage exceeds the valid range. Never a value, a key, a token, an email, an
account or plan id, or any text. Kept 7 days, at most 5 MB. Nothing leaves this Mac unless you run
"modelplan diagnostics blackbox preview", read it, and export that preview with
"modelplan diagnostics --share --blackbox <preview id>".
`

// blackboxCmd: modelplan diagnostics blackbox on|off|status|preview (D692).
func blackboxCmd(args []string, stdout, stderr io.Writer) int {
	if len(args) != 1 {
		fmt.Fprint(stderr, diagnosticsUsage)
		return exitUsage
	}
	st, err := store.Locate()
	if err != nil {
		fmt.Fprintln(stderr, "diagnostics: cache_unavailable")
		return exitErr
	}
	now := time.Now()
	// D692-5: every entry applies the 7-day and byte limits on disk before anything else.
	blackbox.Maintain(st.Dir, now)
	switch args[0] {
	case "on":
		if err := blackbox.Enable(st.Dir); err != nil {
			fmt.Fprintln(stderr, "diagnostics: blackbox_unavailable")
			return exitErr
		}
		fmt.Fprint(stdout, blackboxAbout)
		fmt.Fprintln(stdout, "The black box is on.")
	case "off":
		if err := blackbox.Disable(st.Dir); err != nil {
			fmt.Fprintln(stderr, "diagnostics: blackbox_unavailable")
			return exitErr
		}
		fmt.Fprintln(stdout, "The black box is off; everything it recorded was deleted.")
	case "status":
		files, size := blackbox.Usage(st.Dir)
		return printJSON(stdout, map[string]any{"on": blackbox.Enabled(st.Dir), "dayFiles": files, "bytes": size,
			"records": len(blackbox.Records(st.Dir, now)), "keepDays": 7, "maxBytes": blackbox.MaxBytes,
			"dailyHealth": blackbox.DailyHealth(st.Dir, now)})
	case "preview":
		id, b, err := blackbox.Preview(st.Dir, now)
		if errors.Is(err, blackbox.ErrFull) {
			fmt.Fprintln(stderr, "diagnostics: blackbox_full (黑匣子已满，请先导出或关闭再打开)")
			return exitErr
		}
		if err != nil {
			fmt.Fprintln(stderr, "diagnostics: blackbox_off (run: modelplan diagnostics blackbox on)")
			return exitErr
		}
		if _, err := stdout.Write(b); err != nil {
			fmt.Fprintln(stderr, "diagnostics: output_failed")
			return exitErr
		}
		fmt.Fprintf(stderr, "This is everything the export will carry. To include it: modelplan diagnostics --share --blackbox %s (valid 24 hours)\n", id)
	default:
		fmt.Fprint(stderr, diagnosticsUsage)
		return exitUsage
	}
	return 0
}
