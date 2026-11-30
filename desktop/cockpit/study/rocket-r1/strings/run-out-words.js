// SPDX-License-Identifier: MIT
// D514 (owner 2026-11-30): the run-out estimate is said once per surface, one form per role, one colour.
//   relative  (a weekly row, an alert sentence)       "约 20h35 后用完"  /  "out in ~20h35"   (worded like "1d17h 后重置")
//   clock     (接下来 and the calendar: a time of day) "明天 09:00 预计用完" / "Tomorrow 09:00 est. run-out"
//   short / narrow: the same relative form squeezed for a single line or a narrow cell.
// The word is 预计 (the older word for "estimated" is guarded against by d514-run-out.test.mjs). Every table, the alert sentence and the calendar take their words from here, and
// the native side takes the same words from ModelPlanDock RunOutWording.swift; tests/shared/run-out-wording.json pins both.
// A run-out is shown only when it falls before the window's reset (engine-model.js `runOutBefore`).
export const RUN_OUT = Object.freeze({
  relative: Object.freeze({zh: '约 {t} 后用完', en: 'out in ~{t}'}),
  short: Object.freeze({zh: '约{t}后用完', en: 'out ~{t}'}),
  narrow: Object.freeze({zh: '{t}完', en: 'out {t}'}),
  clock: Object.freeze({zh: '{at} 预计用完', en: '{at} est. run-out'}),
});
/** The one colour of a run-out estimate: the red status ink (cockpit class `crit`, native DockQuotaStatus.critical). */
export const RUN_OUT_TONE = 'crit';
const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (m, n) => vars[n] ?? m);
/** `form`: 'relative' | 'short' | 'narrow'; `lang`: 'en' | 'zh'; `duration`: an already formatted "20h35". */
export const runOutRelative = (duration, lang, form = 'relative') => fill(RUN_OUT[form][lang], {t: duration});
/** `stamp`: an already formatted time of day, "09:00", "明天 09:00" or "Tomorrow 09:00". */
export const runOutClock = (stamp, lang) => fill(RUN_OUT.clock[lang], {at: stamp});
