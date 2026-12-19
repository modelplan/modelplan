// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

for (const [form, theme] of [['deck', 'day'], ['deck', 'night'], ['glance', 'day']]) {
  test(`D24: the ${form} subscription activity uses the shared phase and respects Reduce Motion (${theme})`, async ({ page }) => {
    await page.setViewportSize(form === 'glance' ? { width: 352, height: 396 } : { width: 580, height: 528 });
    await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript(() => {
      window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
    });
    await page.goto('/?skin=te&form=' + form + '&pageId=' + pageId);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    expect(await receive('load', { appearance: { ...appearance, theme }, shell })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);

    const data = sampleWithDetails();
    const row = data.projection.rows[0];
    row.state = 'fresh';
    row.expiresAt = null;
    const account = row.accounts[0];
    account.valueState = 'current';
    account.observedAt = '2026-11-04T11:58:00Z';
    account.freshUntil = '2026-11-04T13:00:00Z';
    for (const window of account.windows) {
      Object.assign(window, { current: true, observedAt: account.observedAt, validUntil: account.freshUntil });
    }
    account.activity = [{ subscriptionRef: account.subscriptionRef, sessionRef: '00000000000000a1',
      bindingVerified: true, phase: 'model', recordAt: account.observedAt, expiresAt: '2026-11-04T12:09:00Z' }];
    const selector = form === 'glance' ? '.te-glance-run-dot' : '.te-sub[data-running=true] .te-running-lamp';
    const sample = await page.evaluate(({ message, selector }) => {
      const ok = window.modelPlanCockpit.receive(message);
      const lamp = document.querySelector(selector);
      const animation = lamp?.getAnimations()[0];
      const elapsed = document.timeline.currentTime - animation?.startTime;
      return { ok, error: Math.abs(elapsed - Date.now() % 4000) };
    }, { message: send('display', { data }), selector });
    expect(sample.ok).toBe(true);
    expect(sample.error).toBeLessThan(5);

    const lamp = page.locator(selector);
    await expect(lamp).toHaveCount(1);
    await expect(lamp).toHaveCSS('animation-name', 'te-breathe');
    await expect(lamp).toHaveCSS('animation-duration', '4s');
    await expect(lamp).toHaveCSS('animation-timing-function', 'cubic-bezier(0.45, 0, 0.55, 1)');
    await expect(lamp).toHaveCSS('animation-play-state', 'running');
    expect(await lamp.evaluate(node => node.getAnimations()[0].effect.getKeyframes().map(frame => Number(frame.opacity))))
      .toEqual([1, 0.35, 1]);
    expect(await lamp.evaluate(node => node.getAnimations()[0].effect.getKeyframes().map(frame => frame.computedOffset)))
      .toEqual([0, 0.6, 1]);

    if (form === 'deck') {
      const key = page.getByRole('button', { name: /1 · Codex/ });
      await expect(lamp).toHaveCSS('background-color', 'rgb(246, 246, 242)');
      await expect(lamp).toHaveCSS('box-shadow', theme === 'day'
        ? 'rgba(255, 255, 255, 0.55) 0px 0px 4px 1px'
        : 'rgba(242, 242, 238, 0.3) 0px 0px 5px 1.5px');
      expect(await key.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none');
      await key.press('Enter');
      await expect(key).toHaveAttribute('aria-pressed', 'true');
      await expect(lamp).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(lamp).toHaveCSS('background-image', 'radial-gradient(circle at 40% 35%, rgb(255, 180, 163), rgb(223, 96, 76) 62%)');
      await expect(lamp).toHaveCSS('box-shadow', theme === 'day'
        ? 'rgba(223, 96, 76, 0.38) 0px 0px 5px 1.5px'
        : 'rgba(223, 96, 76, 0.5) 0px 0px 6px 2px');
      await expect(lamp).toHaveCSS('animation-name', 'none');
      await page.keyboard.press('0');
      await expect(lamp).toHaveCSS('animation-name', 'te-breathe');
    } else {
      await expect(lamp).toHaveCSS('background-color', 'rgb(240, 240, 236)');
      await expect(page.locator('[data-role=glance-row-open]').nth(1).locator(selector)).toHaveCount(0);
    }

    await page.emulateMedia({ reducedMotion: 'reduce' });
    expect(await receive('appearance', { ...appearance, reduceMotion: true })).toBe(true);
    await expect(lamp).toHaveCSS('animation-name', 'none');
    await expect(lamp).toHaveCSS('opacity', '1');
  });
}
