// SPDX-License-Identifier: MIT
// Run after the official build with Chromium and WebGL2. Pass an output directory
// to retain all eight states for side-by-side review against the website field.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from '../../cockpit/node_modules/playwright/index.mjs';
import { teEdgeFixture } from './te-edge-fixture.mjs';
import { appearance, commands, pageId, shell } from './fixture.mjs';
import { decodePng } from './png-pixel.mjs';

const root = fileURLToPath(new URL('../../cockpit/.tmp/official/', import.meta.url));
const output = process.argv[2];
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] });
try {
  for (const theme of ['silver', 'black']) for (const language of ['en', 'zh']) {
    const page = await browser.newPage({ viewport: { width: 580, height: 528 } });
    page.setDefaultTimeout(90000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    let delivered = 0, inspecting = false;
    await page.route('http://127.0.0.1:41783/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path.startsWith('/flight-assets/art/rockets/') && inspecting) {
        // Longer than the old idle deadline. Detached texture loads must
        // finish before the first visible draw, with no extra pointer input.
        await new Promise(resolve => setTimeout(resolve, 2500));
        delivered++;
      }
      return route.fulfill({ path: join(root, path === '/' ? 'index.html' : path) });
    });
    const data = teEdgeFixture('models-launch');
    await page.goto('http://127.0.0.1:41783/?skin=te&pageId=' + pageId);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    await receive('load', { appearance: { ...appearance, locale: language === 'zh' ? 'zh-CN' : 'en',
      theme: theme === 'silver' ? 'day' : 'night', reduceMotion: true }, shell: { ...shell, range: '30d' } });
    await receive('display', { data });
    await receive('visibility', { visible: true, occluded: false, key: true });
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const deckPicture = 'data:image/png;base64,' + (await page.screenshot()).toString('base64');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      window.paintFrame = requestAnimationFrame.bind(window);
      window.events = [];
      window.webkit = { messageHandlers: { flight: { postMessage: value => events.push(value) } } };
      window.__mpLabelProbe = {};
    });
    await page.goto('http://127.0.0.1:41783/flight.html');
    const catalogue = data.details.publishedModels;
    const models = catalogue.slice(0, 9).map(item => ({ ...item.efforts.find(e => e.star),
      maker: item.developerId, id: item.id, name: item.name }));
    await page.evaluate(async options => { await launch.prepare(options); launch.ignite(); }, {
      models, catalogue, language, theme, deckPicture, reducedMotion: false, scale: 1,
      deckRect: { x: 820, y: 30, w: 580, h: 528 },
    });
    await page.evaluate(() => launch.skip());
    await page.waitForFunction(() => events.includes('settled'), null, { polling: 100 });
    const ready = () => page.waitForFunction(() => events.includes('failed') || (document.body.dataset.busy !== 'true' &&
      getComputedStyle(document.querySelector('#inspection')).opacity === '1'), null, { polling: 100 });
    const click = async selector => { await page.evaluate(s => document.querySelector(s).click(), selector); await ready(); };
    async function picture(name, count) {
      await ready();
      // onFrame runs before compositing. Wait for the new canvas to be
      // painted alongside its DOM plates, independently of the idle field.
      await page.evaluate(() => new Promise(resolve => paintFrame(() => paintFrame(() => resolve()))));
      const { boxes, plates, left, failed, chosen, focus, overlaps } = await page.evaluate(() => ({
        overlaps: (({ plates, axis }) => plates.filter((p, i) =>
          [...axis, ...plates.slice(0, i)].some(q => p.x < q.x + q.w && q.x < p.x + p.w &&
            p.y < q.y + q.h && q.y < p.y + p.h)))(__mpLabelProbe.boxes()),
        boxes: __mpLabelProbe.boxes().hulls, focus: launch.focused(),
        plates: [...document.querySelectorAll('.lf-plates .plate')].map(p => ({
          id: p.dataset.id, text: p.querySelector('b').innerText, left: p.getBoundingClientRect().left,
          width: p.querySelector('b').offsetWidth, opacity: Number(getComputedStyle(p).opacity),
        })),
        chosen: [...document.querySelectorAll('section [aria-pressed=true]')].map(p => p.textContent),
        left: document.querySelector('aside').hidden ? 0 : document.querySelector('aside').getBoundingClientRect().right + 12,
        failed: events.includes('failed'),
      }));
      const pixels = decodePng(await page.screenshot({ path: output && join(output, theme + '-' + language + '-' + name + '.png') }));
      console.log(theme, language, name, boxes.length, errors);
      assert.deepEqual(errors, []);
      assert.equal(failed, false);
      assert.deepEqual(overlaps, [], name + ' has overlapping labels');
      assert.equal(boxes.length, count);
      assert.equal(plates.length, count);
      assert.equal(chosen.length, count);
      for (const label of chosen) {
        const model = catalogue.find(item => item.name === label);
        const plate = plates.find(p => p.id === model.id);
        const box = boxes.find(b => b.id === model.id);
        assert.ok(plate && plate.width && plate.text === label && plate.opacity > 0, JSON.stringify({ name, plate }));
        assert.ok(box && box.h > 0 && box.w > 0);
        if (left) assert.ok(plate.left >= left && box.x >= left, JSON.stringify({ box, plate, left }));
        // In a close-up the camera crops and dims the other vehicles.
        if (focus && focus !== box.id) continue;
        // Sample the middle half of the body, excluding the nose, plume and name.
        let solid = 0, samples = 0;
        for (let y = Math.ceil(box.y + box.h * .25); y < box.y + box.h * .75; y++) {
          for (let x = Math.ceil(box.x + box.w * .35); x < box.x + box.w * .65; x++) {
            const i = (y * pixels.width + x) * pixels.channels;
            if (pixels.data[i + 2] > 60) solid++;
            samples++;
          }
        }
        assert.ok(solid > samples * .35, JSON.stringify({ name, box, solid, samples }));
      }
      return boxes;
    }
    if (output) await page.screenshot({ path: join(output, theme + '-' + language + '-rest.png') });
    inspecting = true;
    // The initial flight has already loaded these URLs. Give the second
    // renderer a cold cache so this test still exercises slow hull delivery.
    await page.evaluate(() => {
      const src = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
      Object.defineProperty(HTMLImageElement.prototype, 'src', {
        ...src, set(value) {
          src.set.call(this, value.includes('/art/rockets/') ? value + '?cold' : value);
        },
      });
    });
    await page.evaluate(() => document.querySelector('#models').click());
    await page.waitForTimeout(1900);
    assert.equal(await page.locator('#inspection').evaluate(node => node.classList.contains('visible')), false);
    await ready();
    assert.ok(delivered > 0, JSON.stringify({ errors, events: await page.evaluate(() => events) }));
    await page.waitForTimeout(300);
    await picture('menu', 9);
    await click('section button[aria-pressed=true]');
    await picture('unticked', 8);
    await click('#models');
    await picture('unticked-folded', 8);
    await click('#models');
    const add = 'section button[aria-pressed=false]';
    await click(add);
    await click(add);
    await click(add);
    assert.equal(await page.locator('output').innerText(), language === 'en' ? 'Untick one first' : '先取消一枚');
    await click('#models');
    const ten = await picture('ten', 10);
    await page.mouse.move(810, 450);
    await page.mouse.down();
    await page.mouse.move(766, 450);
    await page.waitForFunction(() => __mpLabelProbe.view().yaw > -.1, null, { polling: 100 });
    const turned = await picture('turned', 10);
    assert.notDeepEqual(turned, ten);
    await page.mouse.up();
    const target = turned[4];
    await page.locator('.plate[data-id="' + target.id + '"]').click({ force: true });
    const near = await picture('near', 10);
    assert.ok(near.find(b => b.id === target.id).h > target.h * 1.25);
    // Move off the plate as a user would. A synthetic click leaves the
    // website's hover highlight active and dims the rest of the fleet.
    await page.locator('#return').click();
    await picture('back', 10);
    assert.equal(await page.evaluate(() => launch.focused()), null);
    await click('#models');
    await click('aside header button');
    await click('#models');
    assert.equal(await page.evaluate(() => __mpLabelProbe.boxes().hulls.length), 9);
    await page.evaluate(() => launch.dispose());
    await page.close();
  }
} finally { await browser.close(); }
