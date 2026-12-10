// SPDX-License-Identifier: MIT
import type { Appearance, CockpitView, ShellState } from '../../bridge.js';
import type { CockpitActions, CockpitSkin, DeckModel } from '../../deck-model.js';
import type { DetectedTool } from '../../first-run-detection.js';
import { setHiddenMembers, setMemberOrder } from '../../members.js';
import { COCKPIT_RANGES, INITIAL_RANGE, nextCockpitRange, type CockpitRange } from '../../range.js';
import { teGeometry } from './geometry.js';
import { teCopy, teDuration, tePageNames, teRangeNames } from '../../strings/te.js';
import { limiting, modelKeys, PAGE_SIZE, planWide, quotaDeadline, quotaRows, slots, type ModelKey, type QuotaRow, type QuotaWindow } from './quota.js';

const html = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);
const percent = (number: number) => Math.max(0, Math.min(100, number));
const brandMarks: Readonly<Record<string, string>> = {
  codex: 'openai-white.svg', openai: 'openai-white.svg', claude: 'claude.svg',
  zai: 'zai-white.svg', glm: 'zai-white.svg', kimi: 'kimi-white.svg',
  deepseek: 'deepseek.svg', antigravity: 'antigravity.png', gemini: 'gemini.svg', cursor: 'cursor.svg',
  copilot: 'copilot.svg', opencode: 'opencode.svg', minimax: 'minimax.svg', qwen: 'qwen.svg',
};

