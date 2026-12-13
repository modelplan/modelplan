// SPDX-License-Identifier: MIT
export const teTourWords = {
  en: {
    start: 'Start', back: 'Back', next: 'Next', skip: 'Skip', finish: 'Finish', replay: 'Replay tour', firstRun: 'First run', addHint: '+ Add a subscription · Settings › Subscriptions', later: 'For later',
    steps: [
      ['Meet the Deck', 'Six steps, one minute. Esc skips; replay from Settings.', 'It only reads quota and never changes a setting.'],
      ['Number keys = pick a subscription', 'Press 1–4; All goes back; Page flips these four.', 'Orange marks your selection. A breathing white lamp means running.'],
      ['Page keys = switch the view', 'Quota / Usage / Where / Models. Models opens the lineup.', 'Keys ⌘1–⌘4.'],
      ['The knob = compare tiers', 'From Models, turn to see the selected model’s tiers.', 'Compare ability, cost and speed. Press to reset, or hold to see the current tier.'],
      ['Time tape = look ahead', 'Drag, scroll or Tab then ← → to look ahead. Select ◇ for the reset source.'],
      ['Glance and the Deck', 'Menu-bar icon = Glance; right-click or use a widget tile for the Deck.', '⌘↩ switches between them; Close or ⌘W closes.'],
    ],
  },
  'zh-CN': {
    start: '开始', back: '上一步', next: '下一步', skip: '跳过', finish: '完成', replay: '重放引导', firstRun: '第一次打开', addHint: '+ 接入订阅 · 在设置 › 订阅里加', later: '以后再说',
    steps: [
      ['认识操控台', '六步，一分钟。随时 Esc 跳过，设置里能重放。', '它只读额度，不改任何设置。'],
      ['编号键 = 选订阅', '按 1–4 选订阅；「全部」回总览；翻页换这四颗。', '橙灯 = 你在哪，白灯呼吸 = 这家正在运行。'],
      ['页面键 = 换内容', '额度 / 用量 / 去向 / 模型。「模型」先看型号对比。', '键盘 ⌘1–⌘4。'],
      ['旋钮 = 比较档位', '在「模型」页转一下，看选中型号的各档。', '比较能力、成本和速度。按一下回当前档，按住看当前档。'],
      ['时间带 = 看以后', '拖、滚轮或 Tab 后 ← →，看那时谁能用。点 ◇ 看重置来源。'],
      ['速览和操控台', '点菜单栏图标 = 速览；右键图标或点挂件一格 = 操控台。', '⌘↩ 在两者之间切换；「收起」或 ⌘W 关掉。'],
    ],
  },
} as const;
