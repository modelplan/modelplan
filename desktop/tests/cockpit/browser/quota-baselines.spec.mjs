// SPDX-License-Identifier: MIT
// #3018: the approved pictures of the Deck's Quota page. One finish (silver) per layout, one layout in both finishes, both
// languages, on the synthetic subscriptions and the fixed clock of quota-states.spec.mjs.
//
// Opt-in: no required check reads these pictures yet (that is a gate change with its own review), so without one of the
// two variables below every test here is skipped.
//   COCKPIT_QUOTA_BASELINES=1   compare with (or, with --update-snapshots, rewrite) the pictures under
//                               desktop/official-visuals/cockpit-baselines/<project>/quota/. Linux arm64 only, the
//                               environment of the web tests: the pictures differ between machines.
//   COCKPIT_QUOTA_OUT=<dir>     write the pictures to <dir> and compare nothing, on any platform (old against new).
// docs/cockpit-visual-diff.md names the commands.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { after, FRI_1530, HOURS_2, openDeck, scene, SEEN_0920, SEEN_1218, sub, weekdayPeaks, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

const out = process.env.COCKPIT_QUOTA_OUT;
const pinned = process.platform === 'linux' && process.arch === 'arm64';

const tight = () => sub('codex', { working: true, windows: [win('five', { left: 40 }), win('week', { left: 12 })] });
const forecasts = { codex: { week: FRI_1530 } };

/** One picture per layout of the page. `make` is the situation; `press` turns to a view that only a key reaches. */
const SCENES = {
  // Several subscriptions: rows, bars, usage column, run-out warning, running lamp, the line and the time strip.
  list: { make: () => scene([tight(), sub('claude'), sub('cursor', { windows: [win('five', { left: 100 }), win('week', { left: 55 })] }),
    sub('gemini')], { forecasts, history: true }), finishes: ['day', 'night'] },
  // The same list with the cells that are not a plain percentage: used up, old, monthly, wallet.
  'list-cells': { make: () => scene([
    sub('codex', { windows: [win('five', { left: 0, reset: HOURS_2 }), win('week', { left: 64 })] }),
    sub('claude', { observed: after(-12), freshUntil: after(-1) }),
    sub('cursor', { windows: [win('month', { left: 30 })] }),
    sub('gemini', { api: true, windows: [], credits: { balance: 12.5, currency: 'CNY' } }),
  ], { history: true }) },
  // More than four subscriptions: the range marker, the page key and an event on another page.
  'list-paged': { make: () => scene(['codex', 'claude', 'cursor', 'gemini', 'kimi', 'antigravity']
    .map((id, i) => sub(id, { windows: [win('five'), win('week', { reset: after((6 - i) * 1440) })] }))) },
  // One subscription: its windows, pace note, reserve, usage row and the strip with peak hours and their legend.
  one: { make: () => scene([sub('codex', { windows: [win('five', { left: 90 }), win('week', { left: 10 })] }), sub('claude')],
    { history: true, scope: 'codex', resetCards: { codex: 1 }, peaks: weekdayPeaks('codex') }) },
  'one-gap': { make: () => scene([tight()], { scope: 'codex', forecasts }), press: '[data-act=quota-gap]' },
  // A read that timed out, the last numbers kept in grey with the notice and its keys.
  'one-kept': { make: () => scene([sub('codex', { observed: SEEN_0920, failure: 'timeout', state: 'stale' })], { scope: 'codex' }) },
  // A failed read the user must act on, with no number still valid.
  'one-expired': { make: () => scene([sub('codex', { observed: SEEN_1218, failure: 'login_expired', expired: true })], { scope: 'codex' }) },
  // Pay per use: balance and no quota window.
  'one-payg': { make: () => scene([sub('gemini', { api: true, windows: [], credits: { balance: 12.5, currency: 'CNY' } })],
    { scope: 'gemini', history: true }) },
  // No row to show: the notice with its one key. A first run with nothing allowed draws this same picture today.
  notice: { make: () => scene([sub('codex'), sub('claude')], { hidden: ['codex', 'claude'] }) },
};

const FINISH = { day: 'silver', night: 'black' };

/** Retakes until two captures are byte-identical, as toHaveScreenshot does before it compares. */
async function stableShot(page) {
  let last = null;
  for (let i = 0; i < 6; i++) {
    const shot = await page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' });
    if (last && shot.equals(last)) return shot;
    last = shot;
  }
  throw new Error('the Quota page did not settle in 6 captures');
}

for (const [name, { make, press, finishes = ['day'] }] of Object.entries(SCENES)) {
  for (const theme of finishes) for (const locale of ['en', 'zh-CN']) {
    const picture = `${name}-${FINISH[theme]}-${locale}`;
    test(`quota picture ${picture}`, async ({ page }) => {
      test.skip(!out && !(process.env.COCKPIT_QUOTA_BASELINES && pinned),
        'opt-in: COCKPIT_QUOTA_BASELINES=1 on linux arm64, or COCKPIT_QUOTA_OUT=<dir>');
      await openDeck(page, { ...make(), theme }, locale, { expect });
      await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', FINISH[theme]);
      if (press) await page.locator(press).click();
      await page.evaluate(() => document.fonts.ready);
      if (out) {
        await mkdir(out, { recursive: true });
        await writeFile(join(out, `${picture}.png`), await stableShot(page));
      } else {
        // The timeout follows the test's, so that an emulated arm64 run can raise both with --timeout.
        await expect(page).toHaveScreenshot(['quota', `${picture}.png`],
          { animations: 'disabled', caret: 'hide', scale: 'css', timeout: test.info().timeout });
      }
    });
  }
}
