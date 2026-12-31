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
