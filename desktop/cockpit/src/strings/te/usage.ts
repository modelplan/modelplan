// SPDX-License-Identifier: MIT
export const teUsageWords = {
  en: {
    today: "Today · hourly", "7d": "7 days · daily", "30d": "30 days · weekly", now: "Today",
    allCount: "All {count}", allTotal: "All {count}",
    asOf: "As of {date}",
    share: "Share ", estimate: "est.",
    hourly: "Hourly", daily: "Daily", noRecord: "No record",
    historyConsent: "Allow local history in Settings", historyMissing: "Local history not found", historyFormat: "Local history format is not supported", historyUnavailable: "Local history is unavailable", historyPending: "Waiting for local history", historyPartial: "Local history is incomplete", historyEmpty: "Local history was read and has no records", historyNotCounted: "Local history has records that these totals do not count yet", historyNotOffered: "ModelPlan cannot read local usage for this tool",
    notAllowed: "Not allowed yet", notCounted: "Not counted", cannotRead: "Can't read", pending: "Not read yet", historyNotAllowedFor: "Allow history: {tools}", historyNotAllowedCount: "Allow history: {n} tools", listSeparator: ", ",
    tokens: "tokens", output: "output tokens", outputShort: "output", empty: "No recorded usage", noToday: "Nothing recorded today yet", noTodayHome: ["Nothing recorded", "today yet"], noModels: "No model breakdown", noAccountBreakdown: "No account-scoped time breakdown", noTimeBreakdown: "No time breakdown",
    waiting: "Waiting for consent", estimateLabel: "Est.", peak: "Hatch = peak", priceStale: "Prices may be out of date",
  },
  "zh-CN": {
    today: "今天 · 每小时", "7d": "7天 · 每天", "30d": "30天 · 每周", now: "今",
    allCount: "全部 {count} 家", allTotal: "{count} 家合计",
    asOf: "截至 {date}",
    share: "占 ", estimate: "估算",
    hourly: "每小时", daily: "每天", noRecord: "没有记录",
    historyConsent: "请在设置中允许读取本地历史", historyMissing: "没有找到本地历史", historyFormat: "暂不支持本地历史格式", historyUnavailable: "本地历史不可用", historyPending: "正在等待本地历史", historyPartial: "本地历史不完整", historyEmpty: "已读取本地历史，没有记录", historyNotCounted: "本地历史有记录，但还没有计入这里的合计", historyNotOffered: "ModelPlan 无法读取这个工具的本机用量",
    notAllowed: "还没允许", notCounted: "未计入", cannotRead: "读不到", pending: "还没读取", historyNotAllowedFor: "历史待授权：{tools}", historyNotAllowedCount: "历史待授权：{n} 个工具", listSeparator: "、",
    tokens: "token", output: "输出 token", outputShort: "输出", empty: "没有用量记录", noToday: "还没有今天的记录", noTodayHome: ["还没有今天的记录"], noModels: "没有型号明细", noAccountBreakdown: "没有按账号划分的时间明细", noTimeBreakdown: "没有时间明细",
    waiting: "等你同意", estimateLabel: "估算", peak: "斜线 = 高峰", priceStale: "价格可能已过期",
  },
} as const;
