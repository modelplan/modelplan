// SPDX-License-Identifier: MIT
export const teReminderWords = {
  en: {
    unread: "{n} unread", allRead: "All read", none: "No unread reminders",
    close: "Press again to mark as read", hide: "Press Alerts to close",
    noReminders: 'No reminders', retry: 'Retry', updateAvailable: 'App update available',
    yesterday: "Yesterday", remaining: "{window} quota is down to {pct}%", restore: "returns in {time}",
    runOut: "{window} runs out in {time}", beforeReset: ", before the reset",
    signedOut: "{name} signed out, quota unreadable", unreadable: "{name} {cause}, quota unreadable",
    reserve: "{name}: {n} reserve, expires in {time}", reserves: "{name}: {n} reserves, first expires in {time}",
    announced: "{name} announced a reset on {date}",
    windows: { Weekly: "weekly", Week: "weekly" } as Readonly<Record<string, string>>,
    peakSoon: "enters peak in {time}", peakNow: "is now in peak", peakDuration: "lasts {time}", peakHours: "{n}h",
    tentative: " (tentative)", separator: " · ",
  },
  "zh-CN": {
    unread: "{n} 未读", allRead: "全部已读", none: "没有未读提醒",
    close: "再按一次标为已读", hide: "再按「提醒」收起",
    noReminders: '没有提醒', retry: '重试', updateAvailable: '有可用的应用更新',
    yesterday: "昨天", remaining: "{window}额只剩 {pct}%", restore: "{time}后恢复",
    runOut: "{window}额度预计 {time}后用完", beforeReset: "，早于恢复",
    signedOut: "{name} 登录过期，读不到额度", unreadable: "{name} {cause}，读不到额度",
    reserve: "{name} 储备 {n} 次，{time}后到期", reserves: "{name} 储备 {n} 次，最早 {time}后到期",
    announced: "{name} 官宣 {date} 重置",
    windows: { "每周": "周" } as Readonly<Record<string, string>>,
    peakSoon: "{time}后进入高峰", peakNow: "正在高峰", peakDuration: "持续 {time}", peakHours: "{n} 小时",
    tentative: "（时间待确认）", separator: "，",
  },
} as const;
