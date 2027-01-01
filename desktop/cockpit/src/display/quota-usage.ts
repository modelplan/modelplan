// SPDX-License-Identifier: MIT
import type { CockpitRange } from '../range.js';
import { shortModelName } from '../../shared/runtime/model-display.js';
import { estCostText } from '../prototype-cost.js';
import { tePageNames, teRangeNames } from '../strings/te/common.js';
import { teHomeQuotaWords } from '../strings/te/quota.js';
import { teWhereWords } from '../strings/te/where.js';
import { teUsageWords } from '../strings/te/usage.js';
import type { DisplayFacts } from './pages.js';
import type { QuotaContext } from './quota-context.js';
import { effortMark } from './effort-mark.js';
import type { QuotaRow } from './quota.js';
import { localCountUnit, usageNumber, vendorDoesNotReportUsage } from './usage-data.js';

export function projectUsageLines(c: QuotaContext & { pages: DisplayFacts }, currentDay: boolean, countedAt: number, now = countedAt) {
  const all = homeUsage(c, currentDay, countedAt, c.tapeHome ?? c.range, now);
  const today = homeUsage(c, currentDay, countedAt, 'today', now);
  const week = homeUsage(c, currentDay, countedAt, '7d', now);
  return { column: all.column, detailRows: (row: QuotaRow) => [today.detailRow(row), week.detailRow(row)] };
}

function homeUsage(c: QuotaContext & { pages: DisplayFacts }, currentDay: boolean, countedAt: number, committedRange: CockpitRange, now: number) {
  const locale = c.appearance.locale;
  const words = teHomeQuotaWords[locale], usageWords = teUsageWords[locale];
  const range = teRangeNames[locale][committedRange];
  const page = tePageNames[locale][1];
  // Q20: after local midnight today has no record yet (not "this vendor gives no usage"); 7 and 30 days keep the last figures, dated.
  const newDay = !currentDay && committedRange === 'today';
  // D895 B2: this narrow column leaves out the year ("As of Nov 4"); the hover text keeps it.
  const stamped = !currentDay && committedRange !== 'today' && Number.isFinite(countedAt);
  const { todaySpend, values, unassignedTools, completeShare, detail: usageDetail, missingFor } =
    c.pages.homeUsage(c.rows, committedRange, now, locale, currentDay, countedAt);
  const asOf = stamped ? usageWords.asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' })) : '';
  const asOfTitle = stamped ? usageWords.asOf.replace('{date}', new Date(countedAt).toLocaleDateString(locale, { year: 'numeric', month: 'short', day: 'numeric' })) : '';

  const shareOf = completeShare ? words.shareOf : words.shareOfMeasured;
  // #2609: a zero counts only what the account can claim, so it is no proof of no use beside unassigned history.
  function emptyLine(row: QuotaRow, used?: boolean) {
    const unassigned = unassignedTools.has(row.row.id);
    if (used && !unassigned) return undefined;
    const [title, text] = unassigned ? [teWhereWords[locale].quotaUnboundHistory, words.unassignedHistory] : [words.unusedRangeTitle, words.unusedRange];
    return { title, text };
  }

  function reading(row: QuotaRow, single: boolean) {
    const usage = values.get(row.id);
    if (row.account?.kind === 'api') {
      const usd = single ? usage?.usd : todaySpend.get(row.id);
      if (usd != null) {
        const money = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(usd);
        const note = c.text('payAsYouGo') + ' · ' + c.text('noReset');
        return { amount: '$' + money, unit: single ? range : c.text('today'), spaced: true, muted: false, title: '',
          second: { title: note, text: single ? c.text('noReset') : note } };
      }
    }
    // #2991: midnight changes nothing for a tool that the totals do not count, so its state comes first.
    const missing = usage ? undefined : missingFor(row);
    if (missing) return { lines: [missing.short, missing.detail].filter(Boolean), title: missing.title };
    // D895 B1: English breaks the sentence over two lines, Chinese is one line.
    if (newDay) return { lines: usageWords.noTodayHome, title: '' };
    // #2592: a failed read is no proof that the provider reports no usage.
    if (!usage) {
      const tool = row.row.name[locale === 'en' ? 'en' : 'zh'];
      return { lines: [usageWords.noRecord], title: '', second: vendorDoesNotReportUsage(row) ?
        { title: words.noUsageSourceTitle.replace('{tool}', tool), text: words.noUsageSource } : undefined };
    }
    const [amount, suffix] = usageNumber(usage.tokens);
    const output = usage.unit === 'output';
    const unit = output ? usageWords.outputShort : usageWords.tokens;
    // The column is narrow: an output figure shows "12.3 M output" and keeps the whole text in the title.
    // A local count names its measure there too, and says on the second line that it was observed.
    const title = usage.localObserved ?
      [amount, suffix, localCountUnit(usage.unit === 'total' ? 'reader-total' : usage.unit, locale)].filter(Boolean).join(' ') +
        ' · ' + usageWords.localObserved + (usage.partial ? ' · ' + usageWords.historyPartial : '') :
      output ? [amount, suffix, usageWords.output].filter(Boolean).join(' ') : '';
    const estimate = usage.usd === null ? '' : estCostText(usage.usd);
    // A kept figure shows its date on the second line; a local count still says it was observed in the hover text.
    const second = usage.localObserved && !asOf ? { text: usage.partial ? usageWords.incomplete : usageWords.localObserved } :
      asOf ? { text: asOf, title: asOfTitle, dated: true } :
      estimate ? { text: estimate + (single ? '' : ' ' + usageWords.estimate) } :
      usage.tokens === 0 ? emptyLine(row, usage.used) : undefined;
    return { amount, unit: single ? (suffix || output ? suffix + (output ? ' ' + unit : '') : '') :
      [suffix, unit].filter(Boolean).join(' '), spaced: !single, muted: usage.tokens === 0, title, second };
  }

  function detail(row: QuotaRow) {
    const facts = usageDetail(row);
    if (!facts) return undefined;
    const { keys, model } = facts;
    const effort = committedRange === 'today' && model?.current ? effortMark(model.current) : '';
    const star = !!effort && model?.current === model?.model.recommended;
    const share = facts.share === null ? '' : shareOf(facts.share);
    // #2118: the marker sits beside the name, which alone truncates. The second line has no room for it beside the share and link.
    const marker = model?.unlisted ? teWhereWords[c.appearance.locale].unlistedModel : '';
    const full = model ? model.model.name + marker : '';
    const short = !model ? '' : model.unlisted ? model.model.name : shortModelName(model.model.name, [...keys, ...c.models].map(key => key.model.name));
    return { marker, full, short, effort, star, share, prefix: words.mainModel,
      spoken: words.mainModel + ' ' + full + (effort ? ' ' + effort : ''), link: words.seeUsage.replace('{page}', page) };
  }

  return {
    column: (row: QuotaRow) => reading(row, false),
    detailRow: (row: QuotaRow) => ({ range, page, committedRange, reading: reading(row, true), info: detail(row) }),
  };
}

export type UsageLines = ReturnType<typeof projectUsageLines>;
