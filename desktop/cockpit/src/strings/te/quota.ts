// SPDX-License-Identifier: MIT
import { teCopy } from './common.js';
import type { WireText } from '../../../generated/wire.js';

/** On a subscription's page, the availability heading refers to its quota. */
export function teSelectedQuotaHeading(heading: WireText): WireText {
  return heading.zh === '暂不清楚哪些订阅可用' ? { ...heading, zh: '暂不清楚额度是否可用' } : heading;
}

export const teEdgeWords = {
  en: { freshness: 'Latest quota needs a fresh reading', noSubscriptions: 'No subscriptions yet', empty: 'Add one in Subscriptions',
    allHidden: 'All subscriptions are hidden', allHiddenNote: 'Restore one in Subscriptions',
    noQuota: 'No quota to show', someHiddenNote: 'Some are hidden. Check Subscriptions',
    availableMore: ' +{remaining}', availableCount: '{total} subscriptions', meteredSuffix: ' (PAYG)',
    formatSettings: 'Review this reader in Subscriptions', gap: 'Gap', estimate: 'Estimated from recent usage',
    through: 'Available through the gap: ', atPace: ' (at current pace)',
    unknownCover: 'Not enough readings to estimate yet', nobodyCovers: 'No subscription lasts through the gap (at current pace)',
    projectedGap: 'At this pace, {name} {window} is unavailable for about {span}',
    exhausted: '{name} · {window} used up · resets at {reset}', expected: 'Expected run-out', inspect: 'View gap',
    busy: 'Reading quotas…', busyNote: 'ModelPlan retries on its own' },
  'zh-CN': { freshness: '等待最新额度读数', noSubscriptions: '还没有订阅', empty: '在订阅管理里接入一家',
    allHidden: '订阅已全部隐藏', allHiddenNote: '在订阅管理里恢复显示',
    noQuota: '没有额度可以显示', someHiddenNote: '有订阅已隐藏，到订阅管理里查看',
    availableMore: ' 等 {total} 个', availableCount: '{total} 个订阅', meteredSuffix: '（按量）',
    formatSettings: '在订阅里查看这个订阅的读取方式', gap: '空档', estimate: '按近期速度估算',
    through: '那段时间还能用的：', atPace: '（按当前速度）',
    unknownCover: '读数还不够，估不出来', nobodyCovers: '按当前速度，那段时间没有订阅能一直顶上',
    projectedGap: '按当前速度，{name} {window}约有 {span}用不了',
    exhausted: '{name} {window}已用完 · {reset} 恢复', expected: '预计用完', inspect: '查看空档',
    busy: '正在读取额度…', busyNote: 'ModelPlan 会自动重试' },
} as const;

export function teMonthlyCredits(locale: keyof typeof teCopy, amount: number): string {
  return locale === 'zh-CN' ? `已用 ${amount} 点数` : `${amount} credits used`;
}

export function teMCPRemaining(locale: keyof typeof teCopy, count: number): string {
  return locale === 'zh-CN' ? `MCP 剩 ${count} 次` : `MCP: ${count} left`;
}

export function teWindowPeriod(locale: keyof typeof teCopy, seconds: number | null, label?: string): string {
  if (seconds === 18_000 && label === (locale === 'zh-CN' ? '5 小时' : '5 hours')) return '';
  if (!seconds || seconds < 0) return '';
  const units = [['day', 86400, '天'], ['hour', 3600, '小时'], ['minute', 60, '分钟'], ['second', 1, '秒']] as const;
  const [unit, size, chinese] = units.find(([, size]) => seconds % size === 0) ?? units[3];
  const count = seconds / size;
  if (locale === 'zh-CN') return `每 ${count} ${chinese}`;
  return 'Every ' + new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(count);
}

/** Q23: a projected gap of 36 hours or more is written in days, a shorter one in hours. Rounded to the nearest whole unit, at least 1. */
export function teGapSpan(locale: keyof typeof teCopy, milliseconds: number): string {
  const hours = milliseconds / 3_600_000;
  if (hours >= 36) { const days = Math.round(hours / 24); return locale === 'zh-CN' ? `${days} 天` : `${days} days`; }
  const count = Math.max(1, Math.round(hours));
  return locale === 'zh-CN' ? `${count} 小时` : `${count} ${count === 1 ? 'hour' : 'hours'}`;
}

