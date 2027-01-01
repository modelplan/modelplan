// SPDX-License-Identifier: MIT
// #4273: the small display while the knob is the launch button. The native end: DeckLaunchTests.swift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { knobFace, launchDisplay, paintLaunchDisplay, setLaunchDisplay } =
  await import('../../../cockpit/.tmp/compiled/src/skins/te/launch-display.js');

const states = ['preparing', 'waiting', 'three', 'two', 'one'];
/** The 14 rows of 17 dots: `.` off, `#` ink, `r` the red cap, `-` its base. */
const rows = html => {
  const classes = [...html.matchAll(/<circle [^>]*class="([a-z]+)"/g)].map(match => ({ off: '.', on: '#', star: 'r', note: '-' })[match[1]]);
  assert.equal(classes.length, 17 * 14);
  return Array.from({ length: 14 }, (_, row) => classes.slice(row * 17, row * 17 + 17).join('').replace(/\.+$/, ''));
};

test('each state says its words in both languages', () => {
  const text = locale => states.map(state => />([^<]+)<\/text>/.exec(launchDisplay(state, locale).html)[1]);
  assert.deepEqual(text('en'), ['Preparing', 'Launch', 'Cancel', 'Cancel', 'Cancel']);
  assert.deepEqual(text('zh-CN'), ['准备中', '按下 发射', '再按取消', '再按取消', '再按取消']);
  assert.deepEqual(states.map(state => launchDisplay(state, 'en').label),
    ['Preparing the launch', 'Press to launch', '3, press again to cancel', '2, press again to cancel', '1, press again to cancel']);
  for (const state of states) assert.match(launchDisplay(state, 'zh-CN').label, /[一-龥]/);
});

test('#4126: the standing button offers skip and return in both languages', () => {
  for (const [locale, skip, back] of [['en', 'Skip', 'Return'], ['zh-CN', '跳过', '返回']]) {
    for (const [state, text] of [['skip', skip], ['back', back]]) {
      const display = launchDisplay(state, locale);
      assert.ok(display.html.includes('>' + text + '</text>'));
      assert.ok(display.label.includes(text) || display.label.includes(text.toLowerCase()));
    }
  }
});

test('the dots draw the arrow over the red cap and the three digits', () => {
  assert.deepEqual(rows(launchDisplay('preparing', 'en').html), Array(14).fill(''));
  assert.deepEqual(rows(launchDisplay('waiting', 'en').html), [
    '....##', '....##', '....##', '.##.##.##', '..######', '...####', '....##', '', '', '..rrrrrr', '.rrrrrrrr', '.rrrrrrrr', '', '----------']);
  const digits = ['three', 'two', 'one'].map(state => rows(launchDisplay(state, 'zh-CN').html));
  assert.equal(new Set(digits.map(String)).size, 3);
  for (const digit of digits) assert.ok(digit[0].includes('#') && digit[13].includes('#'), 'a digit fills the height of the field');
  assert.equal(digits[1][13], '##########');
});

test('the value replaces the ordinary display until the shell sets it back to normal', () => {
  const attributes = {}, c = { appearance: { locale: 'en' } };
  const dot = { dataset: { caption: 'Alpha' }, innerHTML: 'ordinary', setAttribute: (name, value) => { attributes[name] = value; } };
  assert.equal(paintLaunchDisplay(c, dot), false);
  assert.equal(dot.innerHTML, 'ordinary');
  assert.equal(setLaunchDisplay(c, 'normal'), false, 'nothing to repaint');
  assert.equal(setLaunchDisplay(c, 'waiting'), true);
  assert.equal(setLaunchDisplay(c, 'waiting'), false);
  assert.equal(paintLaunchDisplay(c, dot), true);
  assert.equal(attributes['aria-label'], 'Press to launch');
  assert.notEqual(dot.dataset.caption, 'Alpha', 'the ordinary display is drawn again afterwards');
  c.appearance.locale = 'zh-CN';
  paintLaunchDisplay(c, dot);
  assert.equal(attributes['aria-label'], '按下发射');
  assert.equal(setLaunchDisplay(c, 'normal'), true);
  assert.equal(paintLaunchDisplay(c, dot), false);
  assert.equal(paintLaunchDisplay({ appearance: { locale: 'en' } }, dot), false, 'another Deck has its own value');
});

test('the page asks for the button only while a 3D view is drawn', () => {
  const deck = (screenPage, wireframe, drawn, over) => ({
    screenPage, pages: { models: { wireframe } }, top: { querySelector: () => drawn ? {} : null }, root: { hasAttribute: name => name === over } });
  assert.equal(knobFace(deck(3, true, true)), 'button');
  // Alerts, the keyboard help and the tour lock the part: a locked button would still look like one that can be pressed.
  assert.equal(knobFace({ ...deck(3, true, true), alerts: true }), 'knob');
  for (const over of ['data-keyboard-help-open', 'data-tour-step']) assert.equal(knobFace(deck(3, true, true, over)), 'knob');
  for (const other of [deck(3, true, false), deck(3, false, true), deck(1, true, true)]) assert.equal(knobFace(other), 'knob');
});
