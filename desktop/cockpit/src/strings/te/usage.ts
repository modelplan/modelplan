// SPDX-License-Identifier: MIT
export const teUsageWords = {
  en: {
    today: "Today · hourly", "7d": "7 days · daily", "30d": "30 days · weekly", now: "Today",
    weeksAgo: "{n}w ago", lastWeek: "Last 7 days", share: "Share ", estimate: "est.",
    tokens: "tokens", output: "output tokens", empty: "No recorded usage", noModels: "No model breakdown",
    waiting: "Waiting for consent", estimateLabel: "Est.", peak: "Hatch = peak",
  },
  "zh-CN": {
    today: "今天 · 每小时", "7d": "7 天 · 每天", "30d": "30 天 · 每周", now: "今",
    weeksAgo: "{n} 周前", lastWeek: "近 7 天", share: "占 ", estimate: "估算",
    tokens: "token", output: "输出 token", empty: "没有用量记录", noModels: "没有型号明细",
    waiting: "等你同意", estimateLabel: "估算", peak: "斜线 = 高峰",
  },
} as const;
