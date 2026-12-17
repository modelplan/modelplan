// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';

const sources = new URL('../../desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/', import.meta.url);
const read = name => readFileSync(new URL(name, sources), 'utf8');

test('the native TE settings window uses the TE catalogue', () => {
  const window = read('SettingsWindowController.swift');
  assert.ok(/usesTESettingsContent \? \.te : \.task65/.test(window));
  assert.match(window, /SettingsCatalogue\.rows\([\s\S]*?structure: structure\)/);
});

test('the TE catalogue records a destination for every historical key', () => {
  const catalogue = read('Catalogue.swift').split('public enum SettingAvailability:')[0];
  const keys = [...catalogue.matchAll(/^    case (.*)$/gm)].flatMap(([, line]) => line.split(', '));
  const structure = read('Structure.swift');
  const retired = structure.match(/teRetiredKeys: Set<SettingKey> = \[([^\]]+)\]/s);
  const panes = structure.match(/public static let te = SettingsStructure\(provisional: \[([\s\S]+?)\n    \]\)/);
  assert.ok(retired && panes, 'TE catalogue and retirement mapping');
  const references = text => [...text.matchAll(/\.(\w+)/g)].map(([, key]) => key).filter(key => keys.includes(key));
  const destinations = [...references(retired[1]), ...references(panes[1])];
  assert.deepEqual(destinations.sort(), keys.sort());
  assert.match(panes[1], /id: "models"[^\n]+keys: \[\.showAllModels\]/);
  assert.match(panes[1], /id: "general"[^\n]+\.updateChannel/);
});
