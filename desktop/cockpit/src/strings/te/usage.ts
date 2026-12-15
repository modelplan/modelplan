// SPDX-License-Identifier: MIT
export const teUsageWords = {
  en: {
    today: "Today · hourly", "7d": "7 days · daily", "30d": "30 days · weekly", now: "Today",
    allCount: "All {count}", allTotal: "All {count}",
    asOf: "As of {date}",
    weeksAgo: "{n}w ago", lastWeek: "This week", share: "Share ", estimate: "est.",
    hourly: "Hourly", daily: "Daily", noRecord: "No record",
    glanceRange: (range: string) => 'Usage · ' + range,
    tokens: "tokens", output: "output tokens", outputShort: "output", empty: "No recorded usage", noModels: "No model breakdown",
    waiting: "Waiting for consent", estimateLabel: "Est.", peak: "Hatch = peak", priceStale: "Prices may be out of date",
  },
  "zh-CN": {
    today: "今天 · 每小时", "7d": "7天 · 每天", "30d": "30天 · 每周", now: "今",
    allCount: "全部 {count} 家", allTotal: "{count} 家合计",
    asOf: "截至 {date}",
    weeksAgo: "{n} 周前", lastWeek: "本周", share: "占 ", estimate: "估算",
    hourly: "每小时", daily: "每天", noRecord: "没有记录",
    glanceRange: (range: string) => '用量 · ' + range,
    tokens: "token", output: "输出 token", outputShort: "输出", empty: "没有用量记录", noModels: "没有型号明细",
    waiting: "等你同意", estimateLabel: "估算", peak: "斜线 = 高峰", priceStale: "价格可能已过期",
  },
} as const;