/** A subscription's monthly quota has one name everywhere (#2607). "MCP" is only ZCode's call count. */
/** A window's name as a Chinese quota noun: 周额. A name that already says 额 (其他额度, 其他额度 2) takes no second one, and a
 *  numbered name (每周 2) stands as it is. */
export const teZhQuota = (name: string, noun = '额') => !name || /额度?( \d+)?$| \d+$/.test(name) ? name : name + noun;
/** The same in a sentence of either language: English takes the name as it is. */
export const teQuotaNoun = (locale: 'en' | 'zh-CN', name: string, full = false) => locale === 'zh-CN' ? teZhQuota(name, full ? '额度' : '额') : name;

export const teMonth = { en: 'Month', 'zh-CN': '月' } as const;
/** The second column: its title, and what a month's small text starts with while weeks stand in the same column. */
export const teLongColumn = {
  en: { week: 'Week', month: 'Month', both: 'Week / Month', prefix: 'mo' },
  'zh-CN': { week: '周', month: '月', both: '周 / 月', prefix: '月' },
} as const;

/** What a row or a kept figure says about an old reading. */
export const teGlanceWords = {
  en: { lastRead: (time: string) => `Last read ${time}`, outOfDate: 'Out of date', read: (time: string) => `read ${time}` },
  'zh-CN': { lastRead: (time: string) => `上次 ${time}`, outOfDate: '读数过期', read: (time: string) => `${time} 读到` },
} as const;

/** #3192: the Deck's cell has room for 小时 and spaced units; the sentences keep the short form. */
export const teSpelledDuration = (duration: string) =>
  duration.replace(/(\d+)(天|时|分)(?!钟)/g, (_, count, unit) => ` ${count} ${unit === '时' ? '小时' : unit}`).trim();

/** The window as a word inside an English sentence (Q5/Q23): 5-hour, weekly. Chinese keeps the label. A further limit over
 *  the same period keeps its own name (#2988). */
export function teWindowWord(locale: keyof typeof teCopy, window: { role: string; durationSeconds: number | null; label: { en: string; zh: string } }): string {
  if (locale === 'zh-CN') return window.role === 'weekly' && window.label.zh === '每周' ? '周' : window.label.zh;
  // The engine's names for a limit nothing identifies, or one of two alike: saying only the period would merge them.
  if (/^Other limit| \d+$/.test(window.label.en)) return window.label.en;
  if (window.durationSeconds === 18_000) return '5-hour';
  return window.role === 'weekly' ? 'weekly' : window.label.en === teMonth.en ? 'monthly' : window.label.en;
}

/** Q15: a trusted early run-out, written on the window's own line. The time is the same number as the conclusion line. */
export function teRunsOutAt(locale: keyof typeof teCopy, { text: time, dated }: { text: string; dated: boolean }, basis = true): string {
  return locale === 'zh-CN' ? `约 ${time} 用完${basis ? '（按当前速度）' : ''}` : `${dated ? 'Out' : 'Runs out'} ~${time}${basis ? ' (at current pace)' : ''}`;
}

export const teQuotaWords = {
  en: {
    usedPercent: 'used',
    unknownReset: 'Time unknown', unknownBesideLabel: 'Time unknown', unknownAfterLabel: 'unknown', noNewReading: 'No current reading',
    slowerPace: 'Below even pace',
    fasterPace: 'Above even pace',
    waitForReset: 'Wait for the reset',
    unreadNow: 'Nothing can be read now',
    backToNow: 'Back to now',
    dragHelp: 'Drag or press ▶ to look ahead',
    previousEvent: 'Previous change',
    nextEvent: 'Next change',
    keychainBusy: 'The Keychain is temporarily unavailable; it will retry on its own',
    lastSuccessful: 'Last successful read ',
    lastOk: 'last ok ',
    greyedUntilRead: 'Greyed numbers are from then; a new read replaces them',
    expiredUntilSignIn: 'The last numbers have expired; sign in to read again',
    retry: 'Retry',
    openSystemSettings: 'Open System Settings',
  },
  'zh-CN': {
    usedPercent: '已用',
    unknownReset: '恢复时间未知', unknownBesideLabel: '时间未知', unknownAfterLabel: '时间未知', noNewReading: '没有当前读数',
    slowerPace: '比匀速用得慢',
    fasterPace: '比匀速用得快',
    waitForReset: '等它恢复',
    unreadNow: '现在都读不到',
    backToNow: '回到现在',
    dragHelp: '拖动或按 ▶ 看以后',
    previousEvent: '上一个变化',
    nextEvent: '下一个变化',
    keychainBusy: '钥匙串暂时不可用，稍后自动重试',
    lastSuccessful: '上次成功 ',
    lastOk: '上次成功 ',
    greyedUntilRead: '灰色数字是上次读到的，读到新数会自动更新',
    expiredUntilSignIn: '那次读到的数已经过期，重新登录后会再读',
    retry: '重试',
    openSystemSettings: '打开系统设置',
  },
} as const;

