// SPDX-License-Identifier: MIT
// Run after the official build with Chromium and WebGL2. Pass an output directory
// to retain all eight states for side-by-side review against D1072.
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
    await page.route('http://127.0.0.1:41783/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.includes('launch-field')) errors.push(path);
      return route.fulfill({ path: join(root, path === '/' ? 'index.html' : path) });
    });
    const data = teEdgeFixture('models-nine');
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
      window.events = [];
      window.webkit = { messageHandlers: { flight: { postMessage: value => events.push(value) } } };
      const context = CanvasRenderingContext2D.prototype;
      const clear = context.clearRect, text = context.fillText;
      context.clearRect = function(...args) { this.canvas.labels = []; return clear.apply(this, args); };
      context.fillText = function(value, x, y, ...args) {
        const size = this.measureText(value);
        const end = this.getTransform().transformPoint({ x: x + size.actualBoundingBoxRight, y });
        const start = this.getTransform().transformPoint({ x: x - size.actualBoundingBoxLeft, y });
        (this.canvas.labels ??= []).push({ value, x: start.x, right: end.x, y: start.y });
        return text.call(this, value, x, y, ...args);
      };
    });
    await page.goto('http://127.0.0.1:41783/flight.html');
    const catalogue = data.details.publishedModels;
    const models = catalogue.slice(0, 9).map(item => ({ ...item.efforts.find(e => e.star),
      maker: item.developerId, id: item.id, name: item.name }));
    await page.evaluate(async options => { await launch.prepare(options); launch.ignite(); }, {
      models, catalogue, language, theme, deckPicture, reducedMotion: true, scale: 1,
      deckRect: { x: 820, y: 30, w: 580, h: 528 },
    });
    await page.waitForFunction(() => events.includes('settled'), null, { polling: 100 });
    const ready = () => page.waitForFunction(() => document.body.dataset.busy !== 'true', null, { polling: 100 });
    const click = async selector => { await page.evaluate(s => document.querySelector(s).click(), selector); await ready(); };
    async function picture(name, count) {
      await ready();
      const { boxes, labels, left, failed, canvases } = await page.evaluate(() => ({
        boxes: launch.rocketBoxes(), labels: document.querySelector('main canvas').labels,
        left: document.querySelector('aside').hidden ? 0 : document.querySelector('aside').getBoundingClientRect().right + 12,
        failed: events.includes('failed'), canvases: document.querySelectorAll('canvas').length,
      }));
      const pixels = decodePng(await page.screenshot({ path: output && join(output, theme + '-' + language + '-' + name + '.png') }));
      console.log(theme, language, name, boxes.length, errors);
      assert.deepEqual(errors, []);
      assert.equal(failed, false);
      assert.equal(canvases, 2);
      assert.equal(boxes.length, count);
      assert.ok(labels.some(l => l.value === (language === 'en' ? 'Ability' : '能力')));
      for (const box of boxes) {
        const model = catalogue.find(item => item.id === box.id);
        const score = model.efforts.find(e => e.star).ability;
        const label = labels.find(l => l.value === model.name + ' ' + Math.round(score));
        assert.ok(label && label.x >= left && box.x >= left, JSON.stringify({ box, label, left }));
        for (const other of labels.filter(l => l !== label && l.value.startsWith?.('Model '))) {
          assert.ok(Math.abs(other.y - label.y) >= 16 || label.right <= other.x || other.right <= label.x,
            JSON.stringify({ name, label, other }));
        }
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
    await picture('rest', 9);
    await click('#models');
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
    await page.mouse.move(630, 450);
    await page.mouse.up();
    const turned = await picture('turned', 10);
    assert.notDeepEqual(turned, ten);
    const target = turned.reduce((a, b) => a.h > b.h ? a : b);
    await page.mouse.click(target.x + target.w / 2, target.y + target.h / 2);
    const near = await picture('near', 10);
    assert.ok(near.find(b => b.id === target.id).h > target.h * 2);
    await click('#return');
    assert.deepEqual(await picture('back', 10), turned);
    await click('#models');
    await click('aside header button');
    await click('#models');
    assert.equal(await page.evaluate(() => launch.rocketBoxes().length), 9);
    await page.evaluate(() => launch.dispose());
    await page.close();
  }
} finally { await browser.close(); }
