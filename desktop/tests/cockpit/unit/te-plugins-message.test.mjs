// SPDX-License-Identifier: MIT
// #2998: the app sends its saved plugin choices to every cockpit page. The TE Deck and Glance have no plugin columns, and
// the bridge read their missing handler as a refusal (`page-reject code=plugins.view`), so the app kept sending them.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CockpitBridge } from '../../../cockpit/.tmp/compiled/src/bridge.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { appearance, pageId, rawCommands, sessionId, shell, source } from '../fixture.mjs';

// Just enough DOM to mount the real TE view: every node answers every call and keeps what is set on it.
function node() {
  const kept = new Map();
  return new Proxy(function () {}, {
    get(_, key) {
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => '';
      if (key === Symbol.iterator) return () => [][Symbol.iterator]();
      if (!kept.has(key)) kept.set(key, node());
      return kept.get(key);
    },
    set(_, key, value) { kept.set(key, value); return true; },
    apply: () => node(),
    construct: () => node(),
  });
}
globalThis.window = node();
globalThis.matchMedia = node();
globalThis.document = node();
for (const type of ['HTMLElement', 'HTMLButtonElement', 'SVGElement']) globalThis[type] = class {};
linkCompiledStudy();
const { createTESkin } = await import('../../../cockpit/.tmp/compiled/src/skins/te/index.js');

// The bytes CockpitBridgeState.setPlugins builds (BridgeState.swift `envelope`): Foundation's upper-case UUIDs and, as the
// `plugins` body, CockpitPluginPreferences.bridgeJSON for a Mac that never changed a plugin choice.
const fromApp = sequence => `{"version":2,"pageId":"${pageId}","requestId":"6F9619FF-8B86-4D01-B42D-00CF4FC964FF",` +
  `"sessionId":"${sessionId}","storeEpoch":"epoch-z","generation":"41","viewRevision":"3","sequence":"${sequence}",` +
  `"type":"plugins","plugins":{"entries":[],"settings":{},"version":1}}`;

for (const form of ['deck', 'glance']) {
  test(`the TE ${form} takes the app's plugin message`, () => {
    const mounted = createTESkin(form).mount(node(), { action: () => true, acknowledge: () => true });
    const posted = [];
    const bridge = new CockpitBridge(pageId, source.origin, raw => posted.push(JSON.parse(raw).type), mounted.view, () => pageId);
    const send = rawCommands();
    bridge.documentHidden(false); bridge.ready();
    assert.equal(bridge.receive(send('load', { appearance, shell }), source), true, bridge.lastReject);
    assert.equal(bridge.receive(fromApp(2), source), true, bridge.lastReject);
    assert.equal(bridge.lastReject, 'none');
    // It has nothing to show for them: no reading is asked for, and none is taken.
    assert.deepEqual(posted, ['ready']);
    assert.equal(bridge.receive(fromApp(3).replace('"type":"plugins","plugins":{"entries":[],"settings":{},"version":1}', '"type":"pluginData","id":"resources","data":{}'), source), false);
    assert.equal(bridge.lastReject, 'pluginData.refused');
  });
}
