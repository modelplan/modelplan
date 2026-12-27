// SPDX-License-Identifier: MIT
import type { CockpitSkin } from '../../deck-model.js';
import { rocketGeometry, rocketTourTargets, rocketVisualScenes } from './geometry.js';
import { mountCockpit, type rocketModel } from './view.js';
export { rocketModel } from './view.js';
type DeckModel = ReturnType<typeof rocketModel>;
import { mountPortholeStill } from './porthole-still.js';
import { mountPortholeLive } from './porthole-live.js';
import portholeStills from './porthole-stills-data.js';

export function createRocketSkin(): CockpitSkin<DeckModel> {
  let draw: ((model: DeckModel) => void) | undefined;
  return {
    mount(root, actions) {
      if (draw) throw new Error('Rocket skin already mounted');
      const { render, ...view } = mountCockpit(root, actions.action, actions.acknowledge, actions.pin, actions.plugins);
      const field = root.querySelector<HTMLElement>('.ck-field');
      const still = field ? mountPortholeStill(field, root, portholeStills, focus => actions.action('openField', focus)) : null;
      // D644: the live scene replaces the stills once the host is drawing it.
      const live = field && still ? mountPortholeLive(field, root) : null;
      const enlarge = () => actions.action('openField');
      root.addEventListener('porthole-more', enlarge);
      draw = render;
      return {
        view,
        dispose() {
          live?.dispose();
          still?.dispose();
          root.removeEventListener('porthole-more', enlarge);
          draw = undefined;
        },
      };
    },
    render(model) {
      if (!draw) throw new Error('Rocket skin is not mounted');
      draw(model);
    },
    geometry: () => rocketGeometry,
    tourTargets: rocketTourTargets,
    visualScenes: rocketVisualScenes,
  };
}
