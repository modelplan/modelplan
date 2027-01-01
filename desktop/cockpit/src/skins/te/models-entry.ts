// SPDX-License-Identifier: MIT
// #2098: what the entry view of the Models page compares, and the verdict block under its chart.
import { shortModelName } from '../../../shared/runtime/model-display.js';
import { modelTeaching, comparisonOf, type DisplayModel, type ModelFacts } from '../../display/model-facts.js';
export * from '../../display/model-facts.js';
import { modelLevelTarget } from '../../display/models-page.js';
import { teModelWords } from '../../strings/te/models.js';
import { effortMark } from './dot.js';
import { fitName, nameHTML, unlistedNameHTML, escapeHTML as html } from './label.js';
import { teWhereWords } from '../../strings/te/where.js';
import { abilityChange, multiplier } from './overlays/comparison.js';
import type { ModelKey } from './quota.js';

type Locale = keyof typeof teModelWords;

export function undrawnLine(missing: readonly DisplayModel[], keys: readonly DisplayModel[], locale: Locale) {
  if (!missing.length) return '';
  const names = missing.map((key, index) =>
    `<span>${index ? ' · ' : ''}<button type="button" data-act="chart-model:${keys.indexOf(key)}">${html(key.fullName)}</button></span>`);
  return `<div data-role="te-undrawn">${html(teModelWords[locale].notOnChart)} ${names.join('')}<button type="button" data-act="chart-more" hidden></button></div>`;
}

/** Fit the whole names after layout, including the room needed for the overflow button. */
export function fitModelsHeader(top: HTMLElement) {
  const lines = top.querySelectorAll<HTMLElement>('[data-role=te-undrawn], .te-earlier-scores');
  if (!lines.length) return;
  const title = top.querySelector<HTMLElement>('.te-screen-title')!;
  // A long count can leave too little room for the legend next to the title and the open-mark note.
  title.removeAttribute('data-wrap-legend');
  // Give the legend its own line when the no-speed note and unscored count share the 3D title.
  title.toggleAttribute('data-wrap-legend', title.scrollWidth > title.clientWidth || !!title.querySelector('[data-no-speed]'));
  for (const line of lines) fitModelNames(line);
}

function fitModelNames(line: HTMLElement) {
  const names = [...line.querySelectorAll<HTMLElement>('span')];
  const more = line.querySelector<HTMLButtonElement>('[data-act=chart-more]')!;
  more.hidden = true;
  for (const name of names) name.hidden = false;
  const fits = () => (more.hidden ? names[names.length - 1] : more).getBoundingClientRect().right <= line.getBoundingClientRect().right;
  for (let i = names.length - 1; i >= 0 && !fits(); i--) {
    names[i].hidden = true;
    more.hidden = false;
    more.textContent = '+' + (names.length - i);
  }
  more.disabled = more.hidden;
  for (const name of names) name.querySelector('button')!.disabled = name.hidden;
}

/** No current point means no comparison. A successor uses the same action as pressing its chart label. */
export function missingScore(key: DisplayModel, keys: readonly DisplayModel[], locale: Locale) {
  const words = teModelWords[locale];
  const next = keys.find(entry => entry.model.id === key.successorID);
  const link = next ? `<p>${html(words.newerModel)} <button type="button" class="te-outline" data-act="chart-model:${keys.indexOf(next)}">${html(next.fullName)}</button></p>` : '';
  const { earlier } = key;
  const name = key.unlisted ? unlistedNameHTML(key.fullName, teWhereWords[locale].unlistedModel) :
    nameHTML(key.fullName, 'span', 'te-compare-name');
  const marker = key.unlisted ? `<p><small class="te-unlisted">${html(words.unlisted)}</small></p>` : '';
  if (!earlier) return `<h2>${name}</h2>${marker}<p data-role="te-no-score">${html(words.noScoreYet)}</p>${link}`;
  return `<h2>${name} · ${html(words.earlierScore)}</h2>
    <p>${html(words.earlierBenchmark(earlier.asOf))}</p>
    <p>${earlier.effort ? html(effortMark(earlier.effort)) + ' · ' : ''}${html(words.columns.ability)} ${earlier.ability} · ${html(words.columns.cost)} — · ${html(words.columns.speed)} —</p>
    <p class="te-muted">${html(earlier.effort ? words.earlierLimits : words.earlierLimitsNoLevel)}</p>${link}`;
}

