// SPDX-License-Identifier: MIT
export const teCopy = {
  "en": {
    cannotRead: "Can't read",
    yesterday: "yesterday",
    failed: "Failed ",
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
    permissions: "No permission to read",
    vendorFormat: "The vendor changed its format",
    signedOut: "Signed out",
    network: "Can't reach the service",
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
    expand: "Expand",
    toDeck: "To Deck",
    expandLabel: "Expand to the Deck (⌘↩)",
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
    fiveHours: "5 hours",
    week: "Week",
    other: "Other",
    noReadings: "No readings yet",
  },
  "zh-CN": {
    cannotRead: "读不到",
    yesterday: "昨天",
    failed: "读不到 · ",
    last: "上次 ",
    ago: "前",
    full: "满",
    used: "用完",
    reset: "恢复 ",
    availability: "可用带 · 橙线 = 现在",
    ability: "能力",
    cost: "成本",
    speed: "速度",
    compare: "只是比较，不改任何设置 · 相对当前档 ",
    consentTitle: "读之前先问你",
    consentScope: "只读额度相关的接口，本机保存窗口、余量和重置时间，不上传",
    notNow: "以后再说",
    permissions: "没有读取权限",
    vendorFormat: "这家的接口变了",
    signedOut: "登录过期",
    network: "连不上服务",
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
    expand: "展开",
    toDeck: "到操控台",
    expandLabel: "展开为操控台（⌘↩）",
    all: "全部",
    next: "翻页",
    alerts: "提醒",
    more: "更多",
    moreModels: "更多型号",
    quotaPrefix: "额度 · ",
    quotaAll: "额度 · 全部",
    quotaAllCount: "额度 · 全部 {n} 家",
    consentHint: "等你同意 · 按编号看要读什么",
    signedIn: "找到登录 · 等你同意",
    waiting: "等你同意",
    runOut: "预计提前用完",
    fiveHours: "5时",
    week: "周",
    other: "其他",
    noReadings: "还没有读数",
  },
} as const;

export const tePageNames = {
  en: ['Quota', 'Usage', 'Where', 'Models'],
  'zh-CN': ['额度', '用量', '去向', '模型'],
} as const;
export const teRangeNames = {
  en: { today: 'Today', '7d': '7 days', '30d': '30 days' },
  'zh-CN': { today: '今天', '7d': '7天', '30d': '30天' },
} as const;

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

export function teWindowPeriod(locale: keyof typeof teCopy, seconds: number | null): string {
  if (!seconds || seconds < 0) return '';
  const units = [['day', 86400, '天'], ['hour', 3600, '小时'], ['minute', 60, '分钟'], ['second', 1, '秒']] as const;
  const [unit, size, chinese] = units.find(([, size]) => seconds % size === 0) ?? units[3];
  const count = seconds / size;
  if (locale === 'zh-CN') return `每 ${count} ${chinese}`;
  return 'Every ' + new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(count);
}

