// SPDX-License-Identifier: MIT
import type { CockpitGeometry } from '../../deck-model.js';

// The unscaled open page coordinates used by CockpitShellLayout on the native host.
const titleBar = { x: 24, y: 250, width: 190, height: 32 } as const;

export const rocketGeometry: CockpitGeometry = {
  size: { width: 636, height: 951 },
  titleBar,
  anchor: { x: 60, menuBarGap: 10 },
  hitAreas: {
    titleDrag: titleBar,
    portholeActivation: { x: 0, y: 0, width: 636, height: 228 },
    flamePassThrough: { x: 0, y: 951, width: 636, height: 82 },
  },
};

export const rocketTourTargets = {
  shutter: ['[data-shutter]'],
  expand: ['[data-bigfield]'],
  cap: ['.fd-chs .fd-cap:not([hidden])', '.fd-chs .fd-travel'],
} as const;

export const rocketVisualScenes = [
  'full-day-en', 'full-day-zh-CN', 'full-night-en', 'full-night-zh-CN',
] as const;
