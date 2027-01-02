// SPDX-License-Identifier: MIT
import * as words from '../../generated/catalogue.js';
import type { WireQuotaConclusion } from '../../generated/wire.js';
import { teQuotaWords, teSpelledDuration } from '../strings/te/quota.js';
import type { QuotaDisplayContext } from './quota-context.js';
import { planWide, type QuotaRow } from './quota.js';
import { previewConclusion } from './quota-preview.js';

export function quotaVerdict(c: QuotaDisplayContext, row: QuotaRow, now: number, id?: string) {
  const locale = c.appearance.locale;
  const single = id !== undefined;
  const instant = now + c.readingOffset;
  const preview = c.tapeOffset ? previewConclusion(row, instant) : undefined;
  const answer: WireQuotaConclusion | undefined = !c.tapeOffset ?
    (single ? row.display.windows.find(w => w.id === id)?.conclusion : row.display.conclusion) :
    !single || preview?.windowId === id ? preview : undefined;
  if (!answer || row.stale || row.failed) return undefined;
  const window = row.windows.find(w => w.wire.id === answer.windowId)?.wire;
  const line = (text: string, detail = '', muted = false, compact = '', title = '') =>
    ({ text, detail, muted, compact, title: title || [text, detail].filter(Boolean).join(' ') });
  switch (answer.state) {
    case 'lasts':
      return single || locale === 'zh-CN' ? line(words.quotaLasts(locale), '', true) :
        line(words.quotaLastsFirst(locale), words.quotaLastsSecond(locale), true);
    case 'cannot_tell':
      if (answer.reason === 'just_reset') {
        if (window?.role === 'weekly') return line(words.quotaResetWeek(locale), '', true);
        if (window?.durationSeconds === 18000) return line(words.quotaResetFive(locale), '', true);
      }
      return line(single ? words.quotaDeckUnknownWindow(locale, { unknown: words.quotaUnknown(locale) }) : words.quotaUnknown(locale), '', true);
    case 'runs_out': {
      if (!answer.span) return undefined;
      const { count, unit } = answer.span;
      const params = { count: String(count) };
      const span = unit === 'hours' ? words.quotaEarlyHour(locale, params) :
        count >= 10 ? words.quotaEarlyLong(locale, params) : words.quotaEarlyDay(locale, params);
      if (single) return line(words.quotaEarlyOne(locale, { span }));
      const name = window?.role === 'weekly' ? words.quotaWeekly(locale) :
        window?.role === 'monthly' ? words.quotaMonthly(locale) :
        window?.durationSeconds === 18000 ? words.quotaFiveName(locale) : window ? c.local(window.label) : '';
      return locale === 'en' ? line(words.quotaEarlyLead(locale), words.quotaEarlyDetail(locale, { span, window: name.replace(/ quota$/, '') })) :
        line(words.quotaEarly(locale, { span }), words.quotaEstimate(locale, { window: name }), false,
          words.quotaEarlyShort(locale, { span }));
    }
    case 'used_up':
    case 'model_used_up': {
      if (single && !c.tapeOffset && answer.state === 'used_up' && !answer.payAsYouGo) {
        const reading = row.windows.find(w => w.wire.id === id);
        if (reading && planWide(reading) && !reading.full) return line(teQuotaWords[locale].waitForReset);
      }
      const text = answer.payAsYouGo ? words.quotaPaid(locale) :
        answer.state !== 'model_used_up' ? words.quotaUsedUp(locale) :
        answer.modelCount ? words.quotaModelsUsed(locale, { count: answer.modelCount }) : words.quotaModelUsed(locale);
      let returnsAt = Date.parse(answer.returnsAt ?? '');
      // The engine gives the last return. All shows when the first exhausted model comes back.
      if (!single && !c.tapeOffset && answer.state === 'model_used_up' && (answer.modelCount ?? 0) > 1) {
        const resets = row.windows.filter(w => !w.stale && w.remaining === 0 && w.wire.modelScope?.models?.length && w.reset > instant);
        if (resets.length) returnsAt = Math.min(...resets.map(w => w.reset));
      }
      const left = returnsAt - now - c.countdownOffset;
      const time = left > 0 ? teSpelledDuration(c.since(left / 60000)) : '';
      return line(text, !single && time ? words.quotaReturn(locale, { time }) : '');
    }
  }
}