export const teReviewWords = {
  en: {
    slowerPace: 'Slower than time',
    fasterPace: 'Faster than time',
    waitForReset: 'Wait for the reset',
    previewBadge: 'Preview ',
    comparisonBasis: ' · same benchmark task · API list price',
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
    subscriptions: 'Subscriptions',
    allowRead: 'Allow and read ⏎',
    chooseOne: 'Choose a tool to review what ModelPlan reads and where it reads from.',
    reads: 'Reads',
    quotaWindows: 'Quota windows',
    remainingAmounts: 'Remaining amounts',
    resetTimes: 'Reset times',
    from: 'From',
    runtimeSource: 'The tool’s local runtime interface',
    statusSource: 'The tool’s status-line readings',
    readerPath: 'Review the reader path in Subscriptions.',
    keeps: 'Keeps',
    keepsHint: 'Sanitized readings on this Mac',
    never: 'Never',
    neverHint: 'Uploads, token storage, or tool settings changes',
    failedAll: "Can't read the latest quota · the greyed numbers are the last read",
    backToNow: 'Back to now',
    tapeEstimate: 'Estimate · only reset times are certain',
    previewDisplay: 'Try',
    emptyModelDisplay: 'Model',
    currentDisplay: 'now',
    signInFound: 'Sign-in found · waiting for consent',
    planUnread: 'Plan pending',
    noReminders: 'No reminders',
    dragHelp: 'Drag to see ahead',
    today: 'Today',
    sevenDays: '7 days',
    thirtyDays: '30 days',
    tapeAvailable: 'Available (estimated)',
    tapeUnavailable: 'Unavailable (estimated)',
    tapeNoReading: 'No current reading',
    tapeRecovery: 'Reading reset',
    tapePeak: 'Published peak hours',
    tapeObserved: 'observed',
    tapeOfficial: 'official notice',
    tapePublication: 'publication',
    tapeReset: 'Reset',
    tapeLabel: 'Availability tape',
    now: 'Now',
  },
  'zh-CN': {
    slowerPace: '用得比时间慢',
    fasterPace: '用得比时间快',
    waitForReset: '等它恢复',
    previewBadge: '预演 ',
    comparisonBasis: ' · 同一基准任务 · API 公开标价',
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
    subscriptions: '订阅管理',
    allowRead: '同意并读取 ⏎',
    chooseOne: '选择一个工具，查看 ModelPlan 读取什么、从哪里读取',
    reads: '要读',
    quotaWindows: '额度窗口',
    remainingAmounts: '余量',
    resetTimes: '重置时间',
    from: '位置',
    runtimeSource: '该工具的本机运行时接口',
    statusSource: '该工具的本机状态栏读数',
    readerPath: '具体读取路径见订阅管理',
    keeps: '保存',
    keepsHint: '本机保存去掉身份信息的读数',
    never: '不做',
    neverHint: '不上传、不存令牌、不改工具设置',
    failedAll: '读不到最新额度 · 下面是上次读到的数（已变灰）',
    backToNow: '回到现在',
    tapeEstimate: '估算 · 只有恢复时间是确定的',
    previewDisplay: '预演',
    emptyModelDisplay: '型号',
    currentDisplay: '当前',
    signInFound: '找到登录 · 等你同意',
    planUnread: '套餐待读取',
    noReminders: '没有提醒',
    dragHelp: '拖动看以后',
    today: '今天',
    sevenDays: '7天',
    thirtyDays: '30天',
    tapeAvailable: '能用（估算）',
    tapeUnavailable: '用不了（估算）',
    tapeNoReading: '没有当前读数',
    tapeRecovery: '恢复（读数）',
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
export function teOverageReset(locale: keyof typeof teCopy, duration: string): string {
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

export function teEarlyRunOut(locale: keyof typeof teCopy, name: string, window: string, duration: string,
    next: string | undefined, metered: boolean) {
  return locale === 'zh-CN' ? `${name} ${window}额约 ${duration}后用完${next ? metered ? `，之后用 ${next}（按量）` : `，先用 ${next}` : ''}` :
    `${name} ${window} out in ${duration}${next ? metered ? ` — then ${next} (PAYG)` : ` — use ${next} first` : ''}`;
}

export const teUsageWords = {
  en: {
    today: "Today · hourly", "7d": "7 days · daily", "30d": "30 days · weekly", now: "Today",
    weeksAgo: "{n}w ago", lastWeek: "This week", share: "Share ", estimate: "est.",
    hourly: "Hourly", daily: "Daily", noRecord: "No record",
    tokens: "tokens", output: "output tokens", empty: "No recorded usage", noModels: "No model breakdown",
    waiting: "Waiting for consent", estimateLabel: "Est.", peak: "Hatch = peak",
  },
  "zh-CN": {
    today: "今天 · 每小时", "7d": "7天 · 每天", "30d": "30天 · 每周", now: "今",
    weeksAgo: "{n} 周前", lastWeek: "本周", share: "占 ", estimate: "估算",
    hourly: "每小时", daily: "每天", noRecord: "没有记录",
    tokens: "token", output: "输出 token", empty: "没有用量记录", noModels: "没有型号明细",
    waiting: "等你同意", estimateLabel: "估算", peak: "斜线 = 高峰",
  },
} as const;

export const teWhereWords = {
  en: {
    sessions: "Sessions", projects: "Projects", tokens: "Tokens", model: "Model",
    independent: "Independent chats", home: "Home folder", noProject: "No project", unnamed: "Unnamed project",
    hidden: "Project name hidden", running: "Running", last: "Last seen {at} ago", count: "{n} sessions", oneSession: "1 session", countSeparator: " · ", activeCount: "{n} running",
    listed: "From the listed sessions", noSessions: "No sessions recorded", noProjects: "No projects recorded",
    moreSessions: "More sessions fall outside this list", moreProjects: "More projects fall outside this list",
  },
  "zh-CN": {
    sessions: "会话", projects: "项目", tokens: "token", model: "型号",
    independent: "独立对话", home: "主目录", noProject: "没有项目", unnamed: "未命名项目",
    hidden: "项目名已隐藏", running: "运行中", last: "最近 {at}前", count: "{n} 个会话", oneSession: "1 个会话", countSeparator: " ", activeCount: "运行中 {n} 个",
    listed: "按列表中的会话统计", noSessions: "没有会话记录", noProjects: "没有项目记录",
    moreSessions: "还有会话未列出", moreProjects: "还有项目未列出",
  },
} as const;

export const teModelWords = {
  en: {
    ladder: "Effort ladder", wireframe: "3D effort ladder", costAxis: "Cost →", ability: "Ability ↑",
    speed: "Speed ↗", noSpeed: "No published speed · showing flat view",
    partialSpeed: "Some tiers lack published speed · showing flat view", empty: "No published tiers for models used in this range",
    current: "Current ", view3D: "3D", ladderLegend: "Ability × relative cost",
    wireframeLegend: "Floor: cost × speed · height: ability", frontier: "Best-value frontier",
    compareHint: "Turn to compare", see3D: "Turn to compare · Models → 3D", seeFlat: "Turn to compare · Models → Flat",
  },
  "zh-CN": {
    ladder: "档位梯子图", wireframe: "立体档位梯子图", costAxis: "成本 →", ability: "能力 ↑",
    speed: "速度 ↗", noSpeed: "没有已发布的速度，先看平面",
    partialSpeed: "部分档位没有已发布的速度，先看平面", empty: "这个范围内用过的型号没有已发布的档位",
    current: "当前 ", view3D: "立体", ladderLegend: "能力 × 成本（相对）",
    wireframeLegend: "成本 × 速度 = 地板 · 能力 = 高度", frontier: "最划算的边界",
    compareHint: "转旋钮比较", see3D: "转旋钮比较 · 再按「模型」看立体", seeFlat: "转旋钮比较 · 再按「模型」看平面",
  },
} as const;

export const teReminderWords = {
  en: { unread: "{n} unread", none: "No unread reminders", close: "Press again to mark as read" },
  "zh-CN": { unread: "{n} 条未读", none: "没有未读提醒", close: "再按一次标为已读" },
} as const;

export const tePanelWords = {
  en: {
    settings: 'Settings', about: 'About ModelPlan', close: 'Close', subscriptions: 'Subscriptions', manage: 'Manage…',
    keySounds: 'Key sounds', haptics: 'Haptics', selfTest: 'Launch self-test', motion: 'Reduce motion', contrast: 'Contrast',
    appearance: 'Appearance', channel: 'Update channel', off: 'Off', on: 'On', system: 'System',
    day: 'Silver', night: 'Black', standard: 'Standard', more: 'Enhanced', stable: 'Stable', beta: 'Beta',
    version: 'Version {version}{build} · {channel}', build: ' ({n})', stableChannel: 'Stable channel', betaChannel: 'Beta channel',
    info: 'A small instrument for seeing quota and comparing tiers',
    website: 'Website', source: 'Source', privacy: 'Privacy', license: 'License',
    privacyNote: 'Reads local sign-ins, uploads nothing', licenseNote: 'Font and vendor mark licenses',
  },
  'zh-CN': {
    settings: '设置', about: '关于 ModelPlan', close: '关闭', subscriptions: '订阅', manage: '管理…',
    keySounds: '按键声音', haptics: '触感', selfTest: '启动自检', motion: '减少动态', contrast: '对比度',
    appearance: '外观', channel: '更新通道', off: '关', on: '开', system: '跟随系统',
    day: '银 · 日', night: '黑 · 夜', standard: '标准', more: '增强', stable: '正式', beta: '测试',
    version: '版本 {version}{build}· {channel}', build: '（{n}）', stableChannel: '正式通道', betaChannel: '测试通道',
    info: '一台看得见额度、转得动档位的小仪器',
    website: '网站', source: '源码', privacy: '隐私', license: '许可',
    privacyNote: '只读本机登录，不上传', licenseNote: '字体与厂商标志许可',
  },
} as const;

export const teSubscriptionWords = {
  en: {
    title: 'Subscriptions', add: 'Add…', back: 'Back', local: 'Use local sign-in', key: 'Paste an API key',
    localName: 'Local sign-in', keyName: 'API key', addTitle: 'Add a subscription', pickOne: 'Pick a provider', connect: 'Add {name}',
    chooseRoute: 'Choose how to read', added: 'Added', countOne: '{n} subscription', countMany: '{n} subscriptions',
    details: 'Click a row for details', noRoute: 'No quota route yet',
    allow: 'Allow reading', allowRead: 'Agree and connect', enterKey: 'Continue to secure entry',
    history: 'Also read local history…', confirmHistory: 'Confirm local history access', historySource: 'History',
    historyDetails: 'Reads local session history on this Mac for Usage and the 7/30-day views',
    revoke: 'Revoke consent', remove: 'Remove', confirmRevoke: 'Confirm revocation', confirmRemove: 'Confirm removal',
    retry: 'Retry now', retryLogin: 'Retry', relogin: 'Sign in from Terminal first', permissions: 'Open System Settings', update: 'Check for updates',
    empty: 'No subscriptions yet', emptyHint: 'Use Add… above to connect one',
    reading: 'Reading', waiting: 'Waiting for consent', failed: 'Can’t read', 'signed-out': 'Sign-in expired', 'not-found': 'No local sign-in found',
    fileUnreadable: 'No permission to read', network: 'Can’t reach the service', changed: 'The provider changed its interface',
    reads: 'Reads', keeps: 'Keeps', last: 'Last read', never: 'Does not do', dash: '—', metered: 'Pay as you go',
    secure: 'The API key you enter in the secure system field, kept in a restricted local file and used only for quota',
    signIn: 'See the native consent details for this tool’s reading locations',
    storage: 'Windows, remaining amounts, reset times (without identity information)',
    limits: 'No upload of quota history or changes to your tool settings',
    footer: 'Reads quota interfaces only · Keeps windows, remaining amounts and reset times on this Mac only · No uploads or tool settings changes',
  },
  'zh-CN': {
    title: '订阅', add: '接入…', back: '返回', local: '用本机登录', key: '粘贴 API 密钥',
    localName: '本机登录', keyName: 'API 密钥', addTitle: '接入新订阅', pickOne: '选一家', connect: '接入 {name}',
    chooseRoute: '选一种读法', added: '已接入', countOne: '{n} 个订阅', countMany: '{n} 个订阅',
    details: '点一行看详情', noRoute: '暂无额度读法',
    allow: '允许读取', allowRead: '同意并接入', enterKey: '继续到安全输入',
    history: '同时读取本机历史记录…', confirmHistory: '确认读取本机历史记录', historySource: '历史记录',
    historyDetails: '读取本机的会话历史，用于用量页和 7/30 天视图',
    revoke: '撤销同意', remove: '移除', confirmRevoke: '确定撤销？再按一次', confirmRemove: '确定移除？再按一次',
    retry: '现在重试', retryLogin: '重试', relogin: '先去终端登录', permissions: '打开系统设置', update: '检查更新',
    empty: '还没有订阅', emptyHint: '按右上「接入…」加一家',
    reading: '读取中', waiting: '等你同意', failed: '读不到', 'signed-out': '登录过期', 'not-found': '未找到本机登录',
    fileUnreadable: '没有读取权限', network: '连不上服务', changed: '接口变了',
    reads: '读什么', keeps: '存什么', last: '上次读到', never: '不做什么', dash: '—', metered: '按量付费',
    secure: '系统安全输入的 API 密钥，存于本机受限文件，只用来问额度',
    signIn: '在原生授权说明里查看这家的读取位置',
    storage: '窗口、余量、重置时间（去掉身份信息）',
    limits: '不上传额度历史，不改任何工具的设置',
    footer: '只读额度相关的接口 · 只在这台 Mac 上存窗口、余量、重置时间 · 不上传 · 不改任何工具的设置',
  },
} as const;

export const teTourWords = {
  en: {
    start: 'Start', back: 'Back', next: 'Next', skip: 'Skip', finish: 'Finish', replay: 'Replay tour', firstRun: 'First run', addHint: '+ Add a subscription · Settings › Subscriptions', later: 'For later',
    steps: [
      ['Meet the Deck', 'Six steps, one minute. Esc skips; replay from Settings.', 'It only reads quota and never changes a setting.'],
      ['Number keys = pick a subscription', 'Press 1–4; All goes back; Page flips these four.', 'Orange marks your selection. A breathing white lamp means running.'],
      ['Page keys = switch the view', 'Quota / Usage / Projects / Models; Models again = 3D.', 'Keys ⌘1–⌘4.'],
      ['The knob = compare tiers', 'Turn to compare ability, cost and speed with the current tier.', 'Press to return; hold to see the current tier.'],
      ['Time tape = look ahead', 'Drag, scroll or Tab then ← → on the tape to see that moment.', 'Tap a reading for the gap; tap ◇ for the reset source.'],
      ['Glance and the Deck', 'Menu-bar icon = Glance; right-click or use a widget tile for the Deck.', '⌘↩ switches between them; Close or ⌘W closes.'],
    ],
  },
  'zh-CN': {
    start: '开始', back: '上一步', next: '下一步', skip: '跳过', finish: '完成', replay: '重放引导', firstRun: '第一次打开', addHint: '+ 接入订阅 · 在设置 › 订阅里加', later: '以后再说',
    steps: [
      ['认识操控台', '六步，一分钟。随时 Esc 跳过，设置里能重放。', '它只读额度，不改任何设置。'],
      ['编号键 = 选订阅', '按 1–4 选订阅；「全部」回总览；翻页换这四颗。', '橙灯 = 你在哪，白灯呼吸 = 这家正在运行。'],
      ['页面键 = 换内容', '额度 / 用量 / 去向 / 模型；再按「模型」看立体。', '键盘 ⌘1–⌘4。'],
      ['旋钮 = 比较档位', '转一下，比能力、成本、速度；只是比较。', '按一下回当前档；按住看当前档。'],
      ['时间带 = 看以后', '拖、滚轮或 Tab 后 ← →，看那时谁能用。', '点读数看预计空档；点 ◇ 看重置来源。'],
      ['速览和操控台', '点菜单栏图标 = 速览；右键图标或点挂件一格 = 操控台。', '⌘↩ 在两者之间切换；「收起」或 ⌘W 关掉。'],
    ],
  },
} as const;

export const teEdgeWords = {
  en: {
    freshness: 'Latest quota needs a fresh reading',
    noSubscriptions: 'No subscriptions yet',
    empty: 'Add one in Subscriptions',
    availableMore: ' +{remaining}',
    availableCount: '{total} subscriptions',
    meteredSuffix: ' (PAYG)',
    formatSettings: 'Review this reader in Subscriptions',
    gap: 'Gap', estimate: 'Estimated from recent usage',
    covered: 'Could cover the gap', noCover: 'No subscription can cover the entire gap',
    exhausted: '{name} · {window} used up · resets at {reset}', expected: 'Expected run-out',
    inspect: 'View gap',
  },
  'zh-CN': {
    freshness: '等待最新额度读数',
    noSubscriptions: '还没有订阅',
    empty: '在订阅管理里接入一家',
    availableMore: ' 等 {total} 家',
    availableCount: '{total} 家',
    meteredSuffix: '（按量）',
    formatSettings: '在订阅里查看这家的读取方式',
    gap: '空档', estimate: '按近期速度估算',
    covered: '空档里能接上', noCover: '还没有能接上整个空档的订阅',
    exhausted: '{name} {window}额度已用完 · {reset} 恢复', expected: '预计用完',
    inspect: '查看空档',
  },
} as const;
