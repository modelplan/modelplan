// SPDX-License-Identifier: MIT
import { teModelWords } from '../../../strings/te/models.js';
import { hasModelLadder, modelLineup } from '../model-lineup.js';
import { modelComparison } from '../overlays/model-comparison.js';
import type { ModelsPage } from '../page.js';
import { pageHeading } from '../page.js';
import { escapeHTML as html } from '../tape.js';

export function createModelsPage(): ModelsPage {
  let ladder = false;
  return {
    id: 'models',
    get ladder() { return ladder; },
    enterLadder() { ladder = true; },
    render(c, v) {
      const words = teModelWords[v.appearance.locale];
      const key = v.modelKey;
      const baseline = v.models[0];
      if (!hasModelLadder(key)) ladder = false;
      const subscriptionCount = v.rows.filter(row => row.account?.subscriptionRef && !row.consent).length;
      const owner = key?.owner ? c.local(key.owner.row.name) + ' · ' : '';
      const caption = ladder ? owner + words.ladderTitle : v.selected ? words.scopedLineup :
        words.atStar + ' · ' + subscriptionCount + ' ' + words.withSessions;
      return {
        top: modelLineup(v.models, key, baseline, v.preview, ladder, v.appearance.locale),
        lower: modelComparison(c, v, baseline, ladder), showsFailed: true,
        labels: `<svg class="te-model-heading-art" viewBox="0 0 448 34" aria-hidden="true">
          <rect class="te-model-heading-mark" x="0" y="8" width="3" height="18"/>
          <rect class="te-model-rule te-model-heading-rule" x="12" y="32" width="424" height="1"/>
        </svg>`,
        heading: pageHeading(c, v, ladder ? key?.model.name : undefined),
        header: marker => `<span class="te-map-header"><small>${html(caption)}</small></span>${marker}`,
      };
    },
    onReselect() { ladder = false; },
    onLeave() { ladder = false; },
    clear() { ladder = false; },
  };
}
