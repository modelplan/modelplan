// SPDX-License-Identifier: MIT
import type { CockpitGeometry } from '../../deck-model.js';

export const teGeometry: CockpitGeometry = {
  size: { width: 580, height: 528 },
  titleBar: { x: 20, y: 16, width: 160, height: 32 },
  anchor: { x: 36, menuBarGap: 10 },
  hitAreas: {
    titleDrag: { x: 20, y: 16, width: 160, height: 32 },
    screen: { x: 104, y: 52, width: 456, height: 360 },
  },
};

/** #2607 (速览 368 × 424): the Glance form of the same page. The native window places and moves it (#1704). */
export const teGlanceGeometry: CockpitGeometry = {
  size: { width: 368, height: 424 },
  titleBar: { x: 12, y: 16, width: 176, height: 32 },
  anchor: { x: 184, menuBarGap: 6 },
  hitAreas: {
    titleDrag: { x: 12, y: 16, width: 176, height: 32 },
    screen: { x: 12, y: 52, width: 344, height: 360 },
  },
};
