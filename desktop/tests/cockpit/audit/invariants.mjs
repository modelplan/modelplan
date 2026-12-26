// SPDX-License-Identifier: MIT
// The product audit's invariants (D863): what must hold on every screen of the TE skin, whatever the data. The method is the prototype audit's
// (proto-audit-1215/findings.md): render every state, assert rules instead of looking. snapshot() is the only code that runs in the page; judge() is
// pure, so the rules are unit-tested without a browser.

/** Runs in the page. Returns plain facts about the rendered deck or Glance. */
export function snapshot() {
  const root = document.querySelector('[data-role=te-deck]');
  const screen = root.querySelector('[data-role=te-screen]');
  const out = {};
  // ids: unique, and every reference resolves in the rendered document
  const seen = new Set(); out.dupIds = [];
  for (const el of document.querySelectorAll('[id]')) { if (seen.has(el.id)) out.dupIds.push(el.id); else seen.add(el.id); }
  const refs = new Set();
  for (const el of document.querySelectorAll('*')) for (const a of el.attributes) {
    for (const m of a.value.matchAll(/url\(\s*['"]?#([^)'"\s]+)/g)) refs.add(m[1]);
    if ((a.name === 'href' || a.name === 'xlink:href') && a.value.length > 1 && a.value.startsWith('#')) refs.add(a.value.slice(1));
  }
  out.unresolved = [...refs].filter(id => !seen.has(id));
  // text clipped at the LCD edge, or cut by an element that hides its overflow
  const box = screen.getBoundingClientRect(), clipped = [];
  const walker = document.createTreeWalker(screen, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const owner = node.parentElement, style = getComputedStyle(owner);
    if (style.visibility === 'hidden' || style.display === 'none' || +style.opacity === 0) continue;
    const range = document.createRange(); range.selectNodeContents(node);
    // A bounded name is deliberately ellipsized only when its full text is also the hover title.
    const boundedName = owner.classList.contains('te-name') && style.textOverflow === 'ellipsis' &&
      style.overflowX === 'hidden' && owner.title === owner.textContent &&
      !owner.closest('[aria-hidden="true"], [inert]');
    const nameBox = boundedName ? owner.getBoundingClientRect() : null;
    const rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0).map(r => nameBox ? {
      left: Math.max(r.left, nameBox.left), right: Math.min(r.right, nameBox.right), top: r.top, bottom: r.bottom,
    } : r);
    if (!rects.length) continue;
    let scroller = false;
    for (let el = owner; el && el !== screen.parentElement; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (/(auto|scroll)/.test(s.overflowY + s.overflowX) && el !== screen) scroller = true;
    }
    const outside = rects.some(r => r.right > box.right + 1 || r.left < box.left - 1 || (!scroller && (r.bottom > box.bottom + 1 || r.top < box.top - 1)));
    let cut = false;
    for (let el = owner; el && el !== screen.parentElement; el = el.parentElement) {
      const s = getComputedStyle(el);
      if (boundedName && el === owner) continue;
      if (el.scrollWidth > el.clientWidth + 1 && /(hidden|clip)/.test(s.overflowX) && el.clientWidth > 0) { cut = true; break; }
    }
    if (outside || cut) clipped.push((outside ? 'outside: ' : 'cut: ') + text.slice(0, 48) + ' [' + owner.tagName.toLowerCase() + (owner.className && typeof owner.className === 'string' ? '.' + owner.className.split(' ')[0] : '') + ']');
  }
  out.clipped = [...new Set(clipped)];
  // logos
  out.images = [...root.querySelectorAll('img')].map(img => ({ path: new URL(img.src, location.href).pathname, loaded: img.complete && img.naturalWidth > 0 }));
  out.backgrounds = [...root.querySelectorAll('*')].flatMap(el => [...getComputedStyle(el).backgroundImage.matchAll(/url\("?([^")]+)"?\)/g)].map(m => m[1]))
    .filter(url => !url.startsWith('data:'));
  // tape lanes: whose, and what each draws
  out.lanes = [...root.querySelectorAll('.te-tape-lane')].map(lane => ({
    label: lane.firstElementChild?.getAttribute('title') ?? '',
    classes: [...new Set([...lane.querySelectorAll('.te-tape-track [class]')].map(e => e.getAttribute('class')))],
  }));
  out.readings = root.querySelectorAll('[data-reading]').length;
  out.modelKeys = [...root.querySelectorAll('[data-role=te-model-key]')].filter(b => !b.disabled).map(b => b.title || b.getAttribute('aria-label') || '?');
  const shown = (selector, inElement = root, horizontalLine = false) => [...inElement.querySelectorAll(selector)]
    .filter(el => {
      const { width, height } = el.getBoundingClientRect();
      return width > 0 && (height > 0 || horizontalLine) &&
        getComputedStyle(el).visibility === 'visible' && !el.closest('[aria-hidden="true"], [inert]');
    });
  const readings = (selector, inElement = screen) => shown(selector, inElement)
    .filter(el => el.textContent.trim() && Number.isFinite(Number(el.dataset.readingValue)) && el.hasAttribute('data-reading-value'));
  const chartPoints = shown('svg[data-role=te-effort-map] circle', screen);
  out.comparison = {
    used: shown('.used-model', screen).length,
    lit: shown('[data-role=te-effort-map] g.lit', screen).length,
    // The horizontal SVG cross has width but zero height in its bounding rect.
    selected: shown('[data-role=te-selected-cross]', screen, true).length,
    names: shown('[data-role=te-effort-map] g.lit title', screen).map(el => el.textContent),
    text: screen.textContent,
  };
  out.provider = {
    windowLabels: shown('.te-window-label b, .te-home-window-label b', screen).map(el => el.textContent.trim()),
    wallet: shown('.te-payg-value b', screen).map(el => el.textContent.trim()),
    quota: readings('[data-role=quota-value]').map(el => el.dataset.reading),
    usage: readings('[data-role=te-usage-rows] [data-reading]').map(el => [el.dataset.reading, Number(el.dataset.readingValue)]),
    sessions: readings('[data-role=te-where-sessions] [data-reading]').map(el => el.dataset.readingOwner),
    projects: shown('[data-role=te-where-projects] li', screen).filter(el => el.querySelector('strong')?.textContent.trim()).length,
    usageNotice: shown('[data-role=te-usage-unbound]', screen).map(el => el.textContent.trim()),
    whereNotice: shown('[data-role=te-where-sessions] p, [data-role=te-where-local]', screen).map(el => el.textContent.trim()),
    chart: chartPoints.map(el => el.parentElement.querySelector('title')?.textContent ?? ''),
    // A published model not seen used is drawn too, as a ring, whole or broken: it is not evidence of this provider's usage.
    usedChart: chartPoints.filter(el => !el.matches('.unused-model, .unknown-model')).map(el => el.parentElement.querySelector('title')?.textContent ?? ''),
    // The chart's own count of used and unused models, and the marks only a used model gets.
    chartSummary: screen.querySelector('[data-role=te-effort-map]')?.getAttribute('aria-label') ?? '',
    usedMarks: screen.querySelectorAll('[data-role=te-effort-map] circle.current, [data-role=te-effort-map] circle.used-model').length,
    nonRingPoints:chartPoints.filter(el => !el.matches('.unused-model, .unknown-model')).length,
    keys: shown('[data-role=te-model-key]:enabled').filter(el => el.innerText.trim()).map(el => el.title),
    // The figures as painted: a percentage, or a pay-as-you-go balance.
    figures: shown('[data-role=quota-value] [data-role=reading-number], .te-payg-value b', screen).map(el => el.textContent.trim()),
    cards: shown('[data-role=glance-row-open]', screen).map(el => ({
      member: el.dataset.member,
      figures: shown('[data-role=quota-value] [data-role=reading-number], .te-glance-wallet b', el).map(b => b.textContent.trim()),
      quota: readings('[data-role=quota-value]', el).length,
    })),
  };
  out.providerNames = [
    ...shown('[data-role=te-usage-rows] .te-usage-name b[title]', screen)
      .map(el => ({ surface: 'Usage', full: el.title, painted: el.textContent.trim(), clipped: el.scrollWidth > el.clientWidth + 1 })),
    ...shown('[data-role=te-model-key]:enabled[title]').map(el => {
      const lines = shown('.te-model-window > span:first-child, .te-model-bottom > span', el);
      return { surface: 'Model key', full: el.title, painted: lines.map(line => line.textContent.trim()).join(' ').trim(),
        clipped: lines.some(line => line.scrollWidth > line.clientWidth + 1) };
    }),
  ];
  out.usageBars = root.querySelectorAll('[data-role=te-usage-bar]').length;
  out.gaps = root.querySelectorAll('[data-role=te-gap-reset]').length;
  out.text = screen.innerText.replace(/\s+/g, ' ');
  out.attrText = [...screen.querySelectorAll('[title],[aria-label],[data-tip]')].map(e => [e.title, e.getAttribute('aria-label'), e.dataset.tip].filter(Boolean).join(' ')).join(' | ');
  // a legend only for something drawn
  out.legend = [...screen.querySelectorAll('.te-map-header small')].map(e => e.textContent.trim()).filter(Boolean);
  out.points = screen.querySelectorAll('[data-role=te-recommended-point],[data-role=te-preview-point],[data-role=te-frontier] *,[data-role=te-effort-map] circle,[data-role=te-effort-map] [data-model]').length;
  return out;
}

export const INVARIANTS = [
  ['consent-no-leak', 'no data of an unconsented subscription on any page'],
  ['consent-no-usable-span', 'an unconsented subscription never gets a usable span, forecast or recovery'],
  ['unreadable-no-usable-span', 'a failed read never yields a usable span'],
  ['unreadable-no-forecast', 'a failed read never yields a forecast, recovery, peak or notice; only the retained band of a last value keeps its reset and announced marks'],
  ['unknown-reset-no-recovery', 'an unknown reset never draws a recovery'],
  ['api-no-reset', 'a pay-as-you-go key has no reset to draw'],
  ['no-subscription-no-data', 'with no subscription nothing shows a reading, model or usage'],
  ['ids-unique', 'no duplicate ids'],
  ['refs-resolve', 'every url(#id) and href="#id" resolves in the rendered DOM'],
  ['legend-drawn', 'a legend entry only when the thing is drawn'],
  ['no-clipped-text', 'no text clipped at the LCD edge'],
  ['logos-library-only', 'logos only from the library, and they load'],
  ['no-console-errors', 'no console errors or uncaught exceptions'],
  ['no-bad-text', 'no NaN, undefined, Infinity or null on screen'],
  ['peak-only-published', 'a peak band only on a row with a published peak'],
  ['peak-drawn', 'a published peak inside the range is drawn'],
  ['provider-name-fits', 'the compact model name fits while the full name remains available'],
  ['provider-field-regression', 'historic provider data and quota labels retain the expected field values'],
  ['provider-data-visible', 'a provider with a reading or measured usage has evidence on every applicable surface'],
].map(([id, rule]) => ({ id, rule }));

const USABLE = ['te-tape-available', 'te-tape-metered', 'te-tape-forecast'];
const RECOVERY = ['te-tape-reset', 'te-tape-retained-reset', 'te-tape-gap', 'te-tape-peak', 'te-tape-announced', 'te-tape-glance-announced', 'te-tape-glance-confirmed', ...USABLE];
// #2837: what a failed lane may keep beside the grey band of its last value. Without that band these are violations too.
// #2926: published peak hours do not come from the failed read, so their hatching stays on that band.
const RETAINED_MARKS = ['te-tape-retained-reset', 'te-tape-peak', 'te-tape-announced', 'te-tape-glance-announced', 'te-tape-glance-confirmed'];
const has = (classes, wanted) => classes.filter(c => wanted.includes(c));

/**
 * ctx: { scenario, view: {kind, page, scope, selected}, who: {failed, consent, unknownReset, api, peak, rows} (row names in the shown language),
 *        errors, brandFiles (Set of file names), expect: {consentCanary, noData, peakDrawn} }
 * Returns [{ invariant, detail }].
 */
export function judge(s, ctx) {
  const v = [], add = (invariant, detail) => v.push({ invariant, detail });
  const { who } = ctx;
  const owner = lane => ctx.view.selected ?? lane.label;
  for (const lane of s.lanes) {
    const name = owner(lane);
    if (who.consent.includes(name)) for (const c of has(lane.classes, RECOVERY)) add('consent-no-usable-span', name + ' draws ' + c);
    if (who.failed.includes(name)) {
      for (const c of has(lane.classes, USABLE)) add('unreadable-no-usable-span', name + ' draws ' + c);
      const kept = lane.classes.includes('te-tape-retained') ? RETAINED_MARKS : [];
      for (const c of has(lane.classes, RECOVERY.filter(x => !USABLE.includes(x) && !kept.includes(x)))) add('unreadable-no-forecast', name + ' draws ' + c);
    }
    if (who.unknownReset.includes(name)) for (const c of has(lane.classes, ['te-tape-reset', 'te-tape-retained-reset', 'te-tape-available', 'te-tape-forecast'])) add('unknown-reset-no-recovery', name + ' draws ' + c);
    if (who.api.includes(name)) for (const c of has(lane.classes, ['te-tape-reset', 'te-tape-retained-reset'])) add('api-no-reset', name + ' draws ' + c);
    if (lane.classes.includes('te-tape-peak') && !who.peak.includes(name)) add('peak-only-published', name + ' draws a peak with none published');
  }
  if (ctx.expect.peakDrawn && ctx.view.kind === 'deck' && ctx.view.page === 0 && ctx.view.range !== '30d') {
    // The expected owners come from the wire data, not from the lanes: a lane that is missing altogether is as wrong as one without its band.
    for (const name of who.peak.filter(n => !ctx.view.selected || n === ctx.view.selected)) {
      const lanes = s.lanes.filter(l => owner(l) === name);
      if (!lanes.some(l => l.classes.includes('te-tape-peak'))) add('peak-drawn', name + (lanes.length ? ' has a published peak inside the range and no band' : ' has a published peak inside the range and no lane'));
    }
  }
  if (ctx.expect.provider) {
    checkProvider(s.provider, ctx, add);
    checkFigure(s.provider, ctx, add);
    if (ctx.scenario === 'provider-zcode-production-quota-only' && ctx.view.kind === 'deck' && ctx.view.page === 0 && ctx.view.scope === 0 &&
        !s.provider.windowLabels.some(label => label === '5 hours' || label === '5 小时')) {
      add('provider-field-regression', 'GLM five-hour window label');
    }
  }
  if (ctx.scenario === 'provider-zcode-login-retained' && ctx.view.kind === 'deck' && ctx.view.page === 0 && s.provider.quota.length) {
    add('provider-field-regression', 'Retained login quota rendered as current');
  }
  if (ctx.scenario === 'provider-codex-comparison' && ctx.view.kind === 'deck' && ctx.view.page === 3 && ctx.view.scope === 'all') {
    // #2098: every used model has its point (the fixture uses ten); the lit one stands under the dotted cross.
    if (s.comparison.used !== 10) add('provider-field-regression', 'Comparison used positions');
    if (ctx.view.beyondCap && (s.comparison.lit !== 1 || !s.comparison.selected)) {
      add('provider-field-regression', 'Comparison selected model beyond name cap');
    }
  }
  if (ctx.expect.variant === 'bound' && ctx.expect.provider?.shortModelName && ctx.view.page === 1 && ctx.view.scope !== 'all') {
    for (const detail of providerNameViolations(s.providerNames, ctx.expect.provider)) add('provider-name-fits', detail);
  }
  if (who.unknownReset.length && s.gaps && ctx.view.scope !== 'all' && who.unknownReset.includes(ctx.view.selected)) add('unknown-reset-no-recovery', 'a recovery readout is shown for ' + ctx.view.selected);
  if (ctx.expect.consentCanary) {
    for (const [where, text] of [['screen', s.text], ['labels', s.attrText]]) if (text.includes(ctx.expect.consentCanary)) add('consent-no-leak', 'the canary project of an unconsented subscription is in the ' + where);
  }
  if (ctx.expect.noData) {
    if (s.readings) add(ctx.expect.noData, s.readings + ' readings drawn');
    if (s.modelKeys.length) add(ctx.expect.noData, 'model keys enabled: ' + s.modelKeys.join(', '));
    if (s.usageBars) add(ctx.expect.noData, s.usageBars + ' usage bars drawn');
    for (const lane of s.lanes) if (has(lane.classes, RECOVERY).length) add(ctx.expect.noData, 'lane ' + lane.label + ' draws ' + has(lane.classes, RECOVERY).join(' '));
  }
  for (const id of s.dupIds) add('ids-unique', 'duplicate id ' + id);
  for (const id of s.unresolved) add('refs-resolve', 'unresolved reference #' + id);
  if (s.legend.length && !s.points) add('legend-drawn', 'legend "' + s.legend[0] + '" with nothing drawn');
  for (const c of s.clipped) add('no-clipped-text', c);
  for (const img of s.images) if (!/^\/assets\/brands\/[a-z0-9-]+\.(svg|png)$/.test(img.path) || !ctx.brandFiles.has(img.path.split('/').pop()) || !img.loaded) add('logos-library-only', img.path + (img.loaded ? '' : ' did not load'));
  // The ringed mark of the Deck and Glance headers is a library file drawn as a CSS background (D878).
  for (const url of s.backgrounds) if (!/\/assets\/te\/logo\/ring-(silver|black)-ink-(24|32)\.svg$/.test(url)) add('logos-library-only', 'background image ' + url);
  for (const e of ctx.errors) add('no-console-errors', e);
  const bad = s.text.match(/\b(NaN|undefined|Infinity|null)\b/);
  if (bad) add('no-bad-text', '"' + bad[0] + '" in: ' + s.text.slice(Math.max(0, bad.index - 30), bad.index + 30));
  return v;
}

/** Row names of each kind, read from the wire data, in the shown language. */
export function whoIs(data, lang) {
  const name = row => row.name[lang === 'zh' ? 'zh' : 'en'];
  const rows = data.projection.rows, out = { rows: rows.map(name), failed: [], consent: [], unknownReset: [], api: [], peak: [] };
  for (const row of rows) {
    const account = row.accounts[0];
    const consent = row.state === 'needs_consent' || row.consent === 'denied' || row.consent === 'unset';
    if (consent) out.consent.push(name(row));
    else if (['failed', 'needs_keychain', 'needs_action'].includes(row.state) || (account?.lastFailure && account.lastFailure.code !== 'ok')) out.failed.push(name(row));
    if (account && !consent && account.windows.some(w => w.remainingPercent === 0 && !w.resetsAt)) out.unknownReset.push(name(row));
    if (account?.kind === 'api') out.api.push(name(row));
    if ((data.details?.peaks ?? []).some(p => p.rowId === row.id)) out.peak.push(name(row));
  }
  return out;
}

const windowKey = { today: 'today', '7d': 'recent7d', '30d': 'recent30d' };

// Follow the verified source-wide binding used by Usage. The fixture supplies the
// expected source independently so a missing binding is itself a test failure.
export function providerWithData(data, provider, range) {
  const row = data.projection.rows.find(row => row.id === provider.id);
  const account = row?.accounts[0];
  const ref = account?.subscriptionRef;
  const history = data.history;
  const owners = (history?.subscriptions ?? []).filter(sub =>
    data.subscriptions.some(verified => verified.subscriptionRef === sub.subscriptionRef) &&
    sub.sources.some(source => source.source === provider.source));
  const totals = history?.cost?.models[windowKey[range]] ?? [];
  const usage = owners.length === 1 && owners[0].subscriptionRef === ref ?
    totals.filter(entry => entry.source === provider.source && entry.model === provider.model)
      .reduce((sum, entry) => sum + entry.pricedTokens + entry.unpricedTokens, 0) : 0;
  const sessions = history?.usage?.[windowKey[range]]?.sessions ?? [];
  const attribution = history?.usage?.[windowKey[range]]?.bindings;
  const unbound = attribution?.filter(b => b.source === provider.source && b.subscriptionRef === null).reduce((sum, b) => sum + b.tokens.total, 0);
  const attributed = attribution?.filter(b => b.source === provider.source && b.subscriptionRef === ref).reduce((sum, b) => sum + b.tokens.total, 0);
  // The engine's own zero for this account, with nothing of the source left unlinked in the range.
  const reported = history?.subscriptions?.find(sub => sub.subscriptionRef === ref)?.usage?.[windowKey[range]];
  const measuredZero = reported?.state === 'measured' && reported.tokens === 0 && !unbound;
  return { ref, unbound, measuredZero, explicitBinding: !!attribution, quota: account?.windows.some(window => Number.isFinite(window.remainingPercent)),
    scopedOnly: !!account?.windows.length && account.windows.every(window => !!window.modelScope),
    wallet: account?.kind === 'api' && account.credits?.balance,
    usage: attributed ?? usage, bound: sessions.some(session => session.source === provider.source && session.subscriptionRef === ref && session.tokens.total > 0) };
}

function checkProvider(facts, { expect: { provider, variant, readerModel }, view, who: { withData } }, add) {
  const { ref, quota, usage, bound, unbound, measuredZero, explicitBinding, wallet, scopedOnly } = withData;
  const missing = surface => add('provider-data-visible', surface + ': ' + provider.name + ' has no matching rendered data');
  if (variant === 'local-counts') {
    const { kind, page, range, scope } = view;
    const historyOnly = provider.id === 'qwen';
    const regression = detail => add('provider-field-regression', detail);
    if (historyOnly && ref) missing('Quota (unexpected history-only account)');
    if (!historyOnly && !ref) missing('Wire quota');
    if (kind === 'glance') {
      if (historyOnly) return;
      const card = facts.cards.find(card => card.member === ref);
      if (!card || (!scopedOnly && !card.quota)) missing('Widget card');
      return;
    }
    if (page === 0 && !historyOnly && (!scopedOnly || scope !== 'all') && !facts.quota.some(key => key.startsWith(ref + ':'))) missing('Quota');
    if (page === 1 && !facts.usage.some(([id, tokens]) => tokens === 9300 && (historyOnly || id === 'usage:' + range + ':' + ref + (scope === 'all' ? '' : ':' + provider.model)))) regression('Local-count Usage model and tokens');
    if (page === 2 && !facts.whereNotice.some(text => /unattributed|can.t be linked to an account|无法归到账号/i.test(text))) regression('Local-count Destination attribution notice');
    if (page === 3) {
      // With no subscription, Models is the Quota page's empty block (#1863): nothing is drawn; the counted model keeps its key.
      if (historyOnly) {
        if (facts.chart.length) regression('Local-count Models chart without a subscription');
      } else if (!facts.usedChart.some(label => label.startsWith(provider.modelName + ' · '))) regression('Local-count Models chart');
      if (!facts.keys.includes(provider.modelName)) regression('Local-count Model keys');
    }
    return;
  }
  if (!ref || (!quota && !wallet)) return missing('Wire quota');
  if (variant === 'comparison' || variant === 'retained') {
    if (view.kind === 'glance' && !facts.cards.some(card => card.member === ref)) missing('Widget card');
    if (variant === 'comparison' && view.kind === 'deck' && view.page === 0 && !facts.quota.some(key => key.startsWith(ref + ':'))) missing('Quota');
    return;
  }
  const historic = variant === 'imported' || variant === 'older-session';
  if (historic) {
    const { kind, page, range, scope } = view;
    if (kind === 'glance' || page === 0) {
      if (kind === 'glance' && !facts.cards.some(card => card.member === ref && card.quota)) missing('Widget card');
      if (kind === 'deck' && !facts.quota.some(key => key.startsWith(ref + ':'))) missing('Quota');
      return;
    }
    if (range !== '30d') {
      if (page === 1) {
        // #2512 CKP-04: a measured zero is a reading. It is the only one allowed here, the account's own in All, and it must be there.
        const zero = measuredZero && scope === 'all' ? 'usage:' + range + ':' + ref : null;
        if (facts.usage.some(([id, tokens]) => id !== zero || tokens !== 0)) missing('Usage outside historic range');
        if (zero && !facts.usage.some(([id]) => id === zero)) missing('Usage measured zero outside historic range');
      }
      if (page === 2 && facts.sessions.length) missing('Destination outside historic range');
      if (page === 3 && (facts.chart.length || facts.keys.length)) missing('Models outside historic range');
      return;
    }
    const regression = detail => add('provider-field-regression', detail);
    if (variant === 'imported' && explicitBinding) {
      if (usage || unbound !== 9300) regression('Historic unbound wire tokens');
      if (page === 1) {
        if (facts.usage.some(([id]) => id.includes(ref))) regression('Historic Usage privacy');
        if (scope === 'all' && !facts.usage.some(([id, tokens]) => id === 'usage:30d:unbound:' + provider.source && tokens === unbound)) regression('Historic Usage unbound tokens');
        if (!facts.usageNotice?.some(Boolean)) regression('Historic Usage attribution notice');
      }
      if (page === 2 && (facts.sessions.includes(ref) || !facts.whereNotice.some(text => /unattributed|can.t be linked to an account|无法归到账号/i.test(text)))) regression('Imported Destination attribution notice');
      if (page === 3) {
        // Outside All nothing of the model may be drawn; in All it must be drawn as used.
        const shown = (scope === 'all' ? facts.usedChart : facts.chart).some(label => label.startsWith(provider.modelName + ' · '));
        if (shown !== (scope === 'all')) regression('Historic Models chart');
        if (facts.keys.includes(provider.modelName) !== (scope === 'all')) regression('Historic Model keys');
      }
      return;
    }
    if (page === 1) {
      if (variant === 'older-session') {
        if (readerModel !== provider.model) regression('Antigravity reader model attribution');
        // #2112: the source has no account binding, even for an older session.
        const account = 'usage:30d:' + ref;
        if (facts.usage.some(([id]) => id === account || id.startsWith(account + ':'))) regression('Historic Usage privacy');
        if (scope === 'all' && !facts.usage.some(([id, tokens]) => id === 'usage:30d:unbound:' + provider.source && tokens === 9300)) regression('Historic Usage unbound tokens');
      } else {
        const key = 'usage:30d:' + ref + (scope === 'all' ? '' : ':' + provider.model);
        if (!facts.usage.some(([id, tokens]) => id === key && tokens === 9300)) regression('Historic Usage model and tokens');
      }
    }
    if (page === 2) {
      // Neither history belongs to the account: an import has no session identity, and Antigravity's binding policy is none (#2112).
      const imported = variant === 'imported';
      if (facts.sessions.includes(ref)) missing('Destination privacy (' + (imported ? 'imported' : 'older-session') + ' history attributed to account)');
      // Where lists only real session records, so an older session owes no notice there (#2151).
      if (imported && !facts.whereNotice.some(text => /unattributed|can.t be linked to an account|无法归到账号/i.test(text))) regression('Imported Destination attribution notice');
    }
    if (page === 3) {
      // #2098: a model alone is drawn level by level, and a level is "used" only with effort evidence, which a local count
      // does not carry. Usage has reached Models when the model is drawn and no point of it says it was not used.
      const own = (facts.chart ?? []).filter(label => label.startsWith(provider.modelName + ' · '));
      const reached = facts.usedChart.some(label => label.startsWith(provider.modelName + ' · ')) ||
        own.length > 0 && !own.some(label => / · (Unused|没用过)( · |$)/.test(label));
      if (!reached) regression('Historic Models chart');
      if (!facts.keys.includes(provider.modelName)) regression('Historic Model keys');
    }
    return;
  }
  if (variant === 'unbound' && explicitBinding) {
    if (!unbound || usage) return missing('Wire unbound usage');
  } else if (variant !== 'quota-only' && !usage) return missing('Wire usage');

  if ((variant === 'bound' || variant === 'mixed') && !bound) return missing('Wire session');
  if (variant !== 'bound' && variant !== 'mixed' && bound) return missing('Wire privacy (unexpected account attribution)');
  const { kind, page, range, scope } = view;
  if (variant === 'mixed' && (usage !== 9300 || unbound !== 9300)) missing('Mixed bound and unbound usage');
  if (kind === 'glance') {
    const card = facts.cards.find(card => card.member === ref);
    if (!card || (!wallet && !scopedOnly && !card.quota)) missing('Widget card');
    return;
  }
  if (page === 0 && (wallet ? scope === 'all' && !facts.wallet.some(text => text.includes(String(wallet))) : (!scopedOnly || scope !== 'all') && !facts.quota.some(key => key.startsWith(ref + ':')))) missing('Quota');
  if (variant === 'quota-only') {
    if (page === 1 && facts.usage.length) missing('Usage (unexpected usage on quota-only input)');
    if (page === 2 && (facts.sessions.length || facts.projects)) missing('Destination (unexpected history on quota-only input)');
    if (page === 3 && (facts.nonRingPoints || facts.keys.length)) missing('Models (unexpected model data on quota-only input)');
    return;
  }
  if (variant === 'unbound' && explicitBinding) {
    if (page === 1) {
      if (facts.usage.some(([id]) => id.includes(ref))) missing('Usage privacy');
      if (scope === 'all' && !facts.usage.some(([id, tokens]) => id === 'usage:' + range + ':unbound:' + provider.source && tokens === unbound)) missing('Usage unbound');
      if (!facts.usageNotice?.some(Boolean)) missing('Usage attribution notice');
    }
    if (page === 2 && scope === 'all' && (!facts.sessions.includes('unbound') || !facts.projects)) missing('Destination unbound');
    if (page === 3 && scope !== 'all') {
      const drawn = facts.chart.some(label => label.startsWith(provider.modelName + ' · '));
      // The account may still be offered the published model as one nobody used. That is the catalogue, not this account's usage,
      // and only the chart can say so: it draws the model, counts no used one and marks no point as current or used.
      const catalogueOnly = drawn && facts.usedMarks === 0 && /· (0 used|用过 0 个) · /.test(facts.chartSummary);
      if (!catalogueOnly && (facts.keys.includes(provider.modelName) || drawn)) missing('Models privacy');
      return;
    }
  }
  if (page === 1 && !(variant === 'unbound' && explicitBinding)) {
    const key = 'usage:' + range + ':' + ref + (scope === 'all' ? '' : ':' + provider.model);
    if (!facts.usage.some(([id, tokens]) => id === key && tokens === usage)) missing('Usage');
    if (variant === 'mixed' && scope === 'all' && !facts.usage.some(([id, tokens]) => id === 'usage:' + range + ':unbound:' + provider.source && tokens === unbound)) missing('Mixed unbound Usage');
  }
  if (page === 2 && bound) {
    if (variant === 'mixed') {
      const expectedSessions = scope === 'all' ? 2 : 1;
      if (facts.sessions.length !== expectedSessions || facts.sessions.includes('unbound') !== (scope === 'all')) missing('Mixed Destination session attribution');
    }
    if (!facts.sessions.includes(ref)) missing('Destination sessions');
    if (!facts.projects) missing('Destination projects');
  }
  if (page === 2 && variant === 'unbound') {
    // Unbound sessions must never be displayed as a verified account's activity.
    if (facts.sessions.includes(ref)) missing('Destination privacy (unexpected account attribution)');
    if (provider.source === 'zcode' && !facts.whereNotice.some(text => /unattributed|can.t be linked to an account|无法归到账号/i.test(text))) {
      missing('Destination attribution notice');
    }
  }
  // Models has no range keys. Audit it with the current range and scope, and
  // check the keys here too so a chart from a different model cannot mask a drop.
  if (page === 3) {
    if (!facts.chart.some(label => label.startsWith(provider.modelName + ' · '))) missing('Models chart');
    if (!facts.keys.includes(provider.modelName)) missing('Model keys');
  }
}

/** #3239: the figure the production quota payloads hold, written here and not read back from the payload under check. */
function checkFigure(facts, { scenario, view, who: { withData } }, add) {
  if (!scenario.endsWith('-production-quota-only') || view.page !== 0) return;
  const balance = scenario === 'provider-deepseek-production-quota-only', glance = view.kind === 'glance';
  // A pay-as-you-go balance is drawn on Quota's All page; its selected page draws none.
  if (balance && !glance && view.scope !== 'all') return;
  const drawn = glance ? facts.cards.filter(card => card.member === withData.ref).flatMap(card => card.figures) : facts.figures;
  if (!drawn.some(text => balance ? text.endsWith('$60.00') : text === '60%')) add('provider-field-regression', (glance ? 'Glance card' : 'Quota') + ' figure');
}

export function providerNameViolations(names, { modelName, shortModelName }) {
  return ['Usage', 'Model key'].filter(surface => !names.some(name =>
    name.surface === surface && name.full === modelName && name.painted === shortModelName && !name.clipped))
    .map(surface => surface === 'Usage' ? 'Usage model name' : 'Model key name');
}
