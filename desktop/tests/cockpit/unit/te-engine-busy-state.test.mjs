// macrevb-1785-1 (R11 split from #1785): with no rows and the host's shell busy flag set (engine restarting after a crash,
// or a slow first read), the TE Deck shows a quiet busy line instead of the empty "no subscriptions" state; busy off
// restores the normal empty state. Native decides busy (D787); the skin only displays it.
import assert from 'node:assert/strict';
import test from 'node:test';

const { conclusions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const { teEdgeWords } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

const deck = (locale, engineBusy) => ({ preview: null, models: [], modelID: '', holdingDial: false, scope: 'all', rows: [], gap: null,
  tapeOffset: 0, note: '', appearance: { locale }, engineBusy });

for (const locale of ['en', 'zh-CN']) {
  const words = teEdgeWords[locale];
  test(`${locale}: busy with nothing to show renders the busy line and no empty-state copy`, () => {
    const html = conclusions(deck(locale, true), undefined, [], Date.now(), false);
    assert.match(html, /data-role="te-engine-busy"/);
    assert.ok(html.includes(words.busy) && html.includes(words.busyNote));
    assert.ok(!html.includes(words.noSubscriptions) && !html.includes(words.empty), 'no "no subscriptions" copy');
    assert.doesNotMatch(html, /data-act="subscriptions"/);
  });
  test(`${locale}: busy off restores the normal empty state`, () => {
    const html = conclusions(deck(locale, false), undefined, [], Date.now(), false);
    assert.ok(html.includes(words.noSubscriptions) && html.includes(words.empty));
    assert.ok(!html.includes(words.busy));
    assert.doesNotMatch(html, /te-engine-busy/);
  });
}
