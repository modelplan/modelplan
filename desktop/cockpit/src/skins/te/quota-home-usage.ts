// SPDX-License-Identifier: MIT
import type { CockpitRange } from '../../range.js';
import { shortModelName } from '../../../shared/runtime/model-display.js';
import { sessionTool } from '../../session-binding.js';
import { unlistedHTML } from './label.js';
import { estCostText } from '../../prototype-cost.js';
import { tePageNames, teRangeNames } from '../../strings/te/common.js';
import { teHomeQuotaWords } from '../../strings/te/quota.js';
import { teWhereWords } from '../../strings/te/where.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { effortMark } from './dot.js';
import { modelKeys, publishedModelLookup, type QuotaRow } from './quota.js';
import type { TE } from './state.js';
import { escapeHTML as html } from './tape.js';
import { subscriptionUsageTotals } from './usage.js';
import { addLocalCounts, localCountUnit, localCountWindows, missingUsageWords, quotaUsageView, usageNumber, vendorDoesNotReportUsage } from './usage-data.js';

export function renderHomeUsage(c: TE, currentDay: boolean, countedAt: number, now = countedAt) {
  const all = homeUsage(c, currentDay, countedAt, c.tapeHome ?? c.range, now);
  const today = homeUsage(c, currentDay, countedAt, 'today', now);
  const week = homeUsage(c, currentDay, countedAt, '7d', now);
  return { column: all.column, detailRows: (row: QuotaRow) => [today.detailRow(row), week.detailRow(row)] };
}

