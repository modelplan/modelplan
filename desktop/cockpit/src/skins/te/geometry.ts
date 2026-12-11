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

/** Spec 1.3 (速览 352 × 396): the Glance form of the same page. The native window places and moves it (#1704). */
export const teGlanceGeometry: CockpitGeometry = {
  size: { width: 352, height: 396 },
  titleBar: { x: 12, y: 12, width: 160, height: 24 },
  anchor: { x: 176, menuBarGap: 6 },
  hitAreas: {
    titleDrag: { x: 12, y: 12, width: 160, height: 24 },
    screen: { x: 12, y: 44, width: 328, height: 296 },
  },
};
