// SPDX-License-Identifier: MIT
export const teConsentWords = {
  en: {
    allowRead: 'Allow and read ⏎',
    chooseOne: 'Choose a tool to review what ModelPlan reads and where it reads from.',
    reads: 'Reads',
    quotaWindows: 'Quota windows',
    remainingAmounts: 'Remaining amounts',
    resetTimes: 'Reset times',
    from: 'From',
    runtimeSource: 'The tool’s local runtime interface',
    statusSource: 'The tool’s status-line readings',
    readerPath: 'Review the reader path in Subscriptions.',
    keeps: 'Keeps',
    keepsHint: 'Sanitized readings on this Mac',
    never: 'Never',
    neverHint: 'Uploads, token storage, or tool settings changes',
    signInFound: 'Sign-in found · waiting for consent',
    planUnread: 'Plan pending',
  },
  'zh-CN': {
    allowRead: '同意并读取 ⏎',
    chooseOne: '选择一个工具，查看 ModelPlan 读取什么、从哪里读取',
    reads: '要读',
    quotaWindows: '额度窗口',
    remainingAmounts: '余量',
    resetTimes: '重置时间',
    from: '位置',
    runtimeSource: '该工具的本机运行时接口',
    statusSource: '该工具的本机状态栏读数',
    readerPath: '具体读取路径见订阅管理',
    keeps: '保存',
    keepsHint: '本机保存去掉身份信息的读数',
    never: '不做',
    neverHint: '不上传、不存令牌、不改工具设置',
    signInFound: '找到登录 · 等你同意',
    planUnread: '套餐待读取',
  },
} as const;

/** Prototype first-run disclosure locations, shared with the native per-tool consent details. */
export const teReaderLocations = {
  en: { codex: '~/.codex/auth.json', zcode: 'ZCode local settings', anti: 'Antigravity local data' },
  'zh-CN': { codex: '~/.codex/auth.json', zcode: 'ZCode 本机设置', anti: 'Antigravity 本机记录' },
} as const;
