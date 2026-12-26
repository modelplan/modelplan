// SPDX-License-Identifier: MIT
// #2098: what the entry view of the Models page compares, and the verdict block under its chart.
import type { WireCockpitData } from '../../../generated/wire.js';
import { providerCatalogue } from '../../../generated/providers.js';
import { displayEffort, shortModelName } from '../../../shared/runtime/model-display.js';
import { hasHiddenMembers } from '../../members.js';
import { memberModelList } from '../../plan-models.js';
import type { CockpitRange } from '../../range.js';
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import { fitName, escapeHTML as html } from './label.js';
import { buildModelsComparison } from './models-comparison.js';
import { abilityChange, multiplier } from './overlays/comparison.js';
import { publishedModelLookup, type ModelKey, type QuotaRow } from './quota.js';

type Locale = keyof typeof teModelWords;

export const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];

/** What the keys alone do not say about the current scope. */
export type ModelFacts = {
  /** One subscription is selected: its own models, or the levels of its only model. */
  subscription?: boolean;
  lastUsedAt?: ReadonlyMap<string, number>;
  usedEfforts?: ReadonlyMap<string, ReadonlySet<string>>;
  /** The knob is trying a level: the lit model's line shows. */
  unfolded?: boolean;
  /** No key is lit: the chart alone marks the model, whose point can still be pressed. */
  chartOnly?: boolean;
  /** #2887: the levels the knob can choose for the lit model, which the chart's levels preview when pressed. */
  pressable?: readonly string[];
  /** False when no local history was read for the scope: a model with no record is then not known to be unused. */
  read?: boolean;
  /** A press on Models would now give a 3D view: only then does the hint offer one. */
  threeD?: boolean;
};

/** Whether local history was read for the subscriptions in scope, so that "not used" can be said of them. */
export function historyRead(data: WireCockpitData | undefined, rows: readonly QuotaRow[]) {
  const history = data?.history;
  return history?.coverage === 'local-history' &&
    history.subscriptions.some(binding => rows.some(row => row.id === binding.subscriptionRef));
}

/**
 * #3217: one read tool does not tell the use of another's models. While a tool of the scope has no history read (no binding,
 * or it waits for permission), a model not seen used counts as unused only where a read tool offers it and no unread one does.
 */
export function unreadUnknown(keys: readonly ModelKey[], data: WireCockpitData | undefined, rows: readonly QuotaRow[],
  waiting: ReadonlySet<string>): readonly ModelKey[] {
  if (!data || !historyRead(data, rows)) return keys;
  const tools = new Set(rows.filter(row => !waiting.has(row.row.id) && historyRead(data, [row])).map(row => row.row.id));
  if (!waiting.size && rows.every(row => tools.has(row.row.id))) return keys;
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const carriers = rows.flatMap(row => row.account?.subscriptionRef === row.id && verified.has(row.id) ? [{
    read: tools.has(row.row.id),
    makerIDs: providerCatalogue.providers.find(provider => provider.id === row.row.id)?.defaultMakers ?? [],
    models: memberModelList(data, row.row.id, row.account.plan.id, row.account.subscriptionRef),
  }] : []);
  const developers = publishedModelLookup(data.details);
  return keys.map(key => {
    if (!key.unused || key.useUnknown) return key;
    const developer = developers.get(key.model.id)?.developerId;
    const offering = carriers.filter(carrier => carrier.models ? carrier.models.has(key.model.id) :
      (carrier.makerIDs as readonly string[]).includes(developer ?? ''));
    return offering.length && offering.every(carrier => carrier.read) ? key : { ...key, useUnknown: true };
  });
}

/**
 * When each model of the scope last ran, also before the selected range, and the levels it ran at inside it.
 * All with a hidden subscription reads the visible ones only: unbound records and Go's All scope include the hidden.
 */
