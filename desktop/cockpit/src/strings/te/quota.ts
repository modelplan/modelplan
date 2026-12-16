// SPDX-License-Identifier: MIT
import { teCopy } from './common.js';

export const teEdgeWords = {
  en: { freshness: 'Latest quota needs a fresh reading', noSubscriptions: 'No subscriptions yet', empty: 'Add one in Subscriptions',
    availableMore: ' +{remaining}', availableCount: '{total} subscriptions', meteredSuffix: ' (PAYG)',
    formatSettings: 'Review this reader in Subscriptions', gap: 'Gap', estimate: 'Estimated from recent usage',
    covered: 'Could cover the gap', noCover: 'No subscription can cover the entire gap',
    exhausted: '{name} · {window} used up · resets at {reset}', expected: 'Expected run-out', inspect: 'View gap',
    busy: 'Reading quotas…', busyNote: 'Retries on its own if the reader restarts' },
  'zh-CN': { freshness: '等待最新额度读数', noSubscriptions: '还没有订阅', empty: '在订阅管理里接入一家',
    availableMore: ' 等 {total} 家', availableCount: '{total} 家', meteredSuffix: '（按量）',
    formatSettings: '在订阅里查看这家的读取方式', gap: '空档', estimate: '按近期速度估算',
    covered: '空档里能接上', noCover: '还没有能接上整个空档的订阅',
    exhausted: '{name} {window}额度已用完 · {reset} 恢复', expected: '预计用完', inspect: '查看空档',
    busy: '正在读取额度…', busyNote: '读取服务重启时会自动重试' },
} as const;

export function teWindowPeriod(locale: keyof typeof teCopy, seconds: number | null): string {
  if (!seconds || seconds < 0) return '';
  const units = [['day', 86400, '天'], ['hour', 3600, '小时'], ['minute', 60, '分钟'], ['second', 1, '秒']] as const;
  const [unit, size, chinese] = units.find(([, size]) => seconds % size === 0) ?? units[3];
  const count = seconds / size;
  if (locale === 'zh-CN') return `每 ${count} ${chinese}`;
  return 'Every ' + new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(count);
}

export const teQuotaWords = {
  en: {
    slowerPace: 'Slower than time',
    fasterPace: 'Faster than time',
    waitForReset: 'Wait for the reset',
    failedAll: "Can't read the latest quota · the greyed numbers are the last read",
    backToNow: 'Back to now',
    tapeEstimate: 'Estimate · only reset times are certain',
    dragHelp: 'Drag or press ▶ to look ahead',
    previousEvent: 'Previous event',
    nextEvent: 'Next event',
    previewAt: (time: string) => `Preview [${time}]`,
    keychainAccess: 'Keychain access needed',
    keychainHint: 'Review this tool’s Keychain access in Subscriptions.',
    subscriptionPermissionsHint: 'Review this tool’s reading permissions in Subscriptions.',
    permissionHint: 'System Settings › Privacy & Security › Full Disk Access › Enable ModelPlan',
    updateHint: 'Check for a newer ModelPlan version, then read again.',
    signInHint: 'Sign back in to this tool, then retry.',
    networkHint: 'Check the connection and retry now.',
    lastSuccessful: 'Last successful read ',
    retainedNote: 'The grey readings are from then. New readings replace them automatically.',
    noPrevious: 'There is no previous reading for this subscription.',
    openSystemSettings: 'Open System Settings',
  },
  'zh-CN': {
    slowerPace: '用得比时间慢',
    fasterPace: '用得比时间快',
    waitForReset: '等它恢复',
    failedAll: '读不到最新额度 · 下面是上次读到的数（已变灰）',
    backToNow: '回到现在',
    tapeEstimate: '估算 · 只有恢复时间是确定的',
    dragHelp: '拖动或按 ▶ 看以后',
    previousEvent: '上一件',
    nextEvent: '下一件',
    previewAt: (time: string) => `预演 [${time}]`,
    keychainAccess: '需要钥匙串访问权限',
    keychainHint: '在订阅管理中查看该工具的钥匙串访问权限',
    subscriptionPermissionsHint: '在订阅管理中查看该工具的读取权限',
    permissionHint: '系统设置 › 隐私与安全性 › 完全磁盘访问 › 打开 ModelPlan',
    updateHint: '查看 ModelPlan 更新，再读取一次',
    signInHint: '在该工具重新登录后重试',
    networkHint: '检查网络连接后重试',
    lastSuccessful: '上次成功 ',
    retainedNote: '上面是那时读到的数，已经变灰；读到新的会自动换掉',
    noPrevious: '这项订阅还没有成功读取的额度',
    openSystemSettings: '打开系统设置',
  },
} as const;

export const teTapeWeekdayWidth = { en: 'short', 'zh-CN': 'narrow' } as const;
export const teGlanceMonthWidth = { en: 'short', 'zh-CN': 'numeric' } as const;