export const teTapeWeekdayWidth = { en: 'short', 'zh-CN': 'narrow' } as const;

export const teEventMonthDay = {
  en: (date: Date) => date.toLocaleDateString('en', { month: 'short', day: 'numeric' }),
  'zh-CN': (date: Date) => `${date.getMonth() + 1}月${date.getDate()}日`,
} as const;

export const teGlanceConclusion = {
  en: {
    unavailable: 'Nothing available now · return time unknown',
    // A sentence writes the days out; the bare "30d" is the label of a key (D516 #6).
    none: (range: string, today: boolean) => today ? 'No known changes today' : `No known changes in the next ${range === '30d' ? '30 days' : range}`,
    // An empty time is the preview's form: the plate before the text already says when (spec section 5).
    restore: (time: string) => ['back', time].filter(Boolean).join(' '),
    overage: (time: string) => ['back within quota', time, '(pay-as-you-go now)'].filter(Boolean).join(' '),
    overageShort: (time: string) => ['back within quota', time, '(PAYG now)'].filter(Boolean).join(' '),
    overageTight: (time: string) => time ? `PAYG until ${time}` : 'PAYG now',
    // teForecastLead opens the line; it stands apart so that a full line can give it up first (D759).
    forecast: (window: string, time: string) => [window, 'runs out', time && `~${time}`].filter(Boolean).join(' '),
    reset: (window: string, time: string) => [window, 'resets', time].filter(Boolean).join(' '),
    announced: (time: string) => ['announced reset', time, '(unconfirmed)'].filter(Boolean).join(' '),
    // The compact form of an overflowing line: the event's mark says it is only announced, the title keeps the full text.
    announcedShort: (time: string) => ['announced reset', time].filter(Boolean).join(' '),
    // The preview's shortest form; its time is on the plate.
    announcedBrief: 'announced',
    confirmed: (time: string) => ['extra reset', time, '(confirmed)'].filter(Boolean).join(' '),
    page: (page: number) => ` (page ${page})`,
    expired: (names: string, count: number) => `${names} ${count > 1 ? 'readings are' : 'reading is'} out of date`,
    // Deck, when the names do not fit the line.
    expiredCount: (count: number) => `${count} ${count > 1 ? 'readings are' : 'reading is'} out of date`,
  },
  'zh-CN': {
    unavailable: '现在都用不了 · 恢复时间未知',
    none: (range: string) => `${range}内没有已知变化`,
    restore: (time: string) => [time, '恢复'].filter(Boolean).join(' '),
    overage: (time: string) => [time, '恢复额度（现在按量付费）'].filter(Boolean).join(' '),
    overageShort: (time: string) => `${[time, '恢复额度'].filter(Boolean).join(' ')}（现在按量付费）`,
    overageTight: (time: string) => time ? `按量中，${time} 恢复` : '现在按量',
    forecast: (window: string, time: string) => `${teZhQuota(window, '额度')}${time ? `${/\d$/.test(window) ? ' ' : ''}约 ${time} ` : ''}用完`,
    reset: (window: string, time: string) => `${teZhQuota(window, '额度')}${time ? `${window ? ' ' : ''}${time} ` : ''}重置`,
    announced: (time: string) => time ? `官方公告 ${time} 重置（待确认）` : '官方公告重置（待确认）',
    announcedShort: (time: string) => time ? `官方公告 ${time} 重置` : '公告重置',
    announcedBrief: '公告重置',
    confirmed: (time: string) => `${time ? time + ' ' : ''}额外重置（已确认）`,
    page: (page: number) => `（第 ${page} 页）`,
    expired: (names: string) => `${names} 读数过期`,
    expiredCount: (count: number) => `${count} 个读数过期`,
  },
} as const;

