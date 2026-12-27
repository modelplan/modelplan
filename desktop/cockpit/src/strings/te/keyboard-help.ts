// SPDX-License-Identifier: MIT
export const teKeyboardHelpWords = {
  en: { title: 'Keyboard shortcuts', close: 'Close' },
  'zh-CN': { title: '按键说明', close: '关闭' },
} as const;

export const teKeyboardCommands = [
  ['0', 'All subscriptions', '全部订阅'],
  ['1–4', 'Select a subscription', '选择订阅'],
  ['⌘1–4', 'Switch pages', '切换页面'],
  ['T', 'Change time range', '切换时间范围'],
  ['L', 'Reminders', '提醒'],
  ['↑ / ↓', 'Move between rows', '上下选择行'],
  ['PgUp / PgDn', 'Move four rows', '上下跳四行'],
  ['Home / End', 'First or last row', '首行或末行'],
  ['End, ↓', 'Quota timeline', '额度时间轴'],
  ['← / →', 'On timeline: previous or next event', '时间轴：上个或下个事件'],
  ['⇧← / ⇧→', 'On timeline: preview time', '时间轴：预览时间'],
  ['Enter / Esc', 'Open row or go back', '打开或返回'],
  ['Q / W / E', 'Select a model', '选择模型'],
  ['← / →', 'Turn the dial', '转动旋钮'],
  ['⌘W', 'Close Deck', '收起完整面板'],
] as const;
