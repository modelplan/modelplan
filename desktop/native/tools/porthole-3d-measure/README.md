<!-- SPDX-License-Identifier: MIT -->
# Porthole 3D performance measurement

Measures the live 3D porthole of the cockpit against the budgets in design section 5.1 (owner decision D644,
`design-zh.md` in the exchange directory, sections 5.1 and 5.2). Python 3 standard library only, macOS only.

- `sample.py` runs next to the app and samples once a second: CPU time and physical footprint
  (`proc_pid_rusage`) of the app, its WebContent process(es), the GPU process (`com.apple.WebKit.GPU`) and
  WindowServer, plus `Device Utilization %` from `ioreg -r -d 1 -c IOAccelerator`.
- `report.py` joins the JSON with `budgets.json` and prints one Markdown row per phase with PASS/FAIL, plus the
  10-round open/close memory growth check (limit +2 MB). CPU is percent of one core, as a delta against the
  `closed0` baseline phase. Exit code 1 when any check fails.
- `budgets.json` is the 5.1 table as data (classes: closed, still, idle, switch, map_still, map_drag, toggle).

## Ported from the live-field spike

From `spike/live-field-1108:desktop/native/tools/live-field-spike/` (nothing is imported, the code is copied and adapted):

- `sample.py`: the `Usage` and `TB` ctypes structs, `usage()`, `gpu()` (the ioreg regex) and the attribution of
  helper processes with `responsibility_get_pid_responsible_for_pid`, with the "started after the app" fallback.
- `report.py`: the per-phase delta-CPU over wall time, median footprint and median GPU utilization approach, and the
  Markdown table output (the spike's `report.py`, `run()`).

New here: no app launch (the real app is already running), the five-process role split including WindowServer, the
phase walk with operator prompts, baseline deltas, budgets and verdicts, the frame log and the open/close check.

## Phases (design 5.2)

Run `python3 sample.py --help`. Phase ids: `closed0` (60 s), `idle3` (120), `idle5` (120), `idle8` (120),
`switch` (60, switch every 5 s), `mapstill` (60), `mapdrag` (20), `lowpower` (60, battery + Low Power Mode),
`covered` (60), `closed1` (60), `toggle` (10 rounds). Each phase prints what the operator must do and starts on Enter.
`closed0` must run first: it is the baseline.

## Running it

On MacCI or the owner's M1 Air, with the app running and the cockpit visible:

```
python3 sample.py --out run.json --frames-log /path/to/frames.jsonl
python3 report.py run.json | tee report.md
```

- Computer Use driver: `--auto-advance timeline.json` with `{"idle3": 15, "toggle": 5}` (seconds to wait before each phase,
  default 10) and no Enter prompts; the toggle rounds then last 10 s each.
- Subset: `--phases closed0,idle3`. Another app name: `--app-name` or `--pid`.
- WindowServer belongs to another user: run `sudo python3 sample.py ...` to include it, otherwise it is skipped with a warning
  and the totals are low by its share.
- Frame log (optional): the app writes one JSON per line, `{"t":unix_ms,"frames":n,"draws":n,"state":"..."}`, cumulative
  counters. The report then adds fps, frame counts (closed, covered and still phases allow at most 1) and draws per frame.
  Without it those columns show `-`/n/a.
- The final run on the M1 Air must be on the internal display at 2x; plug in power except for `lowpower`.

## What a VM cannot measure

Virtual machines (MacCI) do not report GPU utilization (`n/a`, never a FAIL), have no battery or real Low Power Mode or
thermal state (the `lowpower` phase needs the injected hook or a real Mac), and CPU numbers are indicative only. Final
PASS/FAIL comes from the real Mac. Checks with missing inputs report `n/a`.
