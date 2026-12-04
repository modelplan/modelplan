// SPDX-License-Identifier: MIT
// b9-owner-82 (owner shot 2026-12-04 08:55): a cockpit just opened showed "Readings cleared" for a long time before the first
// readings arrived. Cause: every private-view clear (engine start, close, consent change) put the page on the 'cleared' line even when
// the page was hidden or had never painted readings, so the next open began with "cleared". Invariant: the 'cleared' line only
// appears when readings the user could see were withdrawn; otherwise the page waits. Guards the mechanism in view.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const view=readFileSync(new URL('../../../cockpit/src/view.ts',import.meta.url),'utf8');

test('a clear on a hidden or never-painted page waits instead of saying cleared',()=>{
 assert.match(view,/clear\(\)\{const seen=pageShown&&\(painted\|\|root\.dataset\.engineWait==='cleared'\);/);
 assert.match(view,/setEmpty\(seen\?'cleared':'waiting'\);/);
 assert.doesNotMatch(view,/stop\(\);setEmpty\('cleared'\);/);
});
