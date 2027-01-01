// SPDX-License-Identifier: MIT
import { alertsClose, alertsCloseEmpty, alertsEmpty, alertsNewUnread, alertsNone, alertsUnread,
  alertsUpdateAvailable, alertsViewUpdate } from '../../../generated/catalogue.js';

function alerts(locale: 'en' | 'zh-CN') {
  return {
    none: alertsNone(locale), close: alertsClose(locale), hide: alertsCloseEmpty(locale),
    newUnread: alertsNewUnread(locale), noReminders: alertsEmpty(locale), unreadStatus: alertsUnread(locale),
    updateAvailable: alertsUpdateAvailable(locale), viewUpdate: alertsViewUpdate(locale),
  };
}

export const teReminderWords = {
  en: {
    ...alerts('en'), unread: "{n} unread", allRead: "All read",
    retry: 'Retry',
    yesterday: "Yesterday", remaining: "{window} quota down to {pct}%",
    runOut: "{window} runs out ~{time}", runOutLead: "At this pace, ", runOutGap: "", usedUp: "{window} used up",
    cantRead: "{name} can't be read", lastOk: " · last ok {time}",
    keychainBusy: "{name}: {cause}",
    signedOut: "{name} signed out, quota unreadable", unreadable: "{name} {cause}, quota unreadable",
    reserve: "{name}: {n} spare reset · expires in {time}", reserves: "{name}: {n} spare resets · first expires in {time}",
    announced: "{name} announced reset {time}", announcedAbout: "{name} announced reset ~{time}", about: "~{time}",
    windows: { Weekly: "weekly", Week: "weekly", "5 hours": "5-hour" } as Readonly<Record<string, string>>,
    peakSoon: "enters peak in {time}", peakNow: "is now in peak", peakDuration: "lasts {time}", peakHours: "{n}h",
    tentative: " (tentative)", separator: " · ", spokenSeparator: ", ",
  },
  "zh-CN": {
    ...alerts('zh-CN'), unread: "{n} 条未读", allRead: "全部已读",
    retry: '重试',
    yesterday: "昨天", remaining: "{window}只剩 {pct}%",
    runOut: "{window}约 {time} 用完", runOutLead: "按当前速度，", runOutGap: " ", usedUp: "{window}已用完",
    cantRead: "{name} 读不到", lastOk: " · 上次成功 {time}",
    keychainBusy: "{name}：{cause}",
    signedOut: "{name} 登录过期，读不到额度", unreadable: "{name} {cause}，读不到额度",
    reserve: "{name} 可重置 {n} 次 · {time}后到期", reserves: "{name} 可重置 {n} 次 · 最早 {time}后到期",
    announced: "{name} 官方公告 {time} 重置", announcedAbout: "{name} 官方公告约 {time} 重置", about: "约 {time}",
    windows: { "每周": "周", "5 小时": "5时" } as Readonly<Record<string, string>>,
    peakSoon: "{time}后进入高峰", peakNow: "正处于高峰", peakDuration: "持续 {time}", peakHours: "{n} 小时",
    tentative: "（时间待确认）", separator: "，", spokenSeparator: "，",
  },
} as const;