/** #4237: what holds at a chosen moment. An overflowing line leaves out a plan-wide `window` first, then takes the `Short`
 *  form, which still gives the reset time; an expected run-out reads "likely out" there, and "likely used up" in the hover
 *  title and in speech. English writes "resets" for every return of quota, so the events of the chosen moment that
 *  otherwise say "back" have their words here too, with the `window` that returns (#4311). */
export const teMomentWords = {
  en: {
    used: (window: string, reset: string) => [[window, 'used up'].filter(Boolean).join(' '), reset && 'resets ' + reset].filter(Boolean).join(', '),
    usedShort: (reset: string) => ['used up', reset && 'until ' + reset].filter(Boolean).join(' '),
    expected: (window: string, reset: string) => [window, 'likely used up', reset && 'until ' + reset].filter(Boolean).join(' '),
    expectedShort: (reset: string) => ['likely out', reset && 'until ' + reset].filter(Boolean).join(' '),
    peak: (hours: string) => hours ? 'peak hours ' + hours : 'peak hours',
    peakShort: (hours: string) => hours ? 'peak ' + hours : 'peak',
    restore: (window: string) => [window, 'resets'].filter(Boolean).join(' '),
    overage: (window: string) => [window, 'resets within quota (pay-as-you-go now)'].filter(Boolean).join(' '),
    overageShort: (window: string) => [window, 'resets within quota (PAYG now)'].filter(Boolean).join(' '),
    // The last step of a billed line: the verb stays, where the line at rest says "PAYG until {time}".
    overageTight: () => 'resets (PAYG now)',
  },
  'zh-CN': {
    used: (window: string, reset: string) => [teZhQuota(window, '额度') + '已用完', reset && reset + ' 恢复'].filter(Boolean).join('，'),
    usedShort: (reset: string) => reset ? reset + ' 才恢复' : '已用完',
    expected: (window: string, reset: string) =>
      [`预计${/^[\dA-Za-z]/.test(window) ? ' ' : ''}${teZhQuota(window, '额度')}已用完`, reset && reset + ' 恢复'].filter(Boolean).join('，'),
    expectedShort: (reset: string) => reset ? '预计' + reset + ' 才恢复' : '预计已用完',
    peak: (hours: string) => hours ? '高峰时段 ' + hours : '高峰时段',
    peakShort: (hours: string) => hours ? '高峰时段 ' + hours : '高峰时段',
    restore: (window: string) => teZhQuota(window, '额度') + '恢复',
    overage: (window: string) => window ? teZhQuota(window, '额度') + '恢复（现在按量付费）' : '恢复额度（现在按量付费）',
    overageShort: (window: string) => window ? teZhQuota(window, '额度') + '恢复（现在按量付费）' : '恢复额度（现在按量付费）',
    overageTight: () => '恢复（按量中）',
  },
} as const;

/** #4311: the window in a return of quota at a chosen moment: "Week resets", "周额度恢复". The engine calls a week "Weekly" and a
 *  month "Monthly"; a line that goes on after a subscription's name (`inside`) starts them small. */
export function teReturnWindow(locale: 'en' | 'zh-CN', window: Parameters<typeof teWindowWord>[1], inside: boolean): string {
  if (locale === 'zh-CN') return window.label.zh === '每周' ? '周' : window.label.zh === '每月' ? teMonth['zh-CN'] : window.label.zh;
  const { en } = window.label;
  const word = en === 'Weekly' ? 'Week' : en === 'Monthly' ? teMonth.en : window.durationSeconds === 18_000 && en === '5 hours' ? '5-hour' : en;
  return inside && /^(Week|Month)\b/.test(word) ? word.charAt(0).toLowerCase() + word.slice(1) : word;
}

/** How a forecast line opens: what it assumes comes first (#3192). */
export const teForecastLead = { en: 'At this pace, ', 'zh-CN': '按当前速度，' } as const;

/** The window a forecast names: in Chinese a week is 每周, so it reads 每周额度 and never 周额 (#3192). */
export const teForecastWindow = (locale: 'en' | 'zh-CN', window: Parameters<typeof teWindowWord>[1]) =>
  locale !== 'zh-CN' ? teWindowWord(locale, window) : window.role === 'weekly' && window.label.zh === '周' ? '每周' : window.label.zh;