export function modelUsage(data: WireCockpitData | undefined, rows: readonly QuotaRow[], selected: boolean,
  range: CockpitRange, now: number) {
  const lastUsedAt = new Map<string, number>();
  const usedEfforts = new Map<string, Set<string>>();
  if (!data) return { lastUsedAt, usedEfforts };
  const hidden = !selected && hasHiddenMembers(data);
  const verified = new Set(data.subscriptions.map(subscription => subscription.subscriptionRef));
  const refs = new Set(rows.flatMap(row =>
    row.account?.subscriptionRef === row.id && verified.has(row.id) ? [row.id] : []));
  const visible = (ref: string | null) => ref === null ? !selected && !hidden : refs.has(ref);
  const today = new Date(now);
  const daysBack = range === 'today' ? 0 : range === '7d' ? 6 : 29;
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysBack).getTime();
  const note = (model: string | null, effort: string | null, observedAt: string) => {
    const at = Date.parse(observedAt);
    if (!model || !(at <= now)) return;
    lastUsedAt.set(model, Math.max(at, lastUsedAt.get(model) ?? at));
    if (effort && at >= since) usedEfforts.set(model, (usedEfforts.get(model) ?? new Set<string>()).add(effort));
  };
  const usage = data.history?.coverage === 'local-history' ? data.history.usage : undefined;
  const windows = [usage?.today, usage?.recent7d, usage?.recent30d];
  for (const session of [...windows.flatMap(window => window?.sessions ?? []),
    ...data.details?.recentSessions ?? [], ...data.details?.sessions ?? []]) {
    if (visible(session.subscriptionRef) && !('modelApprox' in session && session.modelApprox)) {
      note(session.model, session.effort, session.lastObservedAt);
    }
  }
  for (const window of windows) {
    for (const scope of window?.subscriptionProjects ?? []) {
      if (refs.has(scope.subscriptionRef)) for (const model of scope.models ?? []) note(model.model, model.effort, model.lastObservedAt);
    }
    if (visible(null)) for (const model of window?.unboundModels ?? []) note(model.model, model.effort, model.lastObservedAt);
  }
  const comparisons = data.details?.effortComparisons;
  const scope = selected ? [...refs][0] : hidden ? undefined : 'all';
  for (const window of comparisons ? [comparisons.today, comparisons.recent7d, comparisons.recent30d] : []) {
    const ranked = window.find(entry => entry.scope === scope);
    for (const entry of [...ranked?.models ?? [], ...ranked?.liveModels ?? []]) {
      if (entry.current) note(entry.model, entry.current.effort, entry.current.observedAt);
    }
  }
  return { lastUsedAt, usedEfforts };
}

type Level = ModelKey['model']['efforts'][number];
/** The one filter for what the chart can draw: its points and the reference tier its labels name. */
export const plottable = (level: Level): level is Level & { ability: number; cost: number } =>
  tiers.includes(level.effort) && level.ability !== null && level.cost !== null && level.cost > 0;

/** The level a key's one point stands at; none when nothing published can place the model on the chart. */
export const pointEffort = (key: ModelKey) =>
  displayEffort(key.model.efforts.filter(plottable), key.model.recommended).effort?.effort;

/** The used models the chart cannot draw: unlisted, or without a published score to place them by. */
export const unscoredCount = (keys: readonly ModelKey[]) =>
  keys.filter(key => !key.unused && !key.chartExcluded && !pointEffort(key)).length;

/** The keys keep the order slice 1 expects: used in usage order, then each subscription's strongest ★, then the rest. */
export function comparisonOf(keys: readonly ModelKey[], selectedModelId: string | undefined, showAll: boolean,
  facts: ModelFacts = {}) {
  const models = keys.filter(key => !key.chartExcluded).flatMap(key => {
    const efforts = key.model.efforts.filter(plottable);
    const recommended = pointEffort(key);
    if (!recommended) return [];
    const usedEfforts = new Set(facts.usedEfforts?.get(key.model.id));
    if (key.current) usedEfforts.add(key.current);
    return [{ model: { id: key.model.id, name: key.model.name, recommended, efforts }, used: !key.unused, extra: key.extra, useUnknown: key.useUnknown,
      lastUsedAt: facts.lastUsedAt?.get(key.model.id), usedEfforts }];
  });
  const comparison = buildModelsComparison(models, { selectedModelId, showAll,
    subscriptionModelIds: facts.subscription ? new Set(models.map(entry => entry.model.id)) : undefined });
  return { ...comparison, models };
}

