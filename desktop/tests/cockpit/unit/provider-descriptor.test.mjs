// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {providerCatalogue} from '../../../cockpit/.tmp/compiled/generated/providers.js';
import {compareSpeedTiers} from '../../../cockpit/.tmp/compiled/src/speed-tiers.js';
import {sessionTool, toolDevelopers, vendorPalette} from '../../../cockpit/.tmp/compiled/src/session-binding.js';

test('descriptor preserves the session display inventory and accepted aliases', () => {
  const expected = {codex:'codex','claude-code':'claude',claude:'claude',zcode:'zai',zai:'zai',glm:'zai',opencode:'opencodego',opencodego:'opencodego',gemini:'gemini',grok:'grok',kimi:'kimi',qwen:'qwen',cursor:'cursor',copilot:'copilot'};
  const sources = Object.fromEntries(providerCatalogue.providers.filter(p => p.sessionDisplay).flatMap(p => [p.id, ...p.aliases].map(a => [a,p.id])));
  assert.deepEqual(sources, expected);
  for (const [source, id] of Object.entries(expected)) {
    assert.equal(sessionTool(source), id);
    assert.equal(sessionTool(source.toUpperCase()), id);
  }
  for (const source of ['amp','droid','kiro','minimax','deepseek','antigravity','native:codex','unknown','']) assert.equal(sessionTool(source), null);
  assert.deepEqual(toolDevelopers, {codex:'openai',claude:'anthropic',gemini:'google',grok:'xai',kimi:'kimi',zai:'zhipuai',minimax:'minimax',qwen:'alibaba'});
  assert.deepEqual(Object.fromEntries(Object.entries(vendorPalette).map(([k,v]) => [k,v.logo])), {openai:'openai',claude:'claude',cursor:'cursor',copilot:'copilot',kimi:'kimi',glm:'zai-white',opencode:'opencode'});
});

test('fast-mode titles retain their exact harness and pool mappings', () => {
  for (const [harness, pool, title] of [['codex','codex','Codex'], ['claude-code','claude','Claude Code']]) {
    assert.deepEqual(compareSpeedTiers({id:'synthetic'}, {harness,speed:2,cost:1}), {pool,speedTiers:{[title+'|synthetic']:{speed:2,cost:1}}});
  }
  for (const harness of ['claude','CODEX','opencode','unknown','']) {
    assert.deepEqual(compareSpeedTiers({id:'synthetic'}, {harness,speed:2,cost:1}), {pool:null,speedTiers:{}});
  }
});
