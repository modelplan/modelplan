// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const pilot = new URL('../../desktop/native/tools/ci/design-capture-pilot/', import.meta.url);
const scene = readFileSync(new URL('DesignCapture4642.swift', pilot), 'utf8');
const deck = readFileSync(new URL('DesignCapture2487.swift', pilot), 'utf8');
const registration = JSON.parse(readFileSync(new URL('../design-captures.d/4642-te-monthly-credits.json', pilot), 'utf8'));

test('the monthly pictures cover the engine Glance and the amount tiles in every size', () => {
  assert.ok(registration.harnessFiles.some(file => file.endsWith('/SurfaceScenes.swift')));
  assert.ok(registration.harnessFiles.some(file => file.endsWith('/TEGlanceFaceTests.swift')));
  assert.match(scene, /\["only", "mixed", "old", "large", "one"\]\.contains\(state\)/);
  assert.match(scene, /TEGlanceFaceTests\.capturePNG\("monthly-credits-" \+ state/);
  assert.match(scene, /teTileWordsForChecks\(ref\)/);
  const noLimit = JSON.parse(readFileSync(new URL(
    '../../cli/internal/catalogue/i18n/messages/quota/quota.noLimit.json', import.meta.url), 'utf8'));
  for (const state of ['only', 'mixed', 'old', 'large', 'one']) {
    const file = new URL(`../../schema/app-cli/surfaces/scenes/monthly-credits-${state}.json`, import.meta.url);
    const { surfaces, projection } = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(projection.rows[0].accounts[0].windows[0].limitKey, 'credits');
    assert.equal(surfaces.glance.rows[0].lane, undefined);
    assert.deepEqual(surfaces.glance.rows[0].value, { en: '—', zh: '—' });
    if (state === 'mixed') {
      assert.equal(surfaces.glance.rows.length, 2);
      assert.equal(projection.rows[1].accounts[0].quotaDisplay[0].state, 'used_up');
      assert.deepEqual(surfaces.glance.rows[1].value, { en: 'Used', zh: '用完' });
    } else if (state !== 'old') {
      assert.deepEqual(surfaces.glance.sentence, { en: noLimit.en, zh: noLimit['zh-CN'] });
    }
    assert.deepEqual(surfaces.widget.rows[0].detail, { en: 'mo used', zh: '本月已用' });
    for (const finish of ['silver', 'black']) {
      for (const locale of ['en-US', 'zh-CN']) {
        const suffix = `${finish}-${locale}.png`;
        assert.ok(registration.outputs.includes(`glance-${state}-${suffix}`));
        if (state === 'old' || state === 'mixed') continue;
        for (const size of ['-small', '', '-large']) {
          assert.ok(registration.outputs.includes(`widget-${state}${size}-${suffix}`));
        }
      }
    }
  }
});

test('the sign-in card uses a cause that requires action and checks the mark above the amount', () => {
  const { causes } = JSON.parse(readFileSync(new URL('../../desktop/tests/shared/cause-words.json', import.meta.url), 'utf8'));
  const code = scene.match(/\("sign-in", try WP15Rows\.monthly\(12\.5, at: now, failure: "([^"]+)"\)/)[1];
  assert.equal(causes.find(cause => cause.tools.includes('codex') && cause.code === code).class, 'user_must_act');
  assert.match(scene, /teLinesForChecks\("sign"\)/);
  assert.match(scene, /XCTAssertLessThan\(headline\.frame\.maxY, credits\.minY/);
  for (const finish of ['silver', 'black']) {
    for (const locale of ['en-US', 'zh-CN']) {
      assert.ok(registration.outputs.includes(`card-sign-in-${finish}-${locale}.png`));
    }
  }
});

test('the monthly Deck passes supplied readings through the unread route, including the banked reset', () => {
  assert.match(scene, /area: "unread-" \+ state, suffix: suffix,\s+locale: locale, dark: dark, given: rows/);
  assert.match(deck, /quotaFixture\(area, clock: clock, given: given, quotaRows: quotaRows\)/);
  // The area alone cannot tell a fresh or retained snapshot from an empty subscription.
  assert.match(deck, /if !kept && !hasReading \{\s+\/\/ A previously known subscription/);
  assert.match(deck, /let hasReading = given\?\.projection\.rows\.contains/);
  assert.match(deck, /\$0\.valueState == \.current \|\| \$0\.valueState == \.retained/);
  assert.match(deck, /"subscriptionRef": ref, "resetCards": cards/);
  assert.match(deck, /"subscriptions": cardDetails/);
  assert.match(scene, /page\.waitDOM\("!!document\.querySelector\('\.te-home-reserve'\)"\)/);
});