/**
 * The verdict and the answer table about the lit model, on the Deck's grid (#2098, design review of 83490105). Undefined
 * when the lit model has no point to compare from (no published score): the caller keeps the lower area it had.
 */
export function entryLower(keys: readonly ModelKey[], lit: ModelKey, showAll: boolean, facts: ModelFacts, locale: Locale) {
  const { mode, base, verdict, beyondPlans, provisionalStronger, rows, points } =
    comparisonOf(keys, lit.model.id, showAll, facts);
  if (!base || base.modelId !== lit.model.id) return;
  const words = teModelWords[locale];
  const levels = mode === 'levels';
  const peers = keys.map(key => key.model.name);
  const star = (modelId: string, effort: string) => {
    const model = keys.find(key => key.model.id === modelId)!.model;
    return effort === model.recommended || model.efforts.some(level => level.effort === effort && level.star);
  };
  const tier = (modelId: string, effort: string) => (star(modelId, effort) ? '<i class="star">★</i>' : '') + effortMark(effort);
  const spokenTier = (modelId: string, effort: string) => (star(modelId, effort) ? '★' : '') + effortMark(effort);
  // The base is on a plate: every figure below is relative to it.
  const reference = words.vs + shortModelName(base.name, peers) + ' ' + spokenTier(base.modelId, base.effort);
  const plate = `<b class="te-entry-plate" data-name="${html(shortModelName(base.name, peers))}" data-before="${html(words.vs)}" title="${
    html(base.name)}" data-role="te-base">${html(words.vs + shortModelName(base.name, peers) + ' ')}<span>${tier(base.modelId, base.effort)}</span></b>`;
  // The hint says what the knob does, in the longest of its forms that has room. With no knob only 3D is left to say,
  // and where Models would give no 3D view nothing names it.
  const hint = (all: readonly string[]) => {
    const forms = facts.threeD ? all : all.filter(form => !form.includes(words.threeDHint));
    return forms.length ? `<small data-role="te-entry-hint" data-forms="${html(JSON.stringify(forms))}">${html(forms[0]!)}</small>` : '';
  };
  const hints: readonly string[] = facts.chartOnly ? [words.threeDHint] : words.entryHints;
  // The qualifier stands on its own line under the head, which has no room for it beside a verdict.
  const note = provisionalStronger ? `<span data-role="te-verdict-note">${html(words.provisionalNote)}</span>` : '';
  const head = (said: string, forms = hints) => `<h2 class="te-compare-head">${plate}<span data-role="te-verdict"${verdict ? ` data-verdict="${verdict}"` : ''}>${
    said}</span>${note}${hint(forms)}</h2>`;
  // A tentative ability is not compared with another model, so there is no answer to give, and none to invent.
  if (!verdict) return head(html(words.notCompared));
  // Without a published time on both sides there is no speed column and no "fastest" row at all (#2098 slice 1).
  const timed = !!rows.fastest;
  type Row = NonNullable<typeof rows.fastest>;
  const figures = (row: Row) => [
    row.close ? words.close : abilityChange(base.ability > 0 ? Math.round(row.abilityDelta / base.ability * 100) : null),
    multiplier(row.costRatio), row.speedRatio === null ? '—' : multiplier(row.speedRatio),
  ].slice(0, timed ? 3 : 2);
  const columns = [words.columns.ability, words.columns.cost, words.columns.speed].slice(0, timed ? 3 : 2);
  const titles = `<div class="te-entry-columns" aria-hidden="true">${columns.map(column => `<span>${column}</span>`).join('')}</div>`;
  // Two models and no more: the pair itself, each figure with its two bars.
  const others = points.filter(point => !(point.modelId === base.modelId && point.effort === base.effort));
  if (!levels && others.length === 1 && rows.cheapestStronger) {
    const other = others[0]!, row = rows.cheapestStronger;
    const speed = (time: number | null) => time === null ? 0 : 1 / time;
    const pair = [[other.ability, base.ability], [other.cost, base.cost], [speed(other.time), speed(base.time)]];
    const name = shortModelName(other.name, peers);
    const pairName = (tag: 'b' | 'small', full: string, short: string) =>
      `<${tag} data-name="${html(short)}" title="${html(full)}">${html(short)}</${tag}>`;
    const cells = figures(row).map((figure, index) => {
      const [mine, theirs] = pair[index]!, most = Math.max(mine!, theirs!) || 1;
      const bar = (value: number, kind: string) => `<i class="${kind}" data-width="${Math.max(2, 80 * value / most).toFixed(1)}"></i>`;
      return `<div data-role="te-pair-figure" role="group" aria-label="${html(columns[index] + ' ' + figure)}"><b>${figure}</b>${
        bar(mine!, 'other')}${bar(theirs!, 'base')}<small>${words.captions[index]}</small></div>`;
    }).join('');
    const headName = `<span data-name="${html(name)}" title="${html(other.name)}">${html(name)}</span> `;
    return `${head(headName + tier(other.modelId, other.effort), words.pairHints)}<div class="te-entry-pair" data-role="te-answer" data-answer="pair" data-model-id="${
      html(other.modelId)}" role="group" aria-label="${html(reference)}">${titles}<span class="te-entry-names">${
      pairName('b', other.name, name)}${pairName('small', base.name, shortModelName(base.name, peers))}</span>${cells}</div>`;
  }
  // Each answer refers to the same point for a given model or level. Keep its first place in the table,
  // and use the first nearest answer only when the point won no category.
  const grouped = new Map<Row['point'], { id: keyof typeof rows; row: Row; index: number }[]>();
  for (const [index, id] of (['cheapestStronger', 'strongestCheaper', 'fastest'] as const).entries()) {
    const row = rows[id];
    if (!row) continue;
    const group = grouped.get(row.point) ?? [];
    group.push({ id, row, index });
    grouped.set(row.point, group);
  }
  const table = [...grouped.values()].map(group => {
    const qualified = group.filter(answer => !answer.row.nearest);
    const reasons = qualified.length ? qualified : [group[0]!];
    const { id, row } = reasons[0]!;
    const { modelId, name, effort, used } = row.point;
    const full = name + ' ' + spokenTier(modelId, effort);
    // One model's levels are told apart by their level alone.
    const who = levels ? `<i class="te-answer-tier">${tier(modelId, effort)}</i>` : `<span class="te-name" data-name="${html(shortModelName(name, peers))}">${html(shortModelName(name, peers))}</span>`;
    const values = figures(row);
    const spoken = [...reasons.map(answer => words.answers[answer.index]), full, ...values.map((value, column) => columns[column] + ' ' + value),
      ...used ? [words.used] : facts.read === false || keys.find(key => key.model.id === modelId)!.useUnknown ? [] : [words.unused]].join(' · ');
    return `<div class="te-entry-row" data-role="te-answer" data-answer="${id}" data-model-id="${html(modelId)}"${row.nearest ? ' data-nearest="true"' : ''} role="group" aria-label="${html(spoken)}">
      <b class="te-entry-name" title="${html(full)}">${who}</b>${values.map((value, column) => {
        const reason = reasons.find(answer => answer.index === column);
        if (!reason) return `<span class="te-entry-figure"><strong>${value}</strong></span>`;
        const why = row.nearest ? words.nearest : words.reasons[column]!;
        return `<span class="te-entry-figure" data-deciding="true"><strong data-role="te-answer-gain">${value}</strong><em data-role="te-answer-why" data-column="${column}">${why}</em></span>`;
      }).join('')}</div>`;
  }).join('');
  const said = (beyondPlans ? words.planVerdict[verdict as keyof typeof words.planVerdict] : undefined) ??
    (levels ? words.levelVerdict : words.verdict)[verdict as keyof typeof words.verdict];
  return `${head(html(said))}<div class="te-verdict-answers" data-columns="${columns.length}" role="group" aria-label="${html(reference)}">${titles}${table}</div>`;
}

