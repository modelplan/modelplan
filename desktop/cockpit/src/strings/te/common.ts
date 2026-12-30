// SPDX-License-Identifier: MIT
// SPDX-License-Identifier: MIT
export const teCopy = {
  "en": {
    cannotRead: "Can't read",
    yesterday: "yesterday",
    failed: "Can't read · last read ",
    failedShort: "Can't read · ",
    yesterdayShort: "yday",
    last: "Last ",
    ago: " ago",
    full: "Full",
    used: "Used",
    reset: "Reset ",
    availability: "Availability · orange = now",
    ability: "Ability",
    cost: "Cost",
    speed: "Speed",
    compare: "Compare only, nothing changes · relative to ",
    consentTitle: "We ask before reading",
    consentScope: "Read quota endpoints only. Windows, amounts and reset times stay on this Mac.",
    notNow: "Not now",
    checkUpdates: "Check for updates",
    readerSettings: "Open reader settings",
    retry: "Retry now",
    available: "Available: ",
    listSeparator: ", ",
    noneAvailable: "Nothing available right now",
    estimated: "Estimated ",
    untilUsed: " until used up",
    preview: "Effort preview",
    close: "Close",
    back: "Back to {place}",
    readOnly: "Read only",
    all: "All",
    next: "Next",
    alerts: "Alerts",
    more: "More",
    moreModels: "More models",
    quotaPrefix: "Quota · ",
    quotaAll: "Quota · All",
    quotaAllCount: "Quota · All {n}",
    consentHint: "Waiting for consent · select the key to review",
    signedIn: "Sign-in found · waiting for consent",
    waiting: "Waiting for consent",
    runOut: "Estimated to run out early",
    fiveHours: "5h",
    week: "Week",
    other: "Other",
    noReadings: "No readings yet",
    today: "today",
    sevenDays: "7d",
    payAsYouGo: "Pay as you go",
    noReset: "No reset cycle",
    walletBalance: "Wallet balance",
  },
  "zh-CN": {
    cannotRead: "读不到",
    yesterday: "昨天",
    failed: "读不到 · 上次成功 ",
    failedShort: "读不到 · ",
    yesterdayShort: "昨天",
    last: "上次 ",
    ago: "前",
    full: "满",
    used: "用完",
    reset: "恢复 ",
    availability: "可用时间 · 橙线 = 现在",
    ability: "能力",
    cost: "成本",
    speed: "速度",
    compare: "只是比较，不改任何设置 · 相对当前档 ",
    consentTitle: "读之前先问你",
    consentScope: "只读额度相关的接口，本机保存窗口、余量和重置时间，不上传",
    notNow: "以后再说",
    checkUpdates: "检查更新",
    readerSettings: "打开读取设置",
    retry: "现在重试",
    available: "能用：",
    listSeparator: "、",
    noneAvailable: "现在没有能用的订阅",
    estimated: "约 ",
    untilUsed: "后用完",
    preview: "档位预演",
    close: "收起",
    back: "返回 {place}",
    readOnly: "只读",
    all: "全部",
    next: "翻页",
    alerts: "提醒",
    more: "更多",
    moreModels: "更多型号",
    quotaPrefix: "额度 · ",
    quotaAll: "额度 · 全部",
    quotaAllCount: "额度 · 全部 {n} 个订阅",
    consentHint: "等你同意 · 按编号看要读什么",
    signedIn: "找到登录 · 等你同意",
    waiting: "等你同意",
    runOut: "预计提前用完",
    fiveHours: "5时",
    week: "周",
    other: "其他",
    noReadings: "还没有读数",
    today: "今天",
    sevenDays: "7天",
    payAsYouGo: "按量付费",
    noReset: "不设重置",
    walletBalance: "钱包余额",
  },
} as const;

export const tePageNames = {
  en: ['Quota', 'Usage', 'Where', 'Models'],
  'zh-CN': ['额度', '用量', '去向', '模型'],
} as const;
/** The prototype's words for two keys, printed by the native shell and the web body. */
export const teShellKeyWords = {
  en: { next: 'Next', where: 'Where' },
  'zh-CN': { next: '翻页', where: '去向' },
} as const;

export const teRangeNames = {
  en: { today: 'Today', '7d': '7 days', '30d': '30 days' },
  'zh-CN': { today: '今天', '7d': '7天', '30d': '30天' },
} as const;

const fixedKeys = (locale: keyof typeof teCopy) => {
  const page = tePageNames[locale], range = teRangeNames[locale], short = locale === 'en';
  return {
    'key-close': { text: teCopy[locale].close, icon: 'close' },
    'key-all': { text: teCopy[locale].all },
    'key-next': { text: teShellKeyWords[locale].next, icon: 'next' },
    'key-alert': { text: teCopy[locale].alerts, icon: 'alert' },
    'key-page-quota': { text: page[0], icon: 'quota' },
    'key-page-usage': { text: page[1], icon: 'usage' },
    'key-page-where': { text: teShellKeyWords[locale].where, icon: 'where' },
    'key-page-models': { text: page[3], icon: 'models' },
    'key-range-today': { text: range.today },
    'key-range-7d': { text: short ? '7d' : range['7d'] },
    'key-range-30d': { text: short ? '30d' : range['30d'] },
  } as const;
};
/**
 * The print of the Deck keys that say the same for every account and reading. The page prints it from here, and
 * generate-fixed-keys.mjs writes it for the native Deck, which shows it until the page's first frame.
 */
export const teFixedKeys = { en: fixedKeys('en'), 'zh-CN': fixedKeys('zh-CN') };

export function teDuration(locale: keyof typeof teCopy, minutes: number): string {
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes / 60) % 24, rest = minutes % 60;
  if (locale === 'zh-CN') {
    if (days) return `${days}天${hours ? hours + '时' : ''}`;
    if (hours) return `${hours}时${rest ? rest + '分' : ''}`;
    return `${minutes} 分钟`;
  }
  if (days) return `${days}d${hours ? ' ' + hours + 'h' : ''}`;
  if (hours) return `${hours}h${rest ? ' ' + rest + 'm' : ''}`;
  return `${minutes}m`;
}

/**
 * Q12: time still to wait is never written earlier than the truth. Minutes round up first; from one day on the hours round up
 * too and carry (140 h 1 min is 5 d 21 h, 23 h 59 m 10 s is 24 h = 1 d). Elapsed times keep using teDuration, which floors.
 */
export function teCountdown(locale: keyof typeof teCopy, minutes: number): string {
  minutes = Math.max(0, Math.ceil(minutes));
  let days = Math.floor(minutes / 1440);
  if (!days) return teDuration(locale, minutes);
  let hours = Math.ceil((minutes - days * 1440) / 60);
  if (hours === 24) { days += 1; hours = 0; }
  return locale === 'zh-CN' ? `${days}天${hours ? hours + '时' : ''}` : `${days}d${hours ? ' ' + hours + 'h' : ''}`;
}

export const teCommonWords = {
  en: {
    previewBadge: 'Preview ',
    subscriptions: 'Subscriptions',
  },
  'zh-CN': {
    previewBadge: '预演 ',
    subscriptions: '订阅管理',
  },
} as const;
