// SPDX-License-Identifier: MIT
// #3199: what the browser specs compare the page with, copied from native files. A change that touches only native files
// runs no browser shard, so the specs do not read them: unit/native-source.test.mjs holds these copies to the originals on
// every pull request. Updating a copy is a change under desktop/tests/cockpit/, which runs the specs that use it.

/** CockpitShellLayout.openHullEdge: page px, x and depth below the window top. */
export const openHullEdge = [
  [8, 217], [10, 183], [12, 165], [14, 151], [16, 139], [18, 128], [20, 118], [22, 109],
  [24, 101], [28, 85], [32, 72], [36, 61], [40, 53], [44, 47], [48, 43], [52, 39],
  [56, 36], [60, 34], [64, 32],
];

/** CockpitShellLayout.baseReserve and CockpitShellLayout.bellRow. */
export const baseReserve = 128;
export const bellRow = 46;

/** `edgePageLamps` of DesignCapture2487.swift, the script the design captures run in the page. */
export const edgePageLamps = `const roles = { 'te-all': ['key-all'], 'te-subscription': ['key-sub-1', 'key-sub-2', 'key-sub-3', 'key-sub-4'],
  'te-next': ['key-next'], 'te-alert': ['key-alert'],
  'te-page-key': ['key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models'],
  'te-model-key': ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more'] };
const lamps = {};
for (const [role, ids] of Object.entries(roles)) {
  document.querySelectorAll('[data-role=' + role + ']').forEach((key, index) => {
    if (key.disabled && /^key-(sub|model)-/.test(ids[index])) return;
    lamps[ids[index] + '-lamp'] = key.getAttribute('aria-pressed') === 'true' ? 'orange'
      : key.dataset.running === 'true' || Number(key.dataset.unread) > 0 ? 'white' : 'off';
  });
}
return lamps;`;

/** SHA-256 of the native test fixtures that deck-click-list.spec.mjs runs. */
export const deckClickFixtureHashes = {
  'deck-click-list.json': '37e6249f853966522684c3e2bb582df344b25f01fd9ab9df70e1127563ea4dc0',
  'deck-lcd-probe.js': '3b87f8424fa43dddc40ee09d1aca348153422e05666008ce254cca9f62b83aeb',
};

/** SHA-256 of verification/walkthrough/seed-acceptance.json, which acceptance-fixture.mjs reads for the browser specs. */
export const acceptanceSeedHash = 'a2811007c551fad20e97b1db7ffb57acb604aa16404a7576aab4b1bbd0b874f1';

/** `edgeCountsShown` of DesignCapture2487.swift, the script the count-only design captures wait with. */
export const edgeCountsShown = `const all = selector => [...document.querySelectorAll(selector)];
const text = selector => document.querySelector(selector)?.textContent ?? '';
switch (state) {
  case 'glance': return all('[data-role=glance-row-open]').filter(row => /[0-9]/.test(row.querySelector('[data-role=reading-number]')?.textContent ?? '')).length === 4;
  case 'quota-all': return all('[data-role=quota-home-usage] b').filter(figure => /[0-9]/.test(figure.textContent)).length === 4;
  case 'quota-single': return text('.te-screen-title').includes(names.first)
    && /[0-9]/.test(text('[data-role=quota-home-single-usage] .te-home-usage-value b'));
  case 'usage': return text('[data-role=te-usage-rows]').includes(names.first);
  case 'where': return text('.te-screen-title').includes(names.noticed)
    && text('[data-role=te-where-sessions] .te-muted').includes(' · ');
  case 'models': return all('[data-role=te-model-key]').some(key => key.title === names.model)
    && all('[data-role=te-subscription]').every(key => key.disabled);
  default: return false;
}`;

/** RetryNotice's `short` answers, English and Chinese, in the order of the source; `{at}` stands for the time, HH:mm. */
export const retryAnswers = [
  ['No reply; try again', '没回应，请重试'],
  ['Sends once started', '启动后发送'],
  ['Sends after readings', '读数到了发送'],
  ['Sends after check', '确认权限后发送'],
  ['Not running; will send', '没运行，恢复后发送'],
  ['Sends after check', '确认权限后发送'],
  ['Sends after readings', '读数到了发送'],
  ['Retries on its own', '稍后自动重试'],
  ['Retries at {at}', '{at} 自动重试'],
  ['Hidden', '已隐藏'],
  ['Offline', '离线'],
  ['Not read', '没有读取'],
  ['Not allowed now', '现在不允许读取'],
];