/** What a screen reader hears when the previewed moment or the range changes (D875). */
export const teTapeSpoken = (locale: 'en' | 'zh-CN', range: string, time: string, fact = '') =>
  (locale === 'en' ? [`Range ${range}`, `preview ${time}`, fact] : [`范围 ${range}`, `预演 ${time}`, fact])
    .filter(Boolean).join(locale === 'en' ? ', ' : '，');

export const teTapeWords = {
  en: {
    today: 'Today',
    sevenDays: '7 days',
    thirtyDays: '30d',
    tapeAvailable: 'Available (estimated)',
    tapeUnavailable: 'Unavailable (estimated)',
    tapeNoReading: 'No current reading',
    tapeRecovery: 'Reset (read from vendor)',
    tapeProjectedRecovery: 'Reset (projected)',
    tapePeak: 'Published peak hours',
    tapeObserved: 'observed',
    tapeOfficial: 'official notice',
    tapePublication: 'publication',
    tapeReset: 'Reset',
    tapeLabel: 'Availability tape',
    now: 'Now',
  },
  'zh-CN': {
    today: '今天',
    sevenDays: '7天',
    thirtyDays: '30天',
    tapeAvailable: '能用（估算）',
    tapeUnavailable: '用不了（估算）',
    tapeNoReading: '没有当前读数',
    tapeRecovery: '重置（读到的时间）',
    tapeProjectedRecovery: '重置（按周期推算）',
    tapePeak: '官方高峰',
    tapeObserved: '实测',
    tapeOfficial: '官方公告',
    tapePublication: '公告汇总',
    tapeReset: '重置',
    tapeLabel: '可用时间',
    now: '现在',
  },
} as const;

/** `verb`: at a chosen moment every remaining time says what happens then (#4237). */
export function teResetText(locale: keyof typeof teCopy, duration: string, depleted: boolean, verb = false) {
  return locale === 'zh-CN' ? duration + (depleted ? '后恢复' : verb ? '后重置' : '后') :
    (depleted || verb ? 'Resets in ' : 'In ') + duration;
}

/** A one-time grant's end. It lapses then; nothing resets or comes back. */
export function teExpiryText(locale: keyof typeof teCopy, duration: string) {
  return locale === 'zh-CN' ? duration + '后到期' : 'Expires in ' + duration;
}

/** Glance's window column (prototype compactSVG): 5h / 7d / 30d, 5时 / 周 / 30天; null without a duration. */
export function teShortWindow(locale: keyof typeof teCopy, seconds: number | null): string | null {
  if (!seconds) return null;
  const hours = Math.round(seconds / 3600), days = Math.round(seconds / 86_400);
  if (hours < 48) return locale === 'zh-CN' ? hours + '时' : hours + 'h';
  return locale === 'zh-CN' ? (days === 7 ? '周' : days + '天') : days + 'd';
}

/** Design review #1716 r3 (AUD-07): a window at its limit that may run over is still usable, billed separately. */
/** `narrow`: a reading sits in the next column, so the line may not use two cells; the time is kept whole, the verb goes.
 *  At a chosen moment (`verb`, #4237) the narrow line says it where it fits. */
export function teOverageReset(locale: keyof typeof teCopy, duration: string, narrow = false, verb = false): string {
  if (narrow) return locale === 'zh-CN' ? `按量 · ${duration}后${verb ? '恢复' : ''}` : `PAYG · ${verb ? 'resets ' : ''}in ${duration}`;
  const note = locale === 'zh-CN' ? '超额按量' : 'Overage';
  if (!duration) return note;
  return note + (locale === 'zh-CN' ? ` · ${duration}后恢复` : ` · resets in ${duration}`);
}

/** Design review #1716 r3: a pay-as-you-go or overage subscription in the availability line (same mark as teEarlyRunOut). */
export function tePayAsYouGo(locale: keyof typeof teCopy, name: string): string {
  return locale === 'zh-CN' ? `${name}（按量）` : `${name} (PAYG)`;
}

