// SPDX-License-Identifier: MIT
import { aboutSummary } from '../../../generated/catalogue.js';
export const tePanelWords = {
  en: {
    settings: 'Settings', about: 'About ModelPlan', close: 'Close', subscriptions: 'Subscriptions', manage: 'Manage…',
    keySounds: 'Key sounds', haptics: 'Haptics', selfTest: 'Launch self-test', motion: 'Reduce motion', contrast: 'Contrast',
    appearance: 'Appearance', channel: 'Update channel', off: 'Off', on: 'On', system: 'System',
    day: 'Silver', night: 'Black', standard: 'Standard', more: 'Enhanced', stable: 'Stable', beta: 'Beta',
    version: 'Version {version}{build} · {channel}', build: ' ({n})', stableChannel: 'Stable channel', betaChannel: 'Beta channel',
    info: aboutSummary('en'),
    website: 'Website', source: 'Source', privacy: 'Privacy', license: 'License',
    privacyNote: 'Reads local sign-ins, uploads nothing', licenseNote: 'Font and vendor mark licenses',
  },
  'zh-CN': {
    settings: '设置', about: '关于 ModelPlan', close: '关闭', subscriptions: '订阅', manage: '管理…',
    keySounds: '按键声音', haptics: '触感', selfTest: '启动自检', motion: '减少动态', contrast: '对比度',
    appearance: '外观', channel: '更新通道', off: '关', on: '开', system: '跟随系统',
    day: '银 · 日', night: '黑 · 夜', standard: '标准', more: '增强', stable: '正式', beta: '测试',
    version: '版本 {version}{build}· {channel}', build: '（{n}）', stableChannel: '正式通道', betaChannel: '测试通道',
    info: aboutSummary('zh-CN'),
    website: '网站', source: '源码', privacy: '隐私', license: '许可',
    privacyNote: '只读本机登录，不上传', licenseNote: '字体与厂商标志许可',
  },
} as const;
