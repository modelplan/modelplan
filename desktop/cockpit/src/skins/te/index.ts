// SPDX-License-Identifier: MIT
import type { CockpitSkin } from '../../deck-model.js';
import { teGeometry, teGlanceGeometry } from './geometry.js';
import { mountTE } from './shell.js';

/** `glance`: the 352 × 396 Glance (速览), with a quota, usage and Deck shortcut on each row. */
export type TEForm = 'deck' | 'glance';

export function createTESkin(form: TEForm = 'deck'): CockpitSkin {
  let mounted: ReturnType<typeof mountTE> | undefined;
  return {
    mount(root, actions) { mounted = mountTE(root, actions, form); return mounted; },
    render(model) { mounted?.render(model); },
    geometry: () => form === 'glance' ? teGlanceGeometry : teGeometry,
    tourTargets: {},
    visualScenes: ['te-deck-silver', 'te-deck-black'],
  };
}
