// SPDX-License-Identifier: MIT
import * as catalogue from '../../../generated/catalogue.js';

/** The small display while the knob is the launch button (#4273). The screen reader uses the full labels. */
function launchWords(locale: string) {
  return {
    seeFlat: catalogue.launchSeeFlat(locale),
    preparing: catalogue.launchPreparing(locale),
    waiting: catalogue.launchWaiting(locale),
    counting: catalogue.launchCounting(locale),
    skip: catalogue.launchSkip(locale),
    back: catalogue.launchBack(locale),
    modelsShown: (shown: number, total: number) =>
      catalogue.launchModelsShown(locale, { shown: String(shown), total: String(total) }),
    label: {
      preparing: catalogue.launchPreparingLabel(locale),
      waiting: catalogue.launchWaitingLabel(locale),
      counting: (seconds: number) => catalogue.launchCountingLabel(locale, { seconds }),
      skip: catalogue.launchSkipLabel(locale),
      back: catalogue.launchBackLabel(locale),
    },
  } as const;
}

export const teLaunchWords = { en: launchWords('en'), 'zh-CN': launchWords('zh-CN') } as const;
