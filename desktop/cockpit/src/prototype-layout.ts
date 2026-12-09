// SPDX-License-Identifier: MIT
// Copyright (c) 2026 ModelPlan. Ported from cockpit-fit.js at 1d3f82429f1b853314ee120d4bd0007f84fc051d.
const clamp = (n:number,a:number,b:number) => Math.max(a,Math.min(b,n));
/** D667: at most this many running sessions get a row in the session strip; more add the "另 N 个 ›" line. */
export const TAPE_ROWS=3;
/** D667: how many 16 px lines the strip needs: one with nothing running, one per running session up to three, and one more
 *  for the overflow line. */
export function tapeLineCount(running:number):number {return running<=0?1:running>TAPE_ROWS?TAPE_ROWS+1:running;}
/** Height of the session strip for `lines` 16 px lines (5 px padding and the 2 px bezel above and below). */
export const tapeHeight = (lines:number) => 16*lines+14;
/** The rows of the cockpit body. D667: the session strip is as tall as its lines (one with nothing running, up to four);
 *  the height it does not use goes to the console row, whose big screen takes it. The five-line strip is the old fixed
 *  size, so the console row and strip together keep their sum. The hull (night record plate, lower plate, cone) is laid out from that sum
 *  (--tape-h + --console-x is always the full strip height), so a shorter strip never crops or moves the plate art. */
export function cockpitLayout(h = 890, lines?:number) {
  const e = Math.max(0,h-760), full = e-88>=36 ? 5 : 3, tapeLines = lines===undefined ? full : Math.max(1,Math.min(full,Math.round(lines)));
  const base = 217+clamp(e-48,0,40), tapeH = full===5 ? tapeHeight(tapeLines) : tapeLines===3 ? 58 : 16*tapeLines+10;
  const fullH = full===5 ? 94 : 58;
  return {h,console:base+(fullH-tapeH),tapeLines,tapeH,eng:220+clamp(e-124,0,6)};
}
