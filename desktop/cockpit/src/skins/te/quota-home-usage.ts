// SPDX-License-Identifier: MIT
import type { CockpitRange } from '../../range.js';
import { shortModelName } from '../../../shared/runtime/model-display.js';
import { pagesFor } from '../../display/pages.js';
import { leadName, unlistedHTML } from './label.js';
import { estCostText } from '../../prototype-cost.js';
import { tePageNames, teRangeNames } from '../../strings/te/common.js';
import { teHomeQuotaWords } from '../../strings/te/quota.js';
import { teWhereWords } from '../../strings/te/where.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { effortMark } from './dot.js';
import type { QuotaRow } from './quota.js';
import type { TE } from './state.js';
import { escapeHTML as html } from './tape.js';
import { localCountUnit, usageNumber, vendorDoesNotReportUsage } from './usage-data.js';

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
  const { todaySpend, values, unassignedTools, completeShare, detail: usageDetail, missingFor } =
    pagesFor(c.model).homeUsage(c.rows, committedRange, now, locale, currentDay, countedAt);
  const asOf = stamped ? usageWords.asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' })) : '';
  const asOfTitle = stamped ? usageWords.asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })) : '';

  const shareOf = completeShare ? words.shareOf : words.shareOfMeasured;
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
        const note = c.text('payAsYouGo') + ' · ' + c.text('noReset');
        return '<b class="te-home-line-one">$' + html(money) + ' <sup>' + (single ? range : c.text('today')) +
          '</sup></b><small class="te-home-line-two" title="' + html(note) + '">' + html(single ? c.text('noReset') : note) + '</small>';
      }
    }
    // #2991: midnight changes nothing for a tool that the totals do not count, so its state comes first.
    const missing = usage ? undefined : missingFor(row);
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
    const facts = usageDetail(row);
    if (!facts) return '';
    const { keys, model } = facts;
    const effort = committedRange === 'today' && model?.current ? effortMark(model.current) : '';
    const star = effort && model?.current === model?.model.recommended ? '<i>★</i>' : '';
    const share = facts.share === null ? '' : shareOf(facts.share);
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
    detailRow: (row: QuotaRow) => {
      const info = detail(row);
      return '<div class="te-home-window-row te-home-single-usage" data-role="quota-home-single-usage" data-range="' + committedRange +
        '" data-lead="usage:' + committedRange + '"' + (info ? '' : ' data-act="page1"') + ' tabindex="-1" role="row">' +
        '<span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">' + leadName(html(range), true) + '</b><small class="te-home-line-two">' + html(page) + '</small></span>' +
        '<span class="te-home-usage-value" role="cell">' + reading(row, true) + '</span>' + info + '</div>';
    },
  };
}
