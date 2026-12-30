// SPDX-License-Identifier: MIT
/** The small display while the knob is the launch button (#4273). `label` is what the display and the screen reader say in full. */
export const teLaunchWords = {
  en: {
    preparing: 'Preparing', waiting: 'Launch', counting: 'Cancel',
    label: { preparing: 'Preparing the launch', waiting: 'Press to launch', counting: (seconds: number) => `${seconds}, press again to cancel` },
  },
  'zh-CN': {
    preparing: '准备中', waiting: '按下 发射', counting: '再按取消',
    label: { preparing: '发射准备中', waiting: '按下发射', counting: (seconds: number) => `${seconds}，再按取消` },
  },
} as const;
