// Fader strings (P3 owns this file). [class, zh-CN, en]. Effort names (Low … Max) are published data, not strings.
import {register} from '../../../shared/runtime/i18n.js';

register('fad', {
  // silkscreen
  sessionLive: ['aria', '{n} 个会话运行中', '{n} session running'],
  sessionLiveMany: ['aria', '{n} 个会话运行中', '{n} sessions running'],
  sessionUsed: ['aria', '这段时间用过', 'used in this range'],
  tipRec: ['aria', '推荐档位 ★{e}：ModelPlan 按能力和成本给 {m} 推荐的档位', 'Recommended effort ★{e}: the effort ModelPlan recommends for {m} by ability and cost'],
  sessionNone: ['aria', '没有运行中的会话', 'no session running'],
  // Model card lines (V1-FINAL §7, CKP-FAD-50…52): each line is at most 9 characters in both languages.
  cardUnused: ['lcd', '未使用', 'Unused'],
  cardUnlisted: ['lcd', '未收录', 'Unlisted'],
  // D541/D637 (2026-12-08): no ★ effort published / no ModelPlan score. The card line stays within 9 characters.
  cardNoStar: ['lcd', '无推荐档位', 'No rec.'],
  cardUnscored: ['lcd', '未评分', 'No score'],
  cardNoStarAria: ['aria', '无推荐档位', 'No recommended effort'],
  cardUnscoredAria: ['aria', '未评分，还没有 ModelPlan 能力分', 'Not scored: no ModelPlan score yet'],
  cardNoRecord: ['lcd', '还没有用量', 'No usage'],
  cardUnreported: ['lcd', '档位未报告', 'Effort ?'],
  cardTry: ['lcd', '试 {e}', 'Try {e}'],
  cardUnrepTag: ['lcd', '未报告', 'n/a'], // b10-owner-166: "未报告 ★Med" (current effort not reported; compared with ★)
  cardUnrepTagShort: ['lcd', '未报', 'n/a'], // D667: the tag when the full one does not fit beside a ★ ("未报 ★Med"); dropped when neither fits
  cardNowTag: ['lcd', '当前', 'Now'], // "当前 ★Med" (the reported current effort is the ★ one)
  cardNow: ['lcd', '当前 {e}', 'Now {e}'],
  cardVsRec: ['lcd', '比', 'vs'], // owner choice 11-29: the reference line when the current effort is unreported, "比 ★Med"
  cardTrying: ['lcd', '试算中', 'Trying'],
  // One LCD state; cost/ability/speed text is retained for tooltip/accessibility facts.
  tryEffort: ['lcd', '试 {e}', 'Try {e}'],
  tryCurrent: ['lcd', '试 = 当前', 'Try = Now'],
  tryRec: ['lcd', '试 = ★', 'Try = ★'],
  tryFast: ['lcd', '快速', 'Fast'],
  tryStd: ['lcd', '标准', 'Std'],
  costCurrent: ['lcd', '当前', 'vs current'],
  cost: ['lcd', '成本{x}', 'Cost {x}'],
  abl: ['lcd', '能力{d}', 'Abl. {d}'],
  speed: ['lcd', '速度{x}', 'Speed {x}'],
  bank: ['line', '第 {i} 组 / 共 {n} 组', 'Bank {i}/{n}'],
  // accessible names and tooltips (not drawn)
  running: ['aria', '运行 {t}', 'running {t}'],
  stripAria: ['aria', '{m}：{cur}，推荐 ★{rec}{x}{more}{use}。点一下打开档位页，长按收藏到第 1 组。只是试算，不改工具设置', '{m}: {cur}, recommended ★{rec}{x}{more}{use}. Click to open the effort page, long-press to pin to bank 1. A trial only; your tool settings stay unchanged'],
  // D640: no ★ recommendation; the lever rests on the highest-ability effort, named without a star or a "recommended" word.
  stripAriaTop: ['aria', '{m}：{cur}，无推荐档位，按 {rec} 显示{more}{use}。点一下打开档位页，长按收藏到第 1 组。只是试算，不改工具设置', '{m}: {cur}, no recommended effort, shown at {rec}{more}{use}. Click to open the effort page, long-press to pin to bank 1. A trial only; your tool settings stay unchanged'],
  stripAriaUse: ['aria', '；这段时间 {u}', '; in this range {u}'],
  stripAriaX: ['aria', '，成本是推荐的 {x}', ', cost {x} of the recommendation'],
  stripAriaMore: ['aria', '，另有 {more}', ', also {more}'],
  stripTrialAria: ['aria', '{m}：在试 {e}，{cost}，{d}（只在本机比较，不改会话）', '{m}: trying {e}, {cost}, {d} (a local comparison, no session changes)'],
  unreportedAria: ['aria', '档位未报告', 'effort not reported'],
  pinnedAria: ['aria', '已钉住', 'Pinned'],
  fastLampAria: ['aria', '快速模式：{s}', 'Fast mode: {s}'],
  lampOff: ['aria', '关', 'off'],
  lampOn: ['aria', '最近会话在用', 'in use by the latest session'],
  lampTry: ['aria', '在试', 'trying'],
  // polish A: the level names moved to the right of the three channels (the first LCD starts at the grid's edge)
  travelAria: ['aria', '{m} 档位试一试：拖动推杆帽、↑↓ 或点右边的档位名（只在本机比较，不改会话）', '{m} effort trial: drag the cap, use ↑↓ or click a level on the right (a local comparison, no session changes)'],
  // round D1: the ⚡ push button is gone (fast mode is tried with the comparison view's ⚡ key, strings/mfd.js)
  bankPrevAria: ['aria', '上一组档位推杆（键 [）', 'Previous effort slider bank (key [)'],
  bankNextAria: ['aria', '下一组档位推杆（键 ]）', 'Next effort slider bank (key ])'],
});

// Demo panel (study only): the simulation that makes the latest Codex session use fast mode (white ⚡).
register('faddemo', {
  simFast: ['demo', '最近会话用快速', 'Latest uses fast'],
});
