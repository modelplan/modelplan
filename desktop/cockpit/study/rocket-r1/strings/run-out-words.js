// SPDX-License-Identifier: MIT
// D514 + D519 (owner 2026-11-30): the run-out estimate is said once per surface, one form per role, one colour.
//   relative  (a weekly row, an alert sentence)       "预计 20h35 后用完"  /  "est. out in 20h35"
//   clock     (Next and the calendar: a time of day)  "明天 09:00 预计用完" / "Tomorrow 09:00 est. run-out"
//   narrow    (engine-table narrow cells only)         "20h35用完" / "out 20h35"
// The short single-line form is the relative form. 预计 marks our own forecast; the approximate marker is for cost only.
// The older word for "estimated" is guarded against by tests/cockpit/unit/d514-run-out.test.mjs.
// The native side takes the same words from ModelPlanDock RunOutWording.swift; tests/shared/run-out-wording.json pins both.
// A run-out is shown only when it falls before the window's reset (engine-model.js `runOutBefore`).
export const RUN_OUT = Object.freeze({
  relative: Object.freeze({zh: '预计 {t} 后用完', en: 'est. out in {t}'}),
  short: Object.freeze({zh: '预计 {t} 后用完', en: 'est. out in {t}'}),
  narrow: Object.freeze({zh: '{t}用完', en: 'out {t}'}),
  clock: Object.freeze({zh: '{at} 预计用完', en: '{at} est. run-out'}),
});
/** The one colour of a run-out estimate: the red status ink (cockpit class `crit`, native DockQuotaStatus.critical). */
export const RUN_OUT_TONE = 'crit';
/** D519: red TEXT under 18 px uses this (4.5:1 on the dark card); bars, rings and the lamp keep #ef4444. */
export const RUN_OUT_TEXT_COLOUR = '#ff5f5f';
const fill = (template, vars) => template.replace(/\{(\w+)\}/g, (m, n) => vars[n] ?? m);
/** `form`: 'relative' | 'short' | 'narrow'; `lang`: 'en' | 'zh'; `duration`: an already formatted "20h35". */
export const runOutRelative = (duration, lang, form = 'relative') => fill(RUN_OUT[form][lang], {t: duration});
/** `stamp`: an already formatted time of day, "09:00", "明天 09:00" or "Tomorrow 09:00". */
export const runOutClock = (stamp, lang) => fill(RUN_OUT.clock[lang], {at: stamp});
