// SPDX-License-Identifier: MIT
import { teCopy } from './common.js';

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

/** The Glance's own words (#2607). Nothing here says a quota lasts unless the engine judged it. */
export const teGlanceWords = {
  en: {
    all: (count: number) => `Quota · All ${count}`, more: (count: number) => `${count} more`, moreLabel: (count: number) => `${count} more, on the Deck`,
    unread: 'not read yet · see what first', waiting: 'waiting for consent',
    lastRead: (time: string) => `Last read ${time}`, outOfDate: 'Out of date', failedRead: 'Can\'t read · last ',
    used: 'used', payg: 'PAYG', separator: ', ', lastsOne: 'Lasts to the reset', lastsAll: 'All last to their reset', pace: '(at current pace)', week: 'week', month: 'month', day: 'day', other: 'other', tighterHidden: (name: string) => `${name} has less left, not shown here`, read: (time: string) => `read ${time}`,
    noCurrent: 'No current reading', noRunOut: 'Nothing looks set to run out early',
    noneCurrent: (count: number) => `None of the ${count} has a current reading`,
    lastsNamed: (names: string[]) => {
      const all = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} last to their reset` : `${names[0]} lasts to its reset`;
      return all[0]!.toUpperCase() + all.slice(1);
    },
    restLasts: (count: number) => `The other ${count} last to their reset`,
    restSome: (good: number, count: number) => `${good} of the other ${count} last to their reset`,
    restChanges: (count: number, days: number) => `${count} more ${count === 1 ? 'change' : 'changes'} in these ${days} days, see the rows`,
    restNone: (count: number) => `No early run-out known for the other ${count}`,
    restNoneWithin: (count: number, days: number) => `No early run-out known in ${days} days for the other ${count}`,
  },
  'zh-CN': {
    all: (count: number) => `额度 · 全部 ${count} 个`, more: (count: number) => `另外 ${count} 个`, moreLabel: (count: number) => `另外 ${count} 个，在完整面板里看`,
    unread: '还没读 · 打开看要读什么', waiting: '等你同意',
    lastRead: (time: string) => `上次 ${time}`, outOfDate: '读数过期', failedRead: '读不到 · 上次 ',
    used: '用完', payg: '按量', separator: '、', lastsOne: '够用到下次重置', lastsAll: '都够用到下次重置', pace: '（按当前速度）', week: '周', month: '月', day: '日', other: '其他', tighterHidden: (name: string) => `${name}剩得更少，这里没显示`, read: (time: string) => `${time} 读到`,
    noCurrent: '没有当前读数', noRunOut: '还看不出会提前用完',
    noneCurrent: (count: number) => `${count} 个都没有当前读数`,
    lastsNamed: (names: string[]) => names.length > 1 ? `${names.slice(0, -1).join('、')}和${names.at(-1)}都够用到下次重置` : `${names[0]}够用到下次重置`,
    restLasts: (count: number) => `其余 ${count} 个都够用到下次重置`,
    restSome: (good: number, count: number) => `其余 ${count} 个里，${good} 个够用到下次重置`,
    restChanges: (count: number, days: number) => `另有 ${count} 个在这 ${days} 天内有变化，见上方各行`,
    restNone: (count: number) => `其余 ${count} 个看不出会提前用完`,
    restNoneWithin: (count: number, days: number) => `其余 ${count} 个看不出 ${days} 天内会提前用完`,
  },
} as const;

/** When a quota is back, in one unit for the narrow rows: the whole form, and the one without "后" / "in". Each unit
 *  rounds up, as teCountdown does (Q12: time still to wait is never written earlier than the truth). An unknown time is
 *  said, never left out. */
export function teBackIn(locale: keyof typeof teCopy, milliseconds: number, long: boolean): [string, string] {
  const zh = locale === 'zh-CN';
  const minutes = Math.max(1, Math.ceil(milliseconds / 60_000)), hours = Math.ceil(milliseconds / 3_600_000);
  const time = !Number.isFinite(milliseconds) ? (zh && long ? '?天' : '?') : minutes < 60 ? minutes + (zh ? '分' : 'm') :
    hours < 24 ? hours + (zh ? '时' : 'h') : Math.ceil(milliseconds / 86_400_000) + (zh ? '天' : 'd');
  return zh ? [time + '后', time] : ['in ' + time, time];
}

/** A duration of days and hours without its hours, for a column too narrow for both: "20d 20h" reads "20d". */
export const teWithoutHours = (duration: string) => duration.replace(/(\d+(?:d| ?天)) ?\d+(?:h| ?小?时)/, '$1');

/** #3192: the Deck's cell has room for 小时 and spaced units; the Glance columns and the sentences keep the short form. */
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
    unknownReset: 'Time unknown', unknownBesideLabel: 'Time unknown', unknownAfterLabel: 'unknown', noNewReading: 'No current reading',
    slowerPace: 'Below even pace',
    fasterPace: 'Above even pace',
    waitForReset: 'Wait for the reset',
    unreadNow: 'Nothing can be read now',
    backToNow: 'Back to now',
    dragHelp: 'Drag or press ▶ to look ahead',
    previousEvent: 'Previous change',
    nextEvent: 'Next change',
    savedKeyRefused: 'The saved key no longer works',
    savedKeyHint: 'Replace or remove it in Subscriptions.',
    providerDenied: 'The provider denied the request', linkedFile: 'The sign-in file is behind a link; not read, for safety',
    keychainAccess: 'Keychain access needed',
    keychainBusy: 'The Keychain is temporarily unavailable; it will retry on its own',
    keychainHint: 'Review this tool’s Keychain access in Subscriptions.',
    subscriptionPermissionsHint: 'Review this tool’s reading permissions in Subscriptions.',
    permissionHint: 'System Settings › Privacy & Security › Full Disk Access › Enable ModelPlan',
    updateHint: 'Check for a newer ModelPlan version, then read again.',
    networkHint: 'Check the connection and retry now.',
    lastSuccessful: 'Last successful read ',
    lastOk: 'last ok ',
    greyedUntilRead: 'Greyed numbers are from then; a new read replaces them',
    expiredUntilSignIn: 'The last numbers have expired; sign in to read again',
    retry: 'Retry',
    openSystemSettings: 'Open System Settings',
  },
  'zh-CN': {
    unknownReset: '恢复时间未知', unknownBesideLabel: '时间未知', unknownAfterLabel: '时间未知', noNewReading: '没有当前读数',
    slowerPace: '比匀速用得慢',
    fasterPace: '比匀速用得快',
    waitForReset: '等它恢复',
    unreadNow: '现在都读不到',
    backToNow: '回到现在',
    dragHelp: '拖动或按 ▶ 看以后',
    previousEvent: '上一个变化',
    nextEvent: '下一个变化',
    savedKeyRefused: '保存的密钥已失效',
    savedKeyHint: '在订阅管理中更换或移除它',
    providerDenied: '服务商拒绝了请求', linkedFile: '登录文件的位置是链接，出于安全没有读取',
    keychainAccess: '需要钥匙串访问权限',
    keychainBusy: '钥匙串暂时不可用，稍后自动重试',
    keychainHint: '在订阅管理中查看该工具的钥匙串访问权限',
    subscriptionPermissionsHint: '在订阅管理中查看该工具的读取权限',
    permissionHint: '系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan',
    updateHint: '检查 ModelPlan 更新后再读一次',
    networkHint: '检查网络连接后重试',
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
    // The words before and after the name: the whole sentence, then what a long name or a far date leaves room for.
    earliest: (time: string, day?: string): [string, string][] =>
      [['None available · ', ` back ${time}`], ['', ` back ${time}`], ...day ? [['', ` back ${day}`] as [string, string]] : []],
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
    // Glance, only when the confirmed line overflows: the verb, the time and the status stay.
    confirmedShort: (time: string) => `reset ${time} (confirmed)`,
    page: (page: number) => ` (page ${page})`,
    expired: (names: string, count: number) => `${names} ${count > 1 ? 'readings are' : 'reading is'} out of date`,
    // Deck, when the names do not fit the line.
    expiredCount: (count: number) => `${count} ${count > 1 ? 'readings are' : 'reading is'} out of date`,
  },
  'zh-CN': {
    unavailable: '现在都用不了 · 恢复时间未知',
    earliest: (time: string, day?: string): [string, string][] =>
      [['现在都用不了 · 最早 ', ` ${time} 恢复`], ['', ` ${time} 恢复`], ...day ? [['', ` ${day} 恢复`] as [string, string]] : []],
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
    confirmedShort: (time: string) => `${time} 重置（已确认）`,
    page: (page: number) => `（第 ${page} 页）`,
    expired: (names: string) => `${names} 读数过期`,
    expiredCount: (count: number) => `${count} 个读数过期`,
  },
} as const;

/** How a forecast line opens: what it assumes comes first (#3192). */
export const teForecastLead = { en: 'At this pace, ', 'zh-CN': '按当前速度，' } as const;

/** The window a forecast names: in Chinese a week is 每周, so it reads 每周额度 and never 周额 (#3192). */
export const teForecastWindow = (locale: 'en' | 'zh-CN', window: Parameters<typeof teWindowWord>[1]) =>
  locale !== 'zh-CN' ? teWindowWord(locale, window) : window.role === 'weekly' && window.label.zh === '周' ? '每周' : window.label.zh;

/** What a screen reader hears when the previewed moment or the range changes (D875). */
export const teTapeSpoken = (locale: 'en' | 'zh-CN', range: string, time: string) =>
  locale === 'en' ? `Range ${range}, preview ${time}` : `范围 ${range}，预演 ${time}`;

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

export function teResetText(locale: keyof typeof teCopy, duration: string, depleted: boolean) {
  return locale === 'zh-CN' ? duration + (depleted ? '后恢复' : '后') :
    (depleted ? 'Resets in ' : 'In ') + duration;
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
/** `narrow`: a reading sits in the next column, so the line may not use two cells; the time is kept whole, the verb goes. */
export function teOverageReset(locale: keyof typeof teCopy, duration: string, narrow = false): string {
  if (narrow) return locale === 'zh-CN' ? `按量 · ${duration}后` : `PAYG · in ${duration}`;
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
    mainModel: 'Top model', shareOf: (percent: number) => `${percent}% of all subscriptions`,
    seeUsage: 'See {page}',
    reserve: 'Spare resets', reserveUnit: '×', reserveExpires: 'Expires in {when}', windows: 'Quota windows',
  },
  'zh-CN': {
    noUsageSource: '这家不给用量', noUsageSourceTitle: '{tool} 不提供用量数据', unusedRange: '本机未用', unusedRangeTitle: '本机在此范围内未用',
    unassignedHistory: '记录未归到账号',
    allowInSettings: '在设置里允许', readEmpty: '近 30 天没有记录', recordsExist: '本机有记录', historyNotFound: '没找到历史', formatUnknown: '格式不支持',
    mainModel: '主力', shareOf: (percent: number) => `占全部订阅的 ${percent}%`, seeUsage: '看「{page}」页',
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

export function teGlanceReserveText(locale: keyof typeof teCopy, count: number) {
  return locale === 'zh-CN' ? `可重置 ${count}` : `res. ${count}`;
}
