// SPDX-License-Identifier: MIT
export const teReminderWords = {
  en: {
    unread: "{n} unread", allRead: "All read", none: "No unread reminders",
    close: "Press again to mark as read", hide: "Press Alerts again to close",
    noReminders: 'No reminders', updateAvailable: 'A ModelPlan update is available', retry: 'Retry',
    yesterday: "Yesterday", remaining: "{window} quota is down to {pct}%", restore: "returns in {time}",
    runOut: "{window} quota may run out in {time}", stale: "reading from {time} ago",
    peakSoon: "enters peak in {time}", peakNow: "is now in peak", peakDuration: "lasts {time}", peakHours: "{n}h",
    tentative: " (tentative)", separator: " · ",
  },
  "zh-CN": {
    unread: "{n} 未读", allRead: "全部已读", none: "没有未读提醒",
    close: "再按一次标为已读", hide: "再按「提醒」收起",
    noReminders: '没有提醒', updateAvailable: 'ModelPlan 有更新可安装', retry: '重试',
    yesterday: "昨天", remaining: "{window}额只剩 {pct}%", restore: "{time}后恢复",
    runOut: "{window}额预计 {time}后用完", stale: "{time}前的读数",
    peakSoon: "{time}后进入高峰", peakNow: "正在高峰", peakDuration: "持续 {time}", peakHours: "{n} 小时",
    tentative: "（时间待确认）", separator: "，",
  },
} as const;
