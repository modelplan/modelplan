// SPDX-License-Identifier: MIT
import { teModelWords } from '../../../strings/te/models.js';
import { compare } from '../overlays/comparison.js';
import { modelMap } from '../models.js';
import type { ModelsPage } from '../page.js';
import { pageHeading } from '../page.js';

export function createModelsPage(): ModelsPage {
  let wireframe = false;
  return {
    id: 'models',
    get wireframe() { return wireframe; },
    render(c, v) {
      const map = modelMap([...v.models], v.modelKey, v.preview, wireframe, v.appearance.locale);
      return {
        top: map.html, lower: v.modelKey ? compare(c, v.modelKey, true) : '', labels: '', showsFailed: true,
        heading: pageHeading(c, v, map.wireframe ? teModelWords[v.appearance.locale].view3D : undefined),
        header: marker => `<span class="te-map-header"><small>${map.legend}</small>${map.fallback ? '<span aria-hidden="true"> · </span>' : ''}<small>${map.hint}</small></span>${marker}`,
      };
    },
    onReselect() { wireframe = !wireframe; },
    onLeave() { wireframe = false; },
    clear() { wireframe = false; },
  };
}