function paint(root: HTMLElement, actions: CockpitActions) {
  const abort = new AbortController();
  let appearance: Appearance;
  let showUsed = false;
  let range: CockpitRange = INITIAL_RANGE;
  let model: DeckModel | null = null;
  let detected: readonly DetectedTool[] = [];
  let active = false, page = 0, scope = 'all', alerts = false, more = false;
  let hostScope = 'all', hostScopeRevision = 0;
  let modelID = '', preview: string | null = null, holdingDial = false;
  const text = (key: keyof typeof teCopy.en) => teCopy[appearance.locale][key];
  const local = (value: { en: string; zh: string }) => value[appearance.locale === 'zh-CN' ? 'zh' : 'en'];
  const shortTime = (at: number) => new Date(at).toLocaleTimeString(appearance.locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  const since = (minutes: number) => teDuration(appearance.locale, Math.max(0, Math.ceil(minutes)));
  const button = (role: string, action: string, css = '') =>
    `<button type="button" data-grid data-role="${role}" data-act="${action}" class="te-key ${css}"></button>`;

  const detents = [['L', -100], ['M', -50], ['H', 0], ['XH', 50], ['MAX', 100]] as const;
  const dialLabels = detents.map(([label, degrees]) => {
    const angle = degrees * Math.PI / 180;
    return `<text data-role="te-detent" x="${56 + 51 * Math.sin(angle)}" y="${60 - 51 * Math.cos(angle)}">${label}</text>`;
  }).join('');
  root.className = 'te-deck private-content';
  root.dataset.role = 'te-deck';
  root.innerHTML = `<i class="te-brand" data-grid aria-hidden="true"></i>
    <svg class="te-wordmark" width="120" height="24" aria-label="ModelPlan"><text data-role="wordmark" x="0" y="20">ModelPlan</text></svg>
    <div class="te-range" data-grid role="group">${COCKPIT_RANGES.map(key => button('te-range-key', key)).join('')}</div>
    ${button('te-close', 'close')}${button('te-all', 'all')}
    ${Array.from({length: PAGE_SIZE}, (_, index) => button('te-subscription', String(index), 'te-sub')).join('')}
    ${button('te-next', 'next')}${button('te-alert', 'alerts')}
    <div class="te-screen" data-grid data-role="te-screen"></div>
    <div class="te-pages">${tePageNames.en.map((_, index) => button('te-page-key', 'page' + index)).join('')}</div>
    <div class="te-models">${Array.from({length: 4}, (_, index) => button('te-model-key', 'model' + index)).join('')}</div>
    <output class="te-dot" data-grid data-role="te-dot"></output>
    <svg class="te-dial-scale" width="112" height="112" aria-hidden="true">${dialLabels}</svg>
    <button class="te-dial" data-grid data-role="te-dial" data-act="dial" type="button"><i></i></button>`;
  const get = <T extends HTMLElement>(role: string) => root.querySelector<T>(`[data-role=${role}]`)!;
  const buttons = (role: string) => [...root.querySelectorAll<HTMLButtonElement>(`[data-role=${role}]`)];
  const screen = get('te-screen');
  const subKeys = buttons('te-subscription'), modelButtons = buttons('te-model-key');
  let rows: QuotaRow[] = [], models: ModelKey[] = [];

  const bar = (value: number, count = 12, needle?: number) =>
    `<span class="te-bar" aria-hidden="true">${Array.from({length: count}, (_, index) =>
      `<i class="${index < Math.round(percent(value) * count / 100) ? 'lit' : ''}${needle === index ? ' needle' : ''}"></i>`).join('')}</span>`;

  function observe(row: QuotaRow, now: number): string {
    if (!Number.isFinite(row.observed)) return row.failed ? text('cannotRead') : '';
    if (row.failed) {
      const earlier = new Date(now), observation = new Date(row.observed);
      const sameDay = earlier.toDateString() === observation.toDateString();
      const previous = new Date(now); previous.setDate(previous.getDate() - 1);
      const when = sameDay ? shortTime(row.observed) : previous.toDateString() === observation.toDateString() ?
        text('yesterday') : observation.toLocaleDateString(appearance.locale);
      return text('failed') + when;
    }
    return row.stale ? text('last') + shortTime(row.observed) + ' · ' +
      since((now - row.observed) / 60_000) + text('ago') : '';
  }

  function value(window: QuotaWindow | undefined, primary: boolean, now: number, showLabel = false): string {
    if (!window || window.remaining === null) return '<span class="te-missing">—</span>';
    const amount = showUsed ? 100 - window.remaining : window.remaining;
    const number = window.full ? text('full') : !showUsed && amount === 0 ? text('used') : Math.round(amount) + '%';
    const reset = Number.isFinite(window.reset) && window.reset > now ? since((window.reset - now) / 60_000) : '';
    const seconds = window.wire.durationSeconds;
    const needle = reset && seconds ? Math.round(percent((window.reset - now) / (seconds * 10)) / 100 * 11) : undefined;
    return `<span class="te-value${primary ? ' te-limit' : ''}" data-role="quota-value">
      ${showLabel ? `<small>${html(local(window.wire.label))}</small>` : ''}
      <b${window.runOut ? ' class="te-warning"' : ''}>${html(number)}${window.runOut ? ' !' : ''}</b>
      ${bar(amount, 12, needle)}
      ${reset ? `<small>${html(text('reset') + reset)}</small>` : ''}</span>`;
  }

  function timeline(windows: QuotaWindow[], now: number) {
    const span = range === 'today' ? 86_400_000 : range === '7d' ? 604_800_000 : 2_592_000_000;
    const visible = windows.filter(window => window.remaining !== null && (Number.isFinite(window.reset) || !!window.runOut)).slice(0, 4);
    if (!visible.length) return '';
    return `<div class="te-time"><small>${text('availability')}</small>${visible.map(window => {
      const known = Number.isFinite(window.reset);
      const reset = known ? Math.min(12, Math.ceil((window.reset - now) / span * 12)) : 12;
      const forecast = window.runOut === null ? reset : Math.min(reset, Math.ceil((window.runOut - now) / span * 12));
      return `<div class="te-time-row"><span>${html(local(window.wire.label))}</span><span class="te-bar">${Array.from({length: 12}, (_, index) =>
        `<i class="${index === reset ? ' needle' : (window.remaining && index < forecast) ? 'lit' : ''}"></i>`).join('')}</span></div>`;
    }).join('')}</div>`;
  }

  function compare(key: ModelKey) {
    const level = key.model.efforts.find(effort => effort.effort === preview);
    const current = key.model.efforts.find(effort => effort.effort === key.current);
    if (!level || !current) return '';
    const ratio = (a: number | null, b: number | null) => a !== null && b !== null && b > 0 ? a / b : null;
    const measures = [
      [text('ability'), ratio(level.ability, current.ability)],
      [text('cost'), ratio(level.cost, current.cost)],
      [text('speed'), ratio(current.time, level.time)],
    ] as const;
    return `<h2>${html(key.model.name)} · ${html(level.label)}</h2><div class="te-comparison">${measures.map(([label, amount]) =>
      `<div>${label} ${amount === null ? '—' : amount.toFixed(2) + '×'}${amount === null ? '' : bar(amount * 50)}</div>`).join('')}</div>
      <p>${text('compare')}${html(current.label)}</p>`;
  }

  function conclusions(selected: QuotaRow | undefined, now: number, waitingForConsent: boolean) {
    const key = models.find(entry => entry.model.id === modelID);
    if (preview && key && !holdingDial) return compare(key);
    if (selected?.consent || waitingForConsent) return `<h2>${text('consentTitle')}</h2>
      <p>${text('consentScope')}</p>
      <button type="button" data-act="consent">${text('consentReview')}</button>
      ${selected ? `<button type="button" data-act="all">${text('notNow')}</button>` : ''}`;
    if (selected?.failed) {
      const code = selected.account?.lastFailure?.code ?? selected.row.reason.code;
      const action = ['keychain_denied', 'privacy_blocked', 'file_unreadable'].includes(code) ? 'permission' :
        ['schema_changed', 'parse_error', 'update_required'].includes(code) ? 'update' : 'retry';
      const label = action === 'permission' ? text('permissions') : action === 'update' ?
        text('vendorFormat') : ['login_expired', 'not_signed_in', 'http_401'].includes(code) ?
          text('signedOut') : text('network');
      return `<h2>${html(label)}</h2><p>${html(observe(selected, now))}</p>
        <button type="button" data-act="${action}">${action === 'update' ? text('checkUpdates') :
          action === 'permission' ? text('readerSettings') : text('retry')}</button>`;
    }
    if (selected) return `<h2>${html(local(selected.row.name))}${selected.account?.plan.name ?
      ' · ' + html(local(selected.account.plan.name)) : ''}</h2><p>${html(observe(selected, now))}</p>${timeline(selected.windows, now)}`;
    const available = rows.filter(row => !row.stale && !row.consent && row.windows.some(window => planWide(window) && (window.full || (window.remaining ?? 0) > 0)) &&
      (limiting(row.windows)?.remaining ?? 1) > 0).sort((a, b) =>
      (limiting(b.windows)?.runOut ?? Infinity) - (limiting(a.windows)?.runOut ?? Infinity));
    const urgent = available.flatMap(row => row.windows.filter(window => planWide(window) && window.runOut).map(window => ({ row, window })))
      .sort((a, b) => a.window.runOut! - b.window.runOut!)[0];
    return `<h2>${available.length ? text('available') + available.map(row => html(local(row.row.name))).join(text('listSeparator')) :
      text('noneAvailable')}</h2>${urgent ?
      `<p>! ${html(local(urgent.row.row.name))} · ${html(local(urgent.window.wire.label))} ·
        ${text('estimated')}${since((urgent.window.runOut! - now) / 60_000)}${text('untilUsed')}</p>` : '<p></p>'}
      ${timeline(available.flatMap(row => limiting(row.windows) ?? row.windows.find(window => planWide(window) && window.full) ?? []), now)}`;
  }

  function refresh() {
    if (!appearance) return;
    const now = model?.now ?? Date.now();
    rows = model ? quotaRows(model.data, now) : [];
    const maxPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
    page = Math.min(maxPage, page);
    const selected = rows.find(row => row.id === scope);
    if (selected) page = Math.floor(rows.indexOf(selected) / PAGE_SIZE);
    const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    models = model ? modelKeys(model.data, selected ? [selected] : rows, range, now) : [];
    if (!models.some(entry => entry.model.id === modelID)) { modelID = models[0]?.model.id ?? ''; preview = null; }
    const key = models.find(entry => entry.model.id === modelID);
    const dial = get<HTMLButtonElement>('te-dial');
    dial.disabled = !key?.current || !key.model.efforts.some(effort => effort.effort === key.current);
    dial.setAttribute('aria-label', text('preview'));
    const currentLevel = key?.model.efforts.findIndex(effort => effort.effort === (preview ?? key.current)) ?? 0;
    dial.dataset.detent = String(Math.min(5, Math.max(0, currentLevel)));
    root.dataset.finish = appearance.theme === 'day' ? 'silver' : 'black';
    root.dataset.contrast = String(matchMedia('(prefers-contrast: more)').matches);
    document.documentElement.lang = appearance.locale;
    get('te-close').textContent = text('close');
    get('te-all').textContent = text('all');
    get('te-all').setAttribute('aria-pressed', String(!selected));
    const pageKey = get<HTMLButtonElement>('te-next');
    pageKey.disabled = maxPage === 0;
    pageKey.textContent = maxPage ? `${page + 1}/${maxPage + 1} ›` : text('next');
    get('te-alert').textContent = text('alerts');
    get('te-alert').setAttribute('aria-pressed', String(alerts));
    buttons('te-range-key').forEach((button, index) => {
      const value = COCKPIT_RANGES[index];
      button.textContent = teRangeNames[appearance.locale][value];
      button.setAttribute('aria-pressed', String(value === range));
    });
    subKeys.forEach((button, index) => {
      const row = visible[index], brandKey = row && (row.row.vendorKey ?? row.row.id);
      const mark = brandKey && Object.hasOwn(brandMarks, brandKey) ? brandMarks[brandKey] : null;
      const name = row ? local(row.row.name) : '';
      button.disabled = !row;
      button.setAttribute('aria-pressed', String(!!row && row === selected));
      button.setAttribute('aria-label', name ? `${index + 1} · ${name}` : String(index + 1));
      button.innerHTML = `<b>${index + 1}</b>${mark ? `<img alt="" src="assets/brands/${mark}">` : html(name.slice(0, 2))}`;
    });
    buttons('te-page-key').forEach((button, index) => {
      const glyph = ['▤', '▂▅█', '⑂', '⌁'][index];
      button.innerHTML = `<span aria-hidden="true">${glyph}</span> ${tePageNames[appearance.locale][index]}`;
      button.disabled = index !== 0;
      button.setAttribute('aria-pressed', String(index === 0));
    });
    modelButtons.forEach((button, index) => {
      const entry = models[index];
      button.disabled = index === 3 ? models.length <= 3 : !entry;
      button.setAttribute('aria-pressed', String(index === 3 ? more : !!entry && entry.model.id === modelID));
      button.innerHTML = index === 3 ? text('more') : entry ?
        `<span class="te-model-window">${html(entry.model.name)}<br><b class="${entry.current === entry.model.recommended ? 'star' : ''}">${entry.current === entry.model.recommended ? '★ ' : ''}${html(entry.current ?? '—')}</b></span>` : '';
      button.title = index === 3 ? text('moreModels') : entry?.model.name ?? '';
    });
    const dot = get('te-dot');
    dot.textContent = key ? `${key.model.name}\n${preview ?? key.current ?? '—'}` : '—';
    const heading = selected ? text('quotaPrefix') + local(selected.row.name) : text('quotaAll');
    const rowsHTML = (selected ? [selected] : visible).map(row => {
      const limit = limiting(row.windows);
      const fields = selected ? row.windows.slice(0, 12) : slots(row.windows);
      return `<div role="row" class="te-reading${row.stale ? ' stale' : ''}">
        <strong>${html(local(row.row.name))}<small>${html(observe(row, now) || (row.account?.plan.name ? local(row.account.plan.name) : ''))}</small></strong>
        ${row.consent ? `<span>${text('consentHint')}</span>` :
          fields.map(window => value(window, window === limit, now, !!selected)).join('')}</div>`;
    }).join('');
    const waiting = detected.filter(tool => tool.detected).map(tool => `<div role="row">${html(tool.name)} ·
      ${text('signedIn')}</div>`).join('');
    const lower = alerts ? `<h2>${text('alerts')}</h2><ul>${rows.filter(row => row.failed || row.stale || row.consent ||
      row.windows.some(window => window.runOut)).map(row => `<li>${html(local(row.row.name))} · ${html(row.consent ?
      text('waiting') : observe(row, now) || text('runOut'))}</li>`).join('')}</ul>` :
      more ? `<h2>${text('moreModels')}</h2>${models.slice(3).map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${html(entry.model.name)}</button>`).join('')}` :
      conclusions(selected, now, !rows.length && !!waiting);
    screen.innerHTML = `<div class="te-top" role="table" aria-label="${html(heading)}">
      <header>${html(heading)}${selected ? '' : `<small>${text('fiveHours')}</small><small>${text('week')}</small><small>${text('other')}</small>`}</header>
      ${rowsHTML || waiting || `<p>${text('noReadings')}</p>`}</div><div class="te-lower">${lower}</div>`;
  }

  function select(index: number) {
    const row = rows[page * PAGE_SIZE + index];
    if (!row) return;
    scope = row.id;
    if (!row.consent) actions.action('scopeSelect', scope);
    preview = null; more = false; alerts = false; modelID = '';
    refresh();
  }
  function stepDial(step: number) {
    const key = models.find(entry => entry.model.id === modelID);
    if (!key?.current) return;
    const levels = key.model.efforts;
    const current = levels.findIndex(effort => effort.effort === (preview ?? key.current));
    if (current < 0) return;
    const next = levels[Math.min(levels.length - 1, Math.max(0, current + step))]?.effort;
    preview = next && next !== key.current ? next : null;
    alerts = false; more = false;
    refresh();
  }
  function act(action: string) {
    if (!active) return;
    const selected = rows.find(row => row.id === scope);
    if (/^[0-3]$/.test(action)) { select(Number(action)); return; }
    if (action === 'close') actions.action('close');
    else if (action === 'all' || action === 'next') {
      scope = 'all'; actions.action('scopeSelect', 'all'); preview = null; more = false; alerts = false; modelID = '';
      if (action === 'next') page = (page + 1) % Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    } else if (COCKPIT_RANGES.includes(action as CockpitRange)) {
      range = action as CockpitRange; actions.action('rangeSelect', range); preview = null;
    } else if (action === 'alerts') { alerts = !alerts; preview = null; more = false; }
    else if (action === 'dial') preview = null;
    else if (action === 'consent' || action === 'permission') actions.action('openSettingsSubscriptions');
    else if (action === 'update') actions.action('openSettingsUpdate');
    else if (action === 'retry' && selected) actions.action('refreshMember', selected.id);
    else if (action === 'model3') { more = !more; preview = null; alerts = false; }
    else if (/^model[0-2]$/.test(action) || action.startsWith('extra:')) {
      const entry = models[action.startsWith('extra:') ? 3 + Number(action.slice(6)) : Number(action.slice(5))];
      if (entry) { modelID = entry.model.id; more = false; preview = null; }
    }
    refresh();
  }

  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (event.isTrusted && !button?.disabled && button?.dataset.act) act(button.dataset.act);
  }, { signal: abort.signal });
  root.addEventListener('keydown', event => {
    if (!active || !event.isTrusted || event.ctrlKey || event.metaKey || event.key === 'Tab') return;
    const key = event.key.toLowerCase();
    const actionsByKey: Record<string, string> = { '0': 'all', '1': '0', '2': '1', '3': '2', '4': '3',
      t: nextCockpitRange(range), l: 'alerts', q: 'model0', w: 'model1', e: 'model2' };
    if (key === 'escape') {
      if (preview) preview = null;
      else if (alerts) alerts = false;
      else if (more) more = false;
      else return;
      refresh();
    } else if (key === 'arrowleft' || key === 'arrowright') stepDial(key === 'arrowright' ? 1 : -1);
    else if (event.altKey && key === 'arrowdown') act('next');
    else if (key === 'arrowdown' || key === 'arrowup') {
      const index = rows.findIndex(row => row.id === scope) - page * PAGE_SIZE;
      select(Math.max(0, Math.min(PAGE_SIZE - 1, index + (key === 'arrowdown' ? 1 : -1))));
    } else if (actionsByKey[key]) act(actionsByKey[key]);
    else return;
    event.preventDefault();
  }, { signal: abort.signal });
  const dial = get<HTMLButtonElement>('te-dial');
  dial.addEventListener('wheel', event => {
    if (!active || !event.isTrusted || !event.deltaY) return;
    stepDial(event.deltaY < 0 ? 1 : -1);
    event.preventDefault();
  }, { passive: false, signal: abort.signal });
  let pointerAt: number | null = null;
  let dialMoved = false;
  dial.addEventListener('pointerdown', event => {
    if (!active || !event.isTrusted || event.button !== 0) return;
    pointerAt = event.clientY; dialMoved = false;
    dial.setPointerCapture(event.pointerId);
    if (preview) { holdingDial = true; refresh(); }
  }, { signal: abort.signal });
  dial.addEventListener('pointermove', event => {
    if (pointerAt === null || Math.abs(pointerAt - event.clientY) < 14 || !event.isTrusted) return;
    dialMoved = true; holdingDial = false;
    stepDial(pointerAt > event.clientY ? 1 : -1); pointerAt = event.clientY;
  }, { signal: abort.signal });
  const release = () => { pointerAt = null; if (holdingDial) { holdingDial = false; refresh(); } };
  dial.addEventListener('lostpointercapture', release, { signal: abort.signal });
  dial.addEventListener('click', event => {
    if (!dialMoved) return;
    dialMoved = false; event.stopPropagation();
  }, { signal: abort.signal });

  const configure: CockpitView['configure'] = (value, _threshold, used, _models, order = [], hidden = []) => {
    appearance = value; showUsed = used === true; setMemberOrder(order); setHiddenMembers(hidden); refresh();
  };
  const view: Omit<CockpitView, 'render'> = {
    configure,
    updateAppearance(value, now, threshold, used, all, order, hidden) {
      if (model) model = { ...model, now };
      configure(value, threshold, used, all, order, hidden);
    },
    shell(value: ShellState) {
      range = value.range ?? INITIAL_RANGE;
      const revision = value.scopeRevision ?? 0;
      if (!scope.startsWith('consent:') || value.scope !== hostScope || revision !== hostScopeRevision) scope = value.scope;
      hostScope = value.scope; hostScopeRevision = revision;
      refresh();
    },
    active(value) { active = value; root.inert = !value; },
    nextDeadline() { return model ? quotaDeadline(rows, model.now) : null; },
    tick(now) { if (model) { model = { ...model, now }; refresh(); } },
    detected(tools) { detected = tools; refresh(); },
    clear() {
      model = null; detected = []; page = 0; scope = 'all'; preview = null; alerts = false; more = false; modelID = '';
      refresh();
    },
    dispose() { abort.abort(); root.replaceChildren(); model = null; detected = []; },
  };
  return { view, render(value: DeckModel) { model = value; refresh(); }, dispose() { abort.abort(); } };
}

export function createTESkin(): CockpitSkin {
  let mounted: ReturnType<typeof paint> | undefined;
  return {
    mount(root, actions) { mounted = paint(root, actions); return mounted; },
    render(model) { mounted?.render(model); },
    geometry: () => teGeometry,
    tourTargets: {},
    visualScenes: ['te-deck-silver', 'te-deck-black'],
  };
}