export const teGlanceConclusion = {
  en: {
    unavailable: 'Nothing available now · return time unknown',
    earliest: (name: string, time: string) => `Nothing available now · earliest: ${name} back ${time}`,
    none: (range: string, today: boolean) => today ? 'No known changes today' : `No known changes in the next ${range}`,
    restore: (time: string) => `back ${time}`,
    overage: (time: string) => `back within quota ${time} (pay-as-you-go now)`,
    forecast: (window: string, time: string) => window ? `${window} runs out ~${time} (at current pace)` : `runs out ~${time} (at current pace)`,
    reset: (window: string, time: string) => window ? `${window} resets ${time}` : `resets ${time}`,
    announced: (time: string) => `announced reset ${time} (unconfirmed)`,
    confirmed: (time: string) => `extra reset ${time} (confirmed)`,
    page: (page: number) => ` (page ${page})`,
  },
  'zh-CN': {
    unavailable: '现在都用不了 · 恢复时间未知',
    earliest: (name: string, time: string) => `现在都用不了 · 最早 ${name} ${time} 恢复`,
    none: (range: string) => `${range}内没有已知变化`,
    restore: (time: string) => `${time} 恢复`,
    overage: (time: string) => `${time} 回到额度内（现在按量）`,
    forecast: (window: string, time: string) => `${window ? window + '额' : ''}约 ${time} 用完（按当前速度）`,
    reset: (window: string, time: string) => `${window ? window + '额 ' : ''}${time} 重置`,
    announced: (time: string) => `官宣 ${time} 重置（待确认）`,
    confirmed: (time: string) => `${time} 额外重置（已确认）`,
    page: (page: number) => `（第 ${page} 页）`,
  },
} as const;

/** What a screen reader hears when the previewed moment or the range changes (D875). */
export const teTapeSpoken = (locale: 'en' | 'zh-CN', range: string, time: string) =>
  locale === 'en' ? `Range ${range}, preview ${time}` : `范围 ${range}，预演 ${time}`;

export const teTapeWords = {
  en: {
    today: 'Today',
    sevenDays: '7 days',
    thirtyDays: '30 days',
    tapeAvailable: 'Available (estimated)',
    tapeUnavailable: 'Unavailable (estimated)',
    tapeNoReading: 'No current reading',
    tapeRecovery: 'Reading reset',
    tapeProjectedRecovery: 'Projected cycle reset',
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
    tapeRecovery: '恢复（读数）',
    tapeProjectedRecovery: '周期恢复（估算）',
    tapePeak: '官方高峰',
    tapeObserved: '实测',
    tapeOfficial: '官方公告',
    tapePublication: '公告汇编',
    tapeReset: '重置',
    tapeLabel: '可用时间带',
    now: '现在',
  },
} as const;

export function teResetText(locale: keyof typeof teCopy, duration: string, depleted: boolean) {
  return locale === 'zh-CN' ? duration + (depleted ? '后恢复' : '后') :
    (depleted ? 'Resets in ' : 'In ') + duration;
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
  return locale === 'zh-CN' ? `超额按量 · ${duration}后恢复` : `Overage · resets in ${duration}`;
}

/** Design review #1716 r3: a pay-as-you-go or overage subscription in the availability line (same mark as teEarlyRunOut). */
export function tePayAsYouGo(locale: keyof typeof teCopy, name: string): string {
  return locale === 'zh-CN' ? `${name}（按量）` : `${name} (PAYG)`;
}

/** Design review #1716 (1): the availability line keeps one line; what does not fit is counted. */
export function teAvailableSome(locale: keyof typeof teCopy, names: readonly string[], total: number): string {
  return locale === 'zh-CN' ? `${teCopy[locale].available}${names.join(teCopy[locale].listSeparator)} 等 ${total} 家` :
    `${teCopy[locale].available}${names.join(teCopy[locale].listSeparator)} +${total - names.length}`;
}

export function teReserveText(locale: keyof typeof teCopy, count: number) {
  return locale === 'zh-CN' ? `储备 ${count} 次` : `Reserve ${count}`;
}

/** D756: a fact only. TE never recommends which subscription to use (models, ability and price differ). */
export function teEarlyRunOut(locale: keyof typeof teCopy, name: string, window: string, duration: string) {
  return locale === 'zh-CN' ? `${name} ${window}额约 ${duration}后用完（按当前速度）` :
    `${name} ${window} out in ${duration} (at current pace)`;
}

export const teHomeQuotaWords = {
  en: {
    noUsageSource: 'Not reported', unusedRange: 'No use in this range',
    mainModel: 'Top model', shareOf: (percent: number, count: number) => `${percent}% of ${count} ${count === 1 ? 'subscription' : 'subscriptions'}`,
    seeUsage: 'See {page}',
    reserve: 'Reserve', reserveExpires: 'Expires in {when}', windows: 'Quota windows',
  },
  'zh-CN': {
    noUsageSource: '这家不给用量', unusedRange: '范围内没用',
    mainModel: '主力', shareOf: (percent: number, count: number) => `占 ${count} 家合计 ${percent}%`, seeUsage: '看「{page}」页',
    reserve: '储备', reserveExpires: '{when}后到期', windows: '额度窗口',
  },
} as const;
