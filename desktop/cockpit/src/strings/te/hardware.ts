// SPDX-License-Identifier: MIT
/** Why a control of the native shell does not act (D26 7.1, disabled keys); the shell shows and speaks these sentences. */
export const teHardwareWords = {
  en: {
    emptySlot: 'No subscription in this slot', onePage: 'Only one page of subscriptions', emptyModelSlot: 'No model in this slot yet', noMoreModels: 'No more models',
    locked: 'Shown after you allow reading', noTiers: 'No tiers to compare for this model', noTier: 'This model has no such tier',
    tour: 'Locked during the tour', help: 'Keyboard shortcuts are open', alerts: 'Reminders are open',
  },
  'zh-CN': {
    emptySlot: '这个位置还没有订阅', onePage: '订阅只有一页，不用翻页', emptyModelSlot: '这个位置还没有型号', noMoreModels: '没有更多型号',
    locked: '同意读取后才显示', noTiers: '这个型号没有可以比较的档位', noTier: '这个型号没有这一档',
    tour: '导览中，先不能操作', help: '按键说明已打开', alerts: '提醒已打开',
  },
} as const;
