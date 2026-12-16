// macrevb-1785-1 (R11 split from #1785): with no rows and the host's shell busy flag set (engine restarting after a crash,
// or a slow first read), the TE Deck shows a quiet busy line instead of the empty "no subscriptions" state; busy off
// restores the normal empty state. Native decides busy (D787); the skin only displays it.
import assert from 'node:assert/strict';
import test from 'node:test';

const { createQuotaPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const { refresh } = await import('../../../cockpit/.tmp/compiled/src/skins/te/screen.js');
const { createTE } = await import('../../../cockpit/.tmp/compiled/src/skins/te/state.js');
const { teFirstRunWords } = await import('../../../cockpit/.tmp/compiled/src/strings/te/first-run.js');
const { teEdgeWords } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

// The screen renderer writes HTML to these elements. The hardware controls need only inert DOM methods.
const element = () => ({
  dataset: {}, style: { setProperty() {} }, innerHTML: '',
  getAttribute: () => null, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [],
});
globalThis.document = { activeElement: null, documentElement: {}, fonts: { status: 'loaded' } };
globalThis.HTMLButtonElement = class {};
globalThis.matchMedia = () => ({ matches: false });

function deck(locale) {
  const face = element();
  const c = createTE({ ...element(), querySelector: () => face }, {}, 'deck');
  Object.assign(c, {
    appearance: { locale }, pages: { list: [createQuotaPage()] },
    screen: element(), top: element(), lower: element(), tour: { show() {} },
    get: element, buttons: () => [],
  });
  return c;
}

function render(c, busy) {
  c.engineBusy = busy;
  refresh(c, Date.now());
  return c.top.innerHTML + c.lower.innerHTML;
}

for (const locale of ['en', 'zh-CN']) {
  const words = teEdgeWords[locale];
  const emptyWords = teFirstRunWords[locale];
  test(`${locale}: busy with nothing to show renders the busy line and no empty-state copy`, () => {
    const html = render(deck(locale), true);
    assert.match(html, /data-role="te-engine-busy"/);
    assert.ok(html.includes(words.busy) && html.includes(words.busyNote));
    assert.ok(!html.includes(words.noSubscriptions) && !html.includes(emptyWords.emptyNone));
    assert.doesNotMatch(html, /data-act="subscriptions"/);
  });
  test(`${locale}: busy off restores the normal empty state`, () => {
    const c = deck(locale);
    assert.match(render(c, true), /data-role="te-engine-busy"/);
    const html = render(c, false);
    assert.ok(c.top.innerHTML.includes(`data-role="te-empty">${words.noSubscriptions}</h2>`));
    assert.equal(html.split(words.noSubscriptions).length - 1, 1, 'one empty-state heading');
    assert.ok(c.top.innerHTML.includes(`data-act="subscriptions">${emptyWords.emptyStart} ⏎</button>`));
    assert.equal(html.match(/data-act="subscriptions"/g)?.length, 1, 'one Connect action');
    assert.ok(!html.includes(words.busy) && !html.includes(words.busyNote));
    assert.doesNotMatch(html, /te-engine-busy/);
  });
}
