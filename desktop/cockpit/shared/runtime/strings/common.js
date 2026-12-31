// Shared strings: times, ages, alerts and project names built in core.js. [class, zh-CN, en]
import {register} from '../i18n.js';
import {RUN_OUT} from './run-out-words.js';

register('time', {
  inHm: ['line', '{h} 时 {m} 分后', 'in {h} h {m} min'],
  unknown: ['lcd', '—', '—'],
});
register('age', {
  hours: ['lcd', '{h} 小时前', '{h} h ago'],
  hoursShort: ['lcd', '{h}h 前', '{h}h ago'],
  minutesShort: ['lcd', '{m}m 前', '{m}m ago'],
});
// One line each in the public-screen alert list (ellipsised on one LCD line).
register('alert', {
  runOut: ['alert', '{s} {w} {r}% · 预计 {out} 后用完 · {reset} 后重置', '{s} {w} {r}% · est. out in {out} · resets in {reset}'],
  // ALR-50 (WP-11): the parts of the one shared alert sentence (alert-sentence.js). The native table
  // (ModelPlanSettings AlertSentence.swift) holds the same words; tests/shared/alert-sentences.json pins both.
  quota: ['alert', '{s} {w} {r}%', '{s} {w} {r}%'],
  usedUp: ['alert', '{s} {w} 已用完', '{s} {w} used up'],
  // D514: the run-out is the relative form of run-out-words.js ("预计 20h35 后用完"). Long form: lamp tooltip, alert list line 1;
  // short form (single-line: 总览, menu) keeps the reset too. The time is never cut; the name fades first (§6.2).
  out: ['alert', RUN_OUT.relative.zh, RUN_OUT.relative.en],
  outShort: ['alert', RUN_OUT.short.zh, RUN_OUT.short.en],
  resets: ['alert', '{t} 后重置', 'resets in {t}'],
  resetsShort: ['alert', '{t} 后重置', 'resets in {t}'],
  unread: ['alert', '{s} 读不到', '{s} no reading'],
  unreadMany: ['alert', '{n} 个订阅读不到', {one: '{n} subscription has no reading', other: '{n} subscriptions have no reading'}],
  causeSignIn: ['alert', '未登录', 'not signed in'],
  causeKey: ['alert', '缺少密钥', 'key missing'],
  causeKeyRefused: ['alert', '密钥已失效', 'Key no longer works'],
  causeKeyUnconfirmed: ['alert', '密钥保存未确认', 'Key save not confirmed'],
  causeKeychain: ['alert', '需要钥匙串权限', 'Keychain access needed'],
  causePermission: ['alert', '需要授权', 'needs permission'],
  causeInstall: ['alert', '未安装', 'not installed'],
  causeNotRunning: ['alert', '未运行', 'not running'],
  // G8 (owner 50, A24): causes that are not a sign-in; the native table (AlertSentence.swift) holds the same words.
  causeUnsupported: ['alert', '不支持此登录方式', 'sign-in type not supported'],
  causeRestart: ['alert', '需要重启', 'restart needed'],
  causeRetired: ['alert', '已停止支持', 'no longer supported'],
  causeMigrate: ['alert', '请改用 Antigravity', 'use Antigravity'],
  causeIncompatible: ['alert', '版本不兼容', 'incompatible version'],
  causeUpdate: ['alert', '需要更新', 'update needed'],
  causeNetwork: ['alert', '网络问题', 'network problem'],
  openSettings: ['alert', '去设置 ›', 'Open Settings ›'],
  adviceAction: ['alert', '看订阅 ›', 'Open subscription ›'], // F2: the blue advice row ends with its one action (the row opens the subscription)
  resetsAvailable: ['alert', '可用额外重置 {n} 次', {one: '{n} banked reset available', other: '{n} banked resets available'}],
  resetsAvailableSome: ['alert', '有可用额外重置', 'Banked resets available'],
  advice: ['alert', '{m} {e}→★{rec} 成本×{cost} 能力{abl}', '{m} {e}→★{rec} ×{cost} cost, {abl}'],
  official: ['alert', '{s} 官方：{text}', '{s} official: {text}'],
  peak: ['alert', '{s} {in} 后进入高峰 · 持续 {dur}', '{s} peak in {in} for {dur}'],
});
register('proj', {
  none: ['lcd', '未归属', 'No project'],
  letter: ['lcd', '项目 {x}', 'Project {x}'],
});
