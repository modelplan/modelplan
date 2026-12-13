// SPDX-License-Identifier: MIT
import { teRangeNames } from '../../../strings/te/common.js';
import { teModelWords } from '../../../strings/te/models.js';
import { effortMark } from '../dot.js';
import { currentTier, modelRect, modelText, modelTextWidth, starTier, type ModelTier } from '../model-lineup.js';
import type { PageContext } from '../page.js';
import type { ModelKey } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

const positive = (n: number | null) => n !== null && n > 0 ? n : null;
const ratio = (a: number | null, b: number | null) => a !== null && b !== null && b > 0 ? a / b : null;
const speed = (tier: ModelTier) => tier.time !== null && tier.time > 0 ? 1 / tier.time : null;
const effort = (key: ModelKey, tier: ModelTier) =>
  (key.model.recommended === tier.effort ? '★' : '') + effortMark(tier.effort);
const decorated = (text: string) => html(text).replace('★', '<tspan class="star">★</tspan>');
const relative = (value: number) => '×' + Number(value.toPrecision(2));
const percent = (value: number) => {
  const change = Math.round((value - 1) * 100);
  return (change === 0 ? '±' : change < 0 ? '−' : '+') + Math.abs(change) + '%';
};

export function modelComparison(c: TE, v: PageContext, baseline: ModelKey | undefined, ladder: boolean) {
  const words = teModelWords[v.appearance.locale];
  const range = teRangeNames[v.appearance.locale][v.range];
  const key = v.modelKey;
  if (!key) return '';
  const observed = currentTier(key);
  const chosen = ladder ? key.model.efforts.find(tier => tier.effort === v.preview) ?? observed : starTier(key);
  const reference = ladder ? observed : starTier(baseline);
  const chosenMark = chosen ? effort(key, chosen) : '';
  const referenceMark = reference && (ladder || baseline) ? effort(ladder ? key : baseline!, reference) : '';
  const scored = chosen?.ability != null && positive(chosen.cost) !== null;
  const canCompare = scored && reference?.ability != null && positive(reference.cost) !== null;
  const previewing = ladder && !!v.preview;
  const badge = ladder ? (previewing ? words.previewDisplay : words.current.trim()) : words.inspect;
  // The signed mock uses fixed widths in Chinese. Localized badges with longer text grow with the label.
  const badgeWidth = Math.max(ladder ? 44 : 30, Math.ceil(modelTextWidth(badge, 700)) + 12);
  const selection = !scored ? key.model.name : previewing ? chosenMark : `${key.model.name} ${chosenMark}`;
  const offset = chosen && reference ? Math.abs(key.model.efforts.indexOf(chosen) - key.model.efforts.indexOf(reference)) : 0;
  const comparisonTitle = ladder ? `${words.compareWith} ${words.current.trim()} ${referenceMark}${
    previewing && offset === 1 ? ' · ' + words.oneDetent : ''}` :
    `${words.compareWith} ${baseline?.model.name ?? ''} ${referenceMark}（${baseline?.used ?
      v.appearance.locale === 'zh-CN' ? range + words.mostUsed : words.mostUsed + ' · ' + range : words.firstSubscribed}）`;
  const hint = ladder ? (previewing ? words.resetHint + (v.appearance.locale === 'zh-CN' ? ' ' + referenceMark : '') : '') :
    scored && observed ? words.inspectHint : '';
  const titleX = 22 + badgeWidth + 8;
  const trailing = hint ? 436 - modelTextWidth(hint) - 2 : 436;
  const relativeX = Math.max(ladder ? 100 : 154, titleX + modelTextWidth(selection, 700, 14) + 5);
  const fit = (available: number, width: number) => width > available ?
    `textLength="${available.toFixed(2)}" lengthAdjust="spacingAndGlyphs"` : '';
  const comparisonWidth = modelTextWidth(comparisonTitle);
  const showOnSameRow = trailing - relativeX >= comparisonWidth * .87;
  const title = modelRect(22, 10, badgeWidth, 16, 'te-model-badge') +
    modelText(22 + badgeWidth / 2, 22, html(badge), 'te-model-badge-text te-model-bold', 'middle') +
    modelText(titleX, 23, decorated(selection), 'te-model-title te-model-ink') +
    (!scored ? modelText(relativeX + modelTextWidth(words.noScores) <= 436 ? relativeX : 22,
      relativeX + modelTextWidth(words.noScores) <= 436 ? 23 : 40, html(words.noScores)) :
      canCompare ? modelText(showOnSameRow ? relativeX : 22, showOnSameRow ? 23 : 39, html(comparisonTitle), '', 'start',
        showOnSameRow ? fit(trailing - relativeX, comparisonWidth) : '') : '') +
    (hint && titleX + modelTextWidth(selection, 700, 14) <= trailing ?
      modelText(436, 23, html(hint), '', 'end') : '');
  const values = canCompare ? [
    [c.text('ability'), ratio(chosen.ability, reference.ability), true],
    [c.text('cost'), ratio(chosen.cost, reference.cost), false],
    [c.text('speed'), ratio(speed(chosen), speed(reference)), false],
  ] as const : [];
  const metrics = values.map(([label, result, ability], i) => {
    const x = 22 + i * 142;
    // The mock centers parity at six cells. Compress larger cost and speed ratios so nearby values remain distinguishable.
    const stops = result === null ? 0 : Math.log2(result);
    const count = result === null ? 0 : Math.max(0, Math.min(12, Math.round(6 +
      (ability ? (result - 1) * 24 : 4.5 * stops / (1 + .27 * Math.abs(stops))))));
    return modelText(x, 48, html(label)) +
      modelText(x, 72, result === null ? '—' : ability ? percent(result) : relative(result),
        'te-model-reading te-model-ink', 'start', 'data-role="comparison-value"') +
      Array.from({ length: 12 }, (_, index) => modelRect(x + index * 10.5, 80, 9, 5,
        index < count ? 'te-model-cell-lit' : 'te-model-cell')).join('') +
      (result !== null ? modelRect(x + 62, 77, 1.5, 11, ladder ? 'te-model-needle-current' : 'te-model-needle') : '');
  }).join('');
  const axisTier = starTier(baseline);
  const chartReference = ladder && baseline && axisTier?.ability != null && positive(axisTier.cost) !== null &&
    (baseline !== key || axisTier.effort !== observed?.effort) ?
    `${words.axisBaseline} ${baseline.model.name} ${effort(baseline, axisTier)}` : '';
  const basis = ladder && canCompare ?
    `${words.relativeCurrent} ${referenceMark} · ${words.ladderUnits} · ${words.comparisonOnly}` :
    `${words.units}${canCompare ? ' · ' + words.baselineNote +
      baseline?.model.name + ' ' + referenceMark : ''} · ${words.comparisonOnly}`;
  const guideNames = v.models.filter(model => model.used && (
    starTier(model)?.ability == null || !positive(starTier(model)?.cost ?? null))).map(model => model.model.name);
  const legend = `${words.dotGuide.replace('{range}', range)} · ${words.noScoreList} ${guideNames.join('、') || words.noScoreNone}`;
  const onlyUsed = !ladder && key === baseline && key.used && v.models.filter(model => model.used).length === 1 &&
    v.models.some(model => !model.used && starTier(model)?.ability != null && positive(starTier(model)?.cost ?? null));
  function lines(text: string, y: number, compact = false) {
    const width = modelTextWidth(text);
    if (compact && width > 414 && width <= 520) return {
      markup: modelText(22, y, html(text), '', 'start', fit(414, width)),
      next: y + 14,
    };
    let line = '';
    let markup = '';
    // Wrap by words in English, and by grapheme-sized characters in Chinese.
    const pieces = v.appearance.locale === 'en' ? text.split(/(\s+)/) : [...text];
    for (const part of pieces) {
      if (line && modelTextWidth(line + part) > 414) {
        markup += modelText(22, y, html(line.trim()));
        y += 14;
        line = '';
      }
      line += part;
    }
    return { markup: markup + modelText(22, y, html(line.trim())), next: y + 14 };
  }
  const footnote = lines(basis, 106, true);
  const noteY = footnote.next - 3;
  const bottom = ladder && !chartReference ? { markup: '', next: footnote.next } :
    lines(ladder ? chartReference : legend, noteY, true);
  const height = Math.max(120, bottom.next - 8);
  const unavailable = !ladder && scored && baseline && !canCompare;
  const visibleMetrics = onlyUsed ? modelText(22, 65, html(words.onlyUsed), 'te-model-ink') :
    unavailable ? lines(words.noBaseline, 65).markup : metrics;
  return `<svg class="te-model-comparison" data-role="te-model-comparison" viewBox="0 0 448 ${height}"
    width="448" height="${height}" aria-label="${html(selection + (scored ? '' : ' · ' + words.noScores))}">
    ${modelRect(12, 0, 424, 1, 'te-model-rule')}${title}${visibleMetrics}${footnote.markup}${bottom.markup}</svg>`;
}
