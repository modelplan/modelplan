// SPDX-License-Identifier: MIT
import type { CockpitSkin } from '../../deck-model.js';
import { teGeometry } from './geometry.js';
import type { HardwarePort, TEHardware } from './hardware.js';
import { mountTE } from './shell.js';

/** `port` selects native mode: the page draws its two screens and exchanges te-hardware v1 messages instead of drawing the machine. */
export function createTESkin(port?: HardwarePort): CockpitSkin & { readonly hardware?: TEHardware } {
  let mounted: ReturnType<typeof mountTE> | undefined;
  return {
    mount(root, actions) { mounted = mountTE(root, actions, port); return mounted; },
    render(model) { mounted?.render(model); },
    get hardware() { return mounted?.hardware; },
    geometry: () => teGeometry,
    tourTargets: {},
    visualScenes: ['te-deck-silver', 'te-deck-black'],
  };
}