/** Keep earlier measurements off the current cost and speed axes, where a position would invent both values. */
export function earlierMarks(earlier: readonly DisplayModel[], keys: readonly DisplayModel[], locale: Locale) {
  const words = teModelWords[locale];
  const marks = earlier.map(key => {
    const index = keys.indexOf(key);
    const caption = html(key.fullName + ' · ' + words.earlierScore);
    return `<span><button type="button" data-act="chart-model:${index}" title="${caption}">
      <svg width="12" height="12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.4 2.31"/></svg>${caption}</button></span>`;
  });
  return marks.length ? `<div class="te-earlier-scores">${marks.join('')}<button type="button" data-act="chart-more" hidden></button></div>` : '';
}

/**
 * The verdict and the answer table about the lit model, on the Deck's grid (#2098, design review of 83490105). Undefined
 * when the lit model has no point to compare from (no published score): the caller keeps the lower area it had.
 */
export function entryLower(keys: readonly ModelKey[], lit: ModelKey, showAll: boolean, facts: ModelFacts, locale: Locale,
  comparison = comparisonOf(keys, lit.model.id, showAll, facts)) {
  const { mode, base, verdict, beyondPlans, provisionalStronger, rows, points } = comparison;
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
  const hint = (pair: boolean) => {
    const forms = modelTeaching(facts, locale, pair);
    return forms.length ? `<small data-role="te-entry-hint" data-forms="${html(JSON.stringify(forms))}">${html(forms[0]!)}</small>` : '';
  };
  // The qualifier stands on its own line under the head, which has no room for it beside a verdict.
  const note = provisionalStronger ? `<span data-role="te-verdict-note">${html(words.provisionalNote)}</span>` : '';
  const head = (said: string, pair = false) => `<h2 class="te-compare-head">${plate}<span data-role="te-verdict"${verdict ? ` data-verdict="${verdict}"` : ''}>${
    said}</span>${note}${hint(pair)}</h2>`;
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
  const nameButton = (point: typeof base, content: string, title: string) => {
    const { index, destination } = modelLevelTarget(keys, point.modelId, locale);
    return `<button type="button" class="te-entry-name" data-glass-stop data-act="chart-model:${index}" aria-label="${html(
      point.name + ' · ' + destination)}" title="${html(title)}">${content}</button>`;
  };
  // Two models and no more: the pair itself, each figure with its two bars.
  const others = points.filter(point => !(point.modelId === base.modelId && point.effort === base.effort));
  if (!levels && others.length === 1 && rows.cheapestStronger) {
    const other = others[0]!, row = rows.cheapestStronger;
    const speed = (time: number | null) => time === null ? 0 : 1 / time;
    const pair = [[other.ability, base.ability], [other.cost, base.cost], [speed(other.time), speed(base.time)]];
    const name = shortModelName(other.name, peers);
    const pairName = (tag: 'b' | 'small', point: typeof base) => {
      const short = html(shortModelName(point.name, peers));
      return nameButton(point, `<${tag} data-name="${short}" title="${html(point.name)}">${short}</${tag}>`, point.name);
    };
    const cells = figures(row).map((figure, index) => {
      const [mine, theirs] = pair[index]!, most = Math.max(mine!, theirs!) || 1;
      const bar = (value: number, kind: string) => `<i class="${kind}" data-width="${Math.max(2, 80 * value / most).toFixed(1)}"></i>`;
      return `<div data-role="te-pair-figure" role="group" aria-label="${html(columns[index] + ' ' + figure)}"><b>${figure}</b>${
        bar(mine!, 'other')}${bar(theirs!, 'base')}<small>${words.captions[index]}</small></div>`;
    }).join('');
    const headName = `<span data-name="${html(name)}" title="${html(other.name)}">${html(name)}</span> `;
    return `${head(headName + tier(other.modelId, other.effort), true)}<div class="te-entry-pair" data-role="te-answer" data-answer="pair" data-model-id="${
      html(other.modelId)}" role="group" aria-label="${html(reference)}">${titles}<span class="te-entry-names">${
      pairName('b', other)}${pairName('small', base)}</span>${cells}</div>`;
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
      ${levels ? `<b class="te-entry-name" title="${html(full)}">${who}</b>` : nameButton(row.point, who, full)}${values.map((value, column) => {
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
    // The cheapest stronger label can move to the cost if that figure has no reason of its own.
    const cost = figures[1];
    if (column === 0 && !row.dataset.nearest && cost && !cost.hasAttribute('data-deciding')) cells.push(cost);
    why.hidden = false;
    why.style.whiteSpace = 'nowrap';
    why.hidden = !cells.some(cell => {
      cell.append(why);
      return why.getBoundingClientRect().right <= cell.getBoundingClientRect().right;
    });
  }
}
