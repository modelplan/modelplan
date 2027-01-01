// SPDX-License-Identifier: MIT
// Q22 (design rulings 12-16): five steps, a title and two sentences each; the progress is five cells, not "n / 5" in the title.
export const teTourWords = {
  en: {
    label: 'Deck tour', progress: 'Step {n} of {total}',
    back: 'Back', next: 'Next', skip: 'Skip', finish: 'Finish', replay: 'Replay tour', firstRun: 'First run', addHint: '+ Add a subscription · Settings › Subscriptions',
    steps: [
      ['Number keys = pick a subscription', 'Press 1–4 to pick one. All goes back. Next shows the next four', 'Orange lamp: where you are. White lamp on a number key: running'],
      ['Page keys = switch the view', 'Quota, Usage, Where, Models. Keys ⌘1–⌘4', 'The key with the orange lamp is this page'],
      ['The knob = compare tiers', 'Turn to compare ability, cost and speed with the current tier', 'Press to return; hold to see the current tier'],
      ['Time tape = look ahead', 'Drag, scroll or Tab then ← → to look ahead. Select ◇ for the reset source', 'Push once more at the right end to see further'],
      ['Glance, Deck, Quota Bar', 'Menu bar mark: Glance. Quota Bar tile: Deck on that one', '⌘↩ switches Glance and Deck. Close or ⌘W closes'],
    ],
  },
  'zh-CN': {
    label: '完整面板导览', progress: '第 {n} 步，共 {total} 步',
    back: '上一步', next: '下一步', skip: '跳过', finish: '完成', replay: '重放导览', firstRun: '第一次打开', addHint: '+ 接入订阅 · 在设置 › 订阅里加',
    steps: [
      ['编号键 = 选订阅', '按 1–4 选一家，「全部」回总览，「翻页」换下一组', '橙灯表示你正在看的那一项；编号键上的白灯表示这家正在运行'],
      ['页面键 = 换内容', '额度、用量、去向、模型，键盘按 ⌘1–⌘4', '亮橙灯的就是现在这一页'],
      ['旋钮 = 比较档位', '转一下，比能力、成本、速度；只是比较', '按一下回当前档；按住可临时看当前档'],
      ['时间带 = 看以后', '拖动、滚轮，或按 Tab 后用 ← →，看那时谁能用。点 ◇ 看重置来源', '到右端再往右推一下，看得更远'],
      ['速览、完整面板、额度条', '点菜单栏图标打开速览；点额度条上的一格，打开完整面板并选中它', '⌘↩ 在速览和面板之间切换，点「收起」或按 ⌘W 关掉'],
    ],
  },
} as const;