/** The middle cut of the model keys: the family is shortened, and the version with its size word stays. */
function cutName(name: string, fits: (text: string) => boolean) {
  const tail = name.match(/[- ][A-Za-z]{0,2}\d+(?:\.\d+)*(?:[- ][A-Za-z]+)*$/)?.[0] ?? '';
  const short = fitName(name.slice(0, name.length - tail.length), tail, fits);
  return fits(short) ? short : fitName(name, '', fits);
}

/** An element's width with nothing squeezing it, in fractions: under a point too wide already draws "…" (#2919). */
function natural(element: HTMLElement) {
  Object.assign(element.style, { width: 'max-content', maxWidth: 'none', flexShrink: '0' });
  const { width } = element.getBoundingClientRect();
  Object.assign(element.style, { width: '', maxWidth: '', flexShrink: '' });
  return width;
}

/** Names too wide for their place are cut in the middle. The hint takes its longest form that leaves 14 px before it,
 * else goes; a reason stands only where it fits. */
export function fitEntry(lower: HTMLElement) {
  const names = [...lower.querySelectorAll<HTMLElement>('[data-name]')];
  // The plate names its model between "vs " and the level; elsewhere the name is all the element says.
  const write = (node: HTMLElement, text: string) => {
    if (node.dataset.before === undefined) node.textContent = text;
    else node.firstChild!.textContent = node.dataset.before + text + ' ';
  };
  for (const node of names) write(node, node.dataset.name!);
  // The hint is fitted after the names: while they are measured it takes no room.
  const hint = lower.querySelector<HTMLElement>('[data-role=te-entry-hint]');
  if (hint) hint.hidden = true;
  // The plate takes what the head leaves it, so it is cut last.
  for (const node of names.sort((a, b) => Number(a.dataset.before !== undefined) - Number(b.dataset.before !== undefined))) {
    // In the head, the other model of a pair shares the line with the plate: it keeps at least half of it.
    const said = node.closest<HTMLElement>('[data-role=te-verdict]');
    const plate = said?.parentElement!.querySelector<HTMLElement>('[data-role=te-base]');
    const room = said && Math.max(said.parentElement!.clientWidth - natural(plate!) - 9, (said.parentElement!.clientWidth - 9) / 2);
    const column = node.closest<HTMLElement>('.te-entry-name') ?? node;
    write(node, cutName(node.dataset.name!, text => {
      write(node, text);
      return said ? natural(said) <= room! : natural(node) <= column.getBoundingClientRect().width + .05;
    }));
  }
  const verdict = lower.querySelector<HTMLElement>('[data-role=te-verdict]');
  if (hint && verdict) {
    hint.hidden = false;
    hint.hidden = !(JSON.parse(hint.dataset.forms!) as string[]).some(form => {
      hint.textContent = form;
      return hint.getBoundingClientRect().left - verdict.getBoundingClientRect().right >= 14 && hint.scrollWidth <= hint.clientWidth;
    });
  }
  // The page forbids style attributes, so the bars take their length here.
  for (const bar of lower.querySelectorAll<HTMLElement>('[data-width]')) bar.style.width = bar.dataset.width + 'px';
  for (const why of lower.querySelectorAll<HTMLElement>('[data-role=te-answer-why]')) {
    const row = why.closest<HTMLElement>('.te-entry-row')!;
    const figures = row.querySelectorAll<HTMLElement>('.te-entry-figure');
    const column = Number(why.dataset.column);
    const cells = [figures[column]!];
    // "cheapest" can move to the cost if that figure has no reason of its own.
    const cost = figures[1];
    if (column === 0 && !row.dataset.nearest && cost && !cost.hasAttribute('data-deciding')) cells.push(cost);
    why.hidden = false;
    why.hidden = !cells.some(cell => {
      cell.append(why);
      return cell.scrollWidth <= cell.clientWidth;
    });
  }
}
