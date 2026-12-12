// SPDX-License-Identifier: MIT
import { teModelWords } from '../../../strings/te/models.js';
import { modelMap } from '../models.js';
import { compare } from '../overlays/comparison.js';
import type { ModelsPage } from '../page.js';

export function createModelsPage(): ModelsPage {
  let wireframe = false;
  return {
    id: 'models',
    get wireframe() { return wireframe; },
    render(c, v) {
      return {
        top: modelMap([...v.models], v.modelKey, v.preview, wireframe, v.appearance.locale),
        lower: (v.modelKey ? compare(c, v.modelKey) : '') + `<p class="te-muted">${teModelWords[v.appearance.locale].switchView}</p>`,
        labels: '',
      };
    },
    onReselect() { wireframe = !wireframe; },
    onLeave() { wireframe = false; },
    clear() { wireframe = false; },
  };
}
