// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const harness = new URL('../../desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift', import.meta.url);

// Swift does not run on hosted Linux, so this reads the harness source. The menu-bar capture has no window image to
// take, and its windowSizePoints must still be the measured size of the status item window (#2674).
test('the menu-bar capture reports the measured window size, not one made up from the image width', () => {
  const source = readFileSync(harness, 'utf8');
  const start = source.indexOf('func edgeMenuBar(');
  const end = source.indexOf('\n    }', start);
  const nextActor = source.indexOf('actor EdgeRouteClient', start);
  assert.ok(nextActor > end, 'the capture ends before the next actor');
  assert.ok(start > 0 && end > start, 'the menu-bar capture function');
  const body = source.slice(start, end);
  assert.match(body, /let size = try XCTUnwrap\(button\.window\)\.frame\.size\b/);
  assert.match(body, /"windowSizePoints": \["width": Double\(size\.width\), "height": Double\(size\.height\)\]/);
  assert.doesNotMatch(body, /image\.size\.width\) \+ 16/);
});
