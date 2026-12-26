// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { withEffortComparisons, withFiveEffortSessions } from '../te-comparison-fixture.mjs';

async function openKnob(page, efforts, locale = 'en') {
  const data = withFiveEffortSessions(sampleWithDetails());
  const [model] = data.details.publication.models;
  model.efforts = efforts.map((effort, index) => ({
    effort, label: effort, star: effort === model.recommended, ability: 30 + index, cost: index + 1, time: 60,
  }));
  for (const session of data.details.recentSessions) session.effort = efforts.at(-1);

  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date('2026-11-04T12:30:00Z'));
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  for (const [type, payload] of [
    ['load', { appearance: { ...appearance, locale, reduceMotion: true }, shell: { ...shell, range: '30d' } }],
    ['display', { data: withEffortComparisons(data) }],
    ['visibility', { visible: true, occluded: false, key: true }],
  ]) {
    expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(),
      send(type, payload))).toBe(true);
  }
  await page.getByRole('button', { name: locale === 'en' ? 'Models' : '模型', exact: true }).press('Enter');
}

function pointerAngle(page) {
  return page.locator('.te-dial-index').evaluate(node => {
    const matrix = new DOMMatrix(getComputedStyle(node).transform);
    return Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`#2936: an unmarked tier at rest and previewing H, ${locale}`, async ({ page }, testInfo) => {
    await openKnob(page, ['low', 'medium', 'high', 'xhigh', 'extra'], locale);
    const deck = page.locator('[data-role=te-deck]');
    const capture = async (state, angle) => {
      expect(await pointerAngle(page)).toBe(angle);
      await deck.screenshot({
        path: testInfo.outputPath(`te-knob-unmarked-${state}-${locale}.png`),
        scale: 'css', animations: 'disabled',
      });
    };

    await capture('rest', 120);
    await page.locator('[data-act="effort:high"]').click();
    await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', 'H');
    await page.mouse.move(0, 0);
    await capture('preview-h', 0);
  });
}

for (const neighbour of ['XH', 'MAX']) {
  test(`#2936: drag both ways from an unfamiliar last tier after ${neighbour} and preview H`, async ({ page }) => {
    const efforts = ['low', 'medium', 'high', 'xhigh'];
    if (neighbour === 'MAX') efforts.push('max');
    await openKnob(page, [...efforts, 'extra']);
    const box = await page.locator('[data-role=te-dial]').boundingBox();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const drag = async steps => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - steps * 26);
      await page.mouse.up();
    };

    expect(await pointerAngle(page)).toBe(120);
    await drag(-1);
    expect(await pointerAngle(page)).toBe(neighbour === 'MAX' ? 120 : 60);
    await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', neighbour);
    await drag(1);
    await expect(page.locator('.te-dial-lamp.preview')).toHaveCount(0);
    expect(await pointerAngle(page)).toBe(120);
    await drag(1); // The last tier is the right stop.
    expect(await pointerAngle(page)).toBe(120);
    await drag(neighbour === 'MAX' ? -3 : -2);
    await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', 'H');
    expect(await pointerAngle(page)).toBe(0);
  });
}
