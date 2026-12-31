// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { lockedKeyReason } = await import('../../../cockpit/.tmp/compiled/src/skins/te/input.js');
const source = path => readFileSync(new URL('../../../' + path, import.meta.url), 'utf8');
const css = source('official-visuals/te/deck.css');
const screen = source('cockpit/src/skins/te/screen.ts');
const wipe = source('cockpit/src/skins/te/page-wipe.ts');
const tour = source('cockpit/src/skins/te/tour.ts');

test('#2233: the activity lamp uses the signed asymmetric B cycle', () => {
  assert.match(css, /--te-lamp-breath-time:4s/);
  assert.match(css, /60% \{ opacity:\.35 \}/);
});

test('#2233: disabled tier keys explain their absence in both languages', () => {
  const button = { disabled: true, dataset: { role: 'te-detent-key' } };
  assert.equal(lockedKeyReason({ appearance: { locale: 'en' } }, button), 'This model has no such tier');
  assert.equal(lockedKeyReason({ appearance: { locale: 'zh-CN' } }, button), '这个模型没有这一档');
  assert.equal(lockedKeyReason({ appearance: { locale: 'en' } }, { ...button, disabled: false }), '');
});

test('#2233: web subscription, model and function keys use the signed press timing profiles', () => {
  for (const [down, up] of [[58, 126], [64, 134], [60, 120], [52, 108]]) {
    assert.match(css, new RegExp(`--te-key-down-time:${down}ms;\\s*--te-key-up-time:${up}ms`));
  }
});

test('#2233: both sides of the local page wipe share the signed local timing', () => {
  assert.equal((wipe.match(/duration: teParams\.tok26\.wipe\.local/g) ?? []).length, 2);
});

test('#2233: the last tour step omits the Skip control', () => {
  assert.match(tour, /step < highlights\.length \? `[^`]*data-tour="skip"/);
});

test('#2233: an actual tier change cancels a held comparison before the next paint', () => {
  assert.match(screen, /c\.holdingDial && previousKey\?\.current !== key\?\.current/);
});


test('#2233: keyboard focus uses the native one-point contrasting ink', () => {
  assert.match(css, /--te-focus-dark:#414244; --te-focus-light:#fff1de/);
  assert.match(css, /--te-focus-ink:var\(--te-focus-dark\)/);
  assert.match(css, /\[data-finish=black\] \{\s*--te-focus-ink:var\(--te-focus-light\)/);
  assert.match(css, /\.te-screen \{ --te-focus-ink:var\(--te-focus-light\)/);
  assert.match(css, /button:focus-visible \{ outline:1px solid var\(--te-focus-ink\)/);
});
