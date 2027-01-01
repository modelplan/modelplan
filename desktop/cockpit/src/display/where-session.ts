// SPDX-License-Identifier: MIT
import * as catalogue from '../../generated/catalogue.js';
import type { WireCockpitUsageSession, WireLiveSpeed } from '../../generated/wire.js';
import type { Appearance } from '../bridge.js';
import type { CockpitRange } from '../range.js';
import { teDuration } from '../strings/te/common.js';
import { teWhereWords } from '../strings/te/where.js';
import { usageNumber } from './usage-data.js';
import { dayKey } from './usage.js';

type Locale = Appearance['locale'];
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const date = { en: new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }),
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }) };
const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export function sessionTitle(session: WireCockpitUsageSession, name: string | undefined, appearance: Pick<Appearance, 'locale' | 'showProjectNames'>, now: number) {
  const { locale, showProjectNames } = appearance;
  // Older engines carried a title without its origin. Never use a first message or an explicitly unknown title.
  const given = showProjectNames && (!session.titleOrigin || session.titleOrigin === 'named') ? session.title : null;
  const first = new Date(session.firstObservedAt);
  if (!Number.isFinite(first.getTime())) {
    const title = given || name || teWhereWords[locale].noProject;
    return { title, spokenTitle: title, titleParts: undefined };
  }
  const time = clock.format(first);
  const day = date[locale].format(first);
  const recorded = { date: dayKey(first), time };
  if (given) {
    return { title: given, spokenTitle: catalogue.whereTitleSpoken(locale, { name: given, ...recorded }), titleParts: undefined };
  }
  const when = first.toDateString() === new Date(now).toDateString() ? time : day;
  const number = session.sameMinuteNumber ?? 1;
  const numbered = (title: string) => number > 1 ? catalogue.whereDuplicate(locale, { title, number: String(number) }) : title;
  const suffix = catalogue.whereTitleSuffix(locale, { when });
  if (!name) {
    const parts = { date: day, time };
    const short = catalogue.whereSessionTitle(locale, { when });
    return {
      title: numbered(catalogue.whereSessionFull(locale, parts)),
      spokenTitle: numbered(catalogue.whereSessionSpoken(locale, recorded)),
      titleParts: { name: short.slice(0, -suffix.length), suffix: numbered(suffix) },
    };
  }
  const parts = { name, date: day, time };
  return {
    title: numbered(catalogue.whereTitleFull(locale, parts)),
    spokenTitle: numbered(catalogue.whereTitleSpoken(locale, { name, ...recorded })),
    titleParts: { name, suffix: numbered(suffix) },
  };
}

/** The engine already counted the full range, including background review and unassigned use, before capping the list. */
export function sessionShare(session: WireCockpitUsageSession, locale: Locale, range: CockpitRange, tool: string, selected: boolean) {
  if (!session.subscriptionRef || session.tokens.complete === false) return;
  const entry = session.tokenShares?.find(item => item.base === (selected ? 'subscription' : 'all'));
  const figure = entry?.state === 'under-one-percent' ? catalogue.whereUnderOne(locale, { percent: '1' }) :
    entry?.state === 'known' && entry.percent ? catalogue.whereSharePercent(locale, { percent: String(entry.percent) }) : '';
  if (!figure) return;
  const [prefix, suffix] = catalogue.whereShareRow(locale, { share: figure }).split(figure);
  const args = { share: figure, tool, days: range === '7d' ? '7' : '30' };
  const today = range === 'today';
  const detail = selected ?
    (today ? catalogue.whereShareHereToday(locale, args) : catalogue.whereShareHereDays(locale, args)) :
    (today ? catalogue.whereShareToday(locale, args) : catalogue.whereShareDays(locale, args));
  const spoken = selected ?
    (today ? catalogue.whereShareHereSpokenToday(locale, { share: figure }) : catalogue.whereShareHereSpokenDays(locale, args)) :
    (today ? catalogue.whereShareSpokenToday(locale, args) : catalogue.whereShareSpokenDays(locale, args));
  return { prefix, figure: figure.slice(0, -1), suffix: figure.slice(-1) + suffix, detail, spoken };
}

export function sessionUsage(session: WireCockpitUsageSession, locale: Locale, share: ReturnType<typeof sessionShare>) {
  const amount = usageNumber(session.tokens.total).join('');
  const tokensLabel = amount + ' ' + teWhereWords[locale].tokenUnit;
  const usage = share ? [share.detail] : [];
  const { costUsd, costState } = session;
  let costHint: string | undefined;
  if (costUsd == null || costState === 'unpriced') usage.push(tokensLabel);
  else {
    const price = money.format(costUsd);
    if (costState === 'partial') {
      costHint = catalogue.wherePartialHint(locale, { price });
      if (share) usage.push(catalogue.wherePartial(locale, { tokens: locale === 'en' ? amount : tokensLabel, price }));
      else usage.push(tokensLabel, catalogue.wherePartialAlone(locale, { price }));
    } else usage.push(catalogue.whereEstimate(locale, { tokens: tokensLabel, price }));
  }
  return { tokensLabel, usage, costHint };
}

/** The measured words and their short and spoken forms come from the same live session as the running verdict. */
export function sessionSpeed(live: WireLiveSpeed | undefined, locale: Locale) {
  if (live?.state !== 'measured' || !live.short) return;
  const language = locale === 'en' ? 'en' : 'zh';
  const short = live.short[language];
  const wide = language === 'en' && (live.tokensPerSecond ?? 0) >= 99.5 && (live.usualTokensPerSecond ?? 0) >= 99.5;
  return { short, full: wide ? short : live.text?.[language] ?? short, spoken: live.spoken?.[language] ?? short };
}

export function recordAge(at: string, locale: Locale, now: number) {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 0) return '';
  if (minutes >= 36 * 60) return catalogue.whereDays(locale, { count: String(Math.floor(minutes / 1440)) });
  if (minutes >= 60) return catalogue.whereHours(locale, { count: String(Math.floor(minutes / 60)) });
  return teDuration(locale, minutes);
}
