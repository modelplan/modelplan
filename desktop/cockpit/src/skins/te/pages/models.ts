// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import { modelNameHTML, unlistedHTML, unlistedNameHTML } from '../label.js';
import { teWhereWords } from '../../../strings/te/where.js';
import { teModelWords } from '../../../strings/te/models.js';
import { compare, compareModels } from '../overlays/comparison.js';
import { historySettingsOffer, historyWaiting, providerHistoryNotice } from '../usage-data.js';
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
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const words = teModelWords[v.appearance.locale];
      // Nothing subscribed (or still reading): there is nothing to compare, so the lower half is the Quota page's own block
      // (the empty state, or the waiting line), the upper half is blank and the title carries no legend or hint.
      if (v.rows.length === 0) {
        return { top: '', lower: c.pages.list[0].render(c, v)?.lower ?? '', labels: '', showsFailed: true,
          heading: pageHeading(c, v), header: marker => marker };
      }
      // With nothing to draw, say why: the selected tool's history, or in All the tools still waiting for permission.
      const waiting = historyWaiting(v.selected ? undefined : v.model?.data, v.rows, v.appearance.locale, v.selected ? [] : c.detected);
      const notice = v.models.length ? undefined : providerHistoryNotice(v.model?.data, v.selected, v.appearance.locale) ??
        ((v.chartModels ?? v.models).length ? undefined : waiting.notice || undefined);
      // Other tools' models keep their chart; the waiting tools are named in the strip under it.
      const beside = waiting.notice && !notice ? `<p class="te-muted te-map-waiting" data-role="te-map-waiting">${waiting.markup}</p>` : '';
      const map = modelMap([...(v.chartModels ?? v.models)], v.modelKey, v.preview, wireframe, v.appearance.locale, notice, c.showAllModels);
      const key = v.modelKey;
      const unscored = !!key && key.model.efforts.length === 0;
      const other = !map.wireframe && (v.chartModels ?? v.models).find(entry => entry.model.id === c.modelComparison && entry !== key);
      const comparison = key && other && !unscored ? compareModels(c, key, other) : undefined;
      const marker = key?.unlisted ? teWhereWords[v.appearance.locale].unlistedModel : '';
      const lower = comparison ?? (!key ? '' : !unscored ? compare(c, key, true, map.hint) :
        `<h2>${marker ? unlistedNameHTML(key.model.name, marker) : modelNameHTML(key.model.name, v.models.map(entry => entry.model.name))}</h2>${marker ? `<p>${unlistedHTML(marker)}</p>` : ''}<p>${html(words.noScores)}</p>`);
      const count = v.models.filter(entry => !entry.unused && !entry.chartExcluded).length;
      return {
        top: historySettingsOffer(notice, v.appearance.locale, ' data-role="te-effort-map" data-view="ladder"') || map.html + beside, lower, labels: '', showsFailed: true,
        overridesEffortPreview: comparison !== undefined,
        heading: pageHeading(c, v, map.wireframe ? words.view3D : undefined),
        header: marker => `<span class="te-map-header">${map.legend ? `<small>${map.legend}</small>` : ''}${map.legend && count > 8 ? `<small data-role="te-model-count">${words.modelCount(count)}</small>` : ''}</span>${marker}`,
      };
    },
    onReselect() { wireframe = !wireframe; },
    onLeave() { wireframe = false; },
    clear() { wireframe = false; },
  };
}