/** Design review #1716 (1): the availability line keeps one line; what does not fit is counted. */
export function teAvailableSome(locale: keyof typeof teCopy, names: readonly string[], total: number): string {
  return locale === 'zh-CN' ? `${teCopy[locale].available}${names.join(teCopy[locale].listSeparator)} 等 ${total} 个` :
    `${teCopy[locale].available}${names.join(teCopy[locale].listSeparator)} +${total - names.length}`;
}

export function teReserveText(locale: keyof typeof teCopy, count: number) {
  return locale === 'zh-CN' ? `可重置 ${count} 次` : `${count} spare ${count === 1 ? 'reset' : 'resets'}`;
}

/** #3543: the spare count beside a plan name, where the whole words would cut the plan. */
export function teShortReserveText(locale: keyof typeof teCopy, count: number) {
  return locale === 'zh-CN' ? `可重置 ${count}` : `res. ${count}`;
}

/** D759: the estimate and its smaller pace qualifier share one conclusion line. */
export function teEarlyRunOut(locale: keyof typeof teCopy, window: string, time: string) {
  if (locale === 'zh-CN') {
    return { detail: `${teZhQuota(window)}${/\d$/.test(window) ? ' ' : ''}约 ${time} 用完`, basis: '（按当前速度）' };
  }
  return { detail: `${window ? window + ' ' : ''}runs out ~${time}`, basis: ' (at current pace)' };
}

// #3192: the whole vendor sentence names the tool and does not fit the 96 px cells, so it is their hover text.
export const teHomeQuotaWords = {
  en: {
    noUsageSource: 'Not reported', noUsageSourceTitle: '{tool} does not report usage', unusedRange: 'None on this Mac', unusedRangeTitle: 'No use on this Mac in this range',
    unassignedHistory: 'Unassigned history',
    allowInSettings: 'Allow in Settings', readEmpty: 'None in 30 days', recordsExist: 'Has records', historyNotFound: 'No history found', formatUnknown: 'Unknown format',
    mainModel: 'Top model',
    shareOf: (percent: number) => `${percent}% of all subscriptions`,
    shareOfMeasured: (percent: number) => `${percent}% of measured usage`,
    seeUsage: 'See {page}',
    reserve: 'Spare resets', reserveUnit: '×', reserveExpires: 'Expires in {when}', windows: 'Quota windows',
  },
  'zh-CN': {
    noUsageSource: '不提供用量', noUsageSourceTitle: '{tool} 不提供用量数据', unusedRange: '本机未用', unusedRangeTitle: '本机在此范围内未用',
    unassignedHistory: '记录未归到账号',
    allowInSettings: '在设置里允许', readEmpty: '近 30 天没有记录', recordsExist: '本机有记录', historyNotFound: '没找到历史', formatUnknown: '格式不支持',
    mainModel: '主力',
    shareOf: (percent: number) => `占全部订阅的 ${percent}%`,
    shareOfMeasured: (percent: number) => `占已统计用量的 ${percent}%`,
    seeUsage: '看「{page}」页',
    reserve: '可重置', reserveUnit: ' 次', reserveExpires: '{when}后到期', windows: '额度窗口',
  },
} as const;


export const teTapeLegend = {
  en: {
    available: 'Available',
    metered: 'Available, pay-as-you-go',
    'empty-rail': 'Unavailable now',
    forecast: 'Runs out at current pace (estimate)',
    peak: 'Official peak, counts faster',
    peakTentative: 'Peak (tentative), counts faster',
    peakMissing: 'Peak rules unavailable',
    peakHatch: (hours: string) => 'Hatching = peak, ' + hours,
    peakHatchTentative: { none: '', all: ' (tentative)', some: ' (some tentative)' },
    peakHoursDiffer: 'hours differ',
    peakFrom: (start: string) => 'from ' + start,
    peakList: ', ',
  },
  'zh-CN': {
    available: '额度内可用',
    metered: '按量付费可用',
    'empty-rail': '现在用不了',
    forecast: '按当前速度会用完（估算）',
    peak: '官方高峰，扣得快',
    peakTentative: '高峰（暂定），扣得快',
    peakMissing: '读不到高峰规则',
    peakHatch: (hours: string) => '斜线 = 高峰 ' + hours,
    peakHatchTentative: { none: '', all: '（暂定）', some: '（部分暂定）' },
    peakHoursDiffer: '各段时间不同',
    peakFrom: (start: string) => start + ' 起',
    peakList: '、',
  },
} as const;

