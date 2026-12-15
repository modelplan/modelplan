// SPDX-License-Identifier: MIT
import { teModelWords } from '../../../strings/te/models.js';
import { compare } from '../overlays/comparison.js';
import { modelMap } from '../models.js';
import type { ModelsPage } from '../page.js';
import { pageHeading } from '../page.js';
import { escapeHTML as html } from '../tape.js';

export function createModelsPage(): ModelsPage {
  let wireframe = false;
  return {
    id: 'models',
    get wireframe() { return wireframe; },
    render(c, v) {
      const map = modelMap([...v.models], v.modelKey, v.preview, wireframe, v.appearance.locale);
      const words = teModelWords[v.appearance.locale];
      const key = v.modelKey;
      const unscored = !!key && key.model.efforts.length === 0;
      const lower = !key ? '' : !unscored ? compare(c, key, true) :
        `<h2>${html(key.model.name)}</h2><p>${html(words.noScores)}</p>`;
      const hint = unscored ? '' : `${map.fallback ? '<span aria-hidden="true"> · </span>' : ''}<small>${map.hint}</small>`;
      return {
        top: `<div id="te-body-models" role="group">${map.html}</div>`, lower, labels: '', showsFailed: true,
        heading: pageHeading(c, v, map.wireframe ? words.view3D : undefined),
        header: marker => `<span class="te-map-header"><small>${map.legend}</small>${hint}</span>${marker}`,
      };
    },
    onReselect() { wireframe = !wireframe; },
    onLeave() { wireframe = false; },
    clear() { wireframe = false; },
  };
}
