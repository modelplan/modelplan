// SPDX-License-Identifier: MIT
import type { CockpitSkin } from '../../deck-model.js';
import { teGeometry, teGlanceGeometry } from './geometry.js';
import type { HardwarePort, TEHardware } from './hardware.js';
import { mountTE } from './shell.js';

/** `glance`: the 368 × 424 Glance (速览), with two quota columns and a Deck shortcut on each row. */
export type TEForm = 'deck' | 'glance';

/** `port` selects native mode (Deck only): the page draws its two screens and exchanges te-hardware v1 messages instead of drawing the machine. */
export function createTESkin(form: TEForm = 'deck', port?: HardwarePort): CockpitSkin & { readonly hardware?: TEHardware } {
  let mounted: ReturnType<typeof mountTE> | undefined;
  return {
    mount(root, actions) { mounted = mountTE(root, actions, form, form === 'deck' ? port : undefined); return mounted; },
    render(model) { mounted?.render(model); },
    get hardware() { return mounted?.hardware; },
    geometry: () => form === 'glance' ? teGlanceGeometry : teGeometry,
    tourTargets: {},
    visualScenes: ['te-deck-silver', 'te-deck-black'],
  };
}
