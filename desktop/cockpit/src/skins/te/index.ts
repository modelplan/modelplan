// SPDX-License-Identifier: MIT
import type { CockpitSkin } from '../../deck-model.js';
import { teGeometry, teGlanceGeometry } from './geometry.js';
import { mountTE } from './shell.js';

/** `glance`: spec 1.3, the 352 × 396 Glance (速览): mark, wordmark, 提醒, 展开 / 到操控台, the screen and keys 1–4. */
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