function homeUsage(c: TE, currentDay: boolean, countedAt: number, committedRange: CockpitRange, now: number) {
  const locale = c.appearance.locale;
  const words = teHomeQuotaWords[locale], usageWords = teUsageWords[locale];
  const range = teRangeNames[locale][committedRange];
  const page = tePageNames[locale][1];
  // Q20: after local midnight today has no record yet (not "this vendor gives no usage"); 7 and 30 days keep the last figures, dated.
  const newDay = !currentDay && committedRange === 'today';
  // D895 B2: this narrow column leaves out the year ("As of Nov 4"); the hover text keeps it.
  const stamped = !currentDay && committedRange !== 'today' && Number.isFinite(countedAt);
  const { todaySpend } = quotaUsageView(c.model?.data, c.rows, currentDay, committedRange, stamped);
  const values = new Map(subscriptionUsageTotals(c.model?.data, c.rows, committedRange, now, locale, currentDay, countedAt));
  if (currentDay || stamped) addLocalCounts(values, c.model?.data, c.rows, committedRange);
  const asOf = stamped ? usageWords.asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' })) : '';
  const asOfTitle = stamped ? usageWords.asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })) : '';

  const history = c.model?.data.history?.coverage === 'local-history' ? c.model.data.history : null;
  const bindings = history?.usage?.[committedRange === 'today' ? 'today' : committedRange === '7d' ? 'recent7d' : 'recent30d']?.bindings;
  const unassignedTools = new Set(bindings?.filter(binding => binding.subscriptionRef === null &&
    (binding.sessions || binding.tokens.total || binding.tokens.output)).map(binding => sessionTool(binding.source)));
  const hasUnassigned = c.rows.some(row => unassignedTools.has(row.row.id));
  // #2609: a zero counts only what the account can claim, so it is no proof of no use beside unassigned history.
  function emptyLine(row: QuotaRow, used?: boolean) {
    const unassigned = unassignedTools.has(row.row.id);
    if (used && !unassigned) return '';
    const [title, text] = unassigned ? [teWhereWords[locale].quotaUnboundHistory, words.unassignedHistory] : [words.unusedRangeTitle, words.unusedRange];
    return '<small class="te-home-line-two" title="' + html(title) + '">' + html(text) + '</small>';
  }

  function reading(row: QuotaRow, single: boolean) {
    const usage = values.get(row.id);
    if (row.account?.kind === 'api') {
      const usd = single ? usage?.usd : todaySpend.get(row.id);
      if (usd != null) {
        const money = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd);
        return '<b class="te-home-line-one">$' + html(money) + ' <sup>' + (single ? range : c.text('today')) +
          '</sup></b><small class="te-home-line-two" title="' + html(c.text('payAsYouGo') + ' · ' + c.text('noReset')) + '">' + c.text('payAsYouGo') + ' · ' + c.text('noReset') + '</small>';
      }
    }
    // #2991: midnight changes nothing for a tool that the totals do not count, so its state comes first.
    const missing = usage ? undefined : missingUsageWords(c.model?.data, row, locale);
    if (missing) return '<small class="te-home-line-one" title="' + html(missing.title) + '">' + html(missing.short) + '</small>' +
      (missing.detail ? '<small class="te-home-line-two" title="' + html(missing.title) + '">' + html(missing.detail) + '</small>' : '');
    // D895 B1: English breaks the sentence over two lines ("Nothing recorded" / "today yet"); Chinese is one line.
    if (newDay) return usageWords.noTodayHome.map((line, index) => '<small class="te-home-line-' + (index ? 'two' : 'one') + '">' + html(line) + '</small>').join('');
    // #2592: this column describes usage only. A failed read is no proof that the provider reports no usage.
    if (!usage) {
      const tool = row.row.name[c.appearance.locale === 'en' ? 'en' : 'zh'];
      return '<small class="te-home-line-one">' + usageWords.noRecord + '</small>' + (vendorDoesNotReportUsage(row) ?
        '<small class="te-home-line-two" title="' + html(words.noUsageSourceTitle.replace('{tool}', tool)) + '">' + words.noUsageSource + '</small>' : '');
    }
    const [amount, suffix] = usageNumber(usage.tokens);
    const output = usage.unit === 'output';
    const unit = output ? usageWords.outputShort : usageWords.tokens;
    // The column is narrow: an output figure shows "12.3 M output" and keeps the whole text in the title.
    // A local count names its measure there too, and says on the second line that it was observed.
    const title = usage.localObserved ? ' title="' + html([amount, suffix, localCountUnit(usage.unit === 'total' ? 'reader-total' : usage.unit, locale)].filter(Boolean).join(' ') + ' · ' + usageWords.localObserved + (usage.partial ? ' · ' + usageWords.historyPartial : '')) + '"' : output ? ' title="' + html([amount, suffix, usageWords.output].filter(Boolean).join(' ')) + '"' : '';
    const estimate = usage.usd === null ? '' : estCostText(usage.usd);
    // A kept figure shows its date on the second line; a local count still says it was observed in the hover text.
    const observed = usage.localObserved && !asOf ? '<small class="te-home-line-two">' + html(usage.partial ? usageWords.incomplete : usageWords.localObserved) + '</small>' : '';
    return '<b class="te-home-line-one' + (usage.tokens === 0 ? ' te-muted' : '') + '"' + title + '>' + amount +
      (single ? (suffix || output ? '<sup>' + html(suffix + (output ? ' ' + unit : '')) + '</sup>' : '') :
        ' <sup>' + [suffix, unit].filter(Boolean).join(' ') + '</sup>') + '</b>' +
      (observed || (asOf ? '<small class="te-home-line-two" data-role="quota-home-as-of" title="' + html(asOfTitle) + '">' + html(asOf) + '</small>' :
        estimate ? '<small class="te-home-line-two">' + html(estimate) + (single ? '' : ' ' + usageWords.estimate) + '</small>' :
        usage.tokens === 0 ? emptyLine(row, usage.used) : ''));
  }

  function detail(row: QuotaRow) {
    const usage = values.get(row.id);
    if (!usage || usage.tokens === 0) return '';
    // Rank by the row's range. Only Today shows the latest effort.
    const keys = c.model ? modelKeys(c.model.data, [row], committedRange, now, false, currentDay) : [];
    let model = keys[0] as typeof keys[number] | undefined;
    if (usage.localObserved) {
      // A local count names a top model only when what it cannot name (unknown, unpublished, past the wire's bound) is smaller.
      const window = localCountWindows(c.model?.data, [row], row, committedRange)[0]?.window;
      const published = publishedModelLookup(c.model?.data.details);
      const named = window?.models.filter(entry => published.has(entry.model)) ?? [];
      const top = named.reduce((best, entry) => entry.tokens > (best?.tokens ?? 0) ? entry : best, named[0]);
      const unnamed = (window?.tokens ?? 0) - named.reduce((sum, entry) => sum + entry.tokens, 0);
      model = top && unnamed < top.tokens ? keys.find(key => key.model.id === top.model) : undefined;
    }
    const effort = committedRange === 'today' && model?.current ? effortMark(model.current) : '';
    const star = effort && model?.current === model?.model.recommended ? '<i>★</i>' : '';
    // A local count is a narrower observation than the ledger's figures, so it takes no part in shares.
    const measured = [...values.values()].filter(value => !value.localObserved);
    const compatible = measured.filter(value => value.unit === usage.unit);
    const total = compatible.reduce((sum, value) => sum + value.tokens, 0);
    // #3192: the share of a single subscription is 100% and says nothing, so it is not drawn.
    // Name unassigned history first, then local counts, then missing figures.
    const shareOf = hasUnassigned ? words.shareOfAssigned :
      values.size > measured.length ? words.shareExcludingLocal :
      compatible.length < c.rows.length ? words.shareOfMeasured : words.shareOf;
    const share = !usage.localObserved && compatible.length > 1 && compatible.length === measured.length ?
      shareOf(Math.round(100 * usage.tokens / total)) : '';
    // #2118: the marker sits beside the name, which alone truncates. The second line has no room for it beside the share and link.
    const marker = model?.unlisted ? teWhereWords[c.appearance.locale].unlistedModel : '';
    const full = model ? model.model.name + marker : '';
    const short = !model ? '' : model.unlisted ? model.model.name : shortModelName(model.model.name, [...keys, ...c.models].map(key => key.model.name));
    return '<span class="te-home-usage-detail" role="cell">' +
      (model ? '<small class="te-home-line-one' + (marker ? ' te-home-unlisted' : '') + '" title="' + html(full) + '" aria-label="' + html(words.mainModel + ' ' + full + (effort ? ' ' + effort : '')) + '">' +
        (marker ? '<span class="te-name">' + words.mainModel + ' ' + html(short) + '</span>' + unlistedHTML(marker, effort) :
          words.mainModel + ' ' + html(short) + (effort ? ' ' + star + html(effort) : '')) + '</small>' : '') +
      '<small class="te-home-line-two">' + (share ? html(share) + ' · ' : '') + '<button type="button" data-act="page1">' + html(words.seeUsage.replace('{page}', page)) +
      '</button></small></span>';
  }

  return {
    column: (row: QuotaRow) => '<div class="te-home-usage-value" data-role="quota-home-usage" role="cell">' + reading(row, false) + '</div>',
    detailRow: (row: QuotaRow) => '<div class="te-home-window-row te-home-single-usage" data-role="quota-home-single-usage" data-range="' + committedRange + '" role="row">' +
      '<span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">' + html(range) + '</b><small class="te-home-line-two">' + html(page) + '</small></span>' +
      '<span class="te-home-usage-value" role="cell">' + reading(row, true) + '</span>' + detail(row) + '</div>',
  };
}
