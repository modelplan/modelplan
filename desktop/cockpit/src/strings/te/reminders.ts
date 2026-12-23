// SPDX-License-Identifier: MIT
export const teReminderWords = {
  en: {
    unread: "{n} unread", allRead: "All read", none: "No unread reminders",
    close: "Press again to mark as read", hide: "Press Alerts again to close",
    noReminders: 'No reminders', retry: 'Retry', updateAvailable: 'App update available',
    yesterday: "Yesterday", remaining: "{window} quota down to {pct}%", restore: " · back in {time}",
    runOut: "{window} runs out ~{time}", stale: "reading from {time} ago",
    signedOut: "{name} signed out, quota unreadable", unreadable: "{name} {cause}, quota unreadable",
    reserve: "{name}: {n} reserve · expires in {time}", reserves: "{name}: {n} reserves · first expires in {time}",
    announced: "{name} announced reset {time}",
    windows: { Weekly: "weekly", Week: "weekly", "5 hours": "5-hour" } as Readonly<Record<string, string>>,
    peakSoon: "enters peak in {time}", peakNow: "is now in peak", peakDuration: "lasts {time}", peakHours: "{n}h",
    tentative: " (tentative)", separator: " · ",
  },
  "zh-CN": {
    unread: "{n} 未读", allRead: "全部已读", none: "没有未读提醒",
    close: "再按一次标为已读", hide: "再按「提醒」收起",
    noReminders: '没有提醒', retry: '重试', updateAvailable: '有可用的应用更新',
    yesterday: "昨天", remaining: "{window}额只剩 {pct}%", restore: " · {time}后恢复",
    runOut: "{window}额约 {time} 用完", stale: "{time}前的读数",
    signedOut: "{name} 登录过期，读不到额度", unreadable: "{name} {cause}，读不到额度",
    reserve: "{name} 储备 {n} 次 · {time}后到期", reserves: "{name} 储备 {n} 次 · 最早 {time}后到期",
    announced: "{name} 官宣 {time} 重置",
    windows: { "每周": "周", "5 小时": "5时" } as Readonly<Record<string, string>>,
    peakSoon: "{time}后进入高峰", peakNow: "正在高峰", peakDuration: "持续 {time}", peakHours: "{n} 小时",
    tentative: "（时间待确认）", separator: "，",
  },
} as const;
