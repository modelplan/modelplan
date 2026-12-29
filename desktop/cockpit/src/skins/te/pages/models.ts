// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import { unlistedHTML, unlistedNameHTML } from '../label.js';
import { teWhereWords } from '../../../strings/te/where.js';
import { teModelWords } from '../../../strings/te/models.js';
import { compare, compareModels } from '../overlays/comparison.js';
import { historySettingsOffer, historyNoticeHTML } from '../usage-data.js';
import { pagesFor } from '../../../display/pages.js';
import { modelMap } from '../models.js';
import { comparisonOf, unplottedModels } from '../../../display/model-facts.js';
import { earlierMarks, entryLower, missingScore } from '../models-entry.js';
import type { ModelsPage } from '../page.js';
import { pageHeading } from '../page.js';
import { escapeHTML as html } from '../tape.js';

export function createModelsPage(): ModelsPage {
  let wireframe = false;
  let unfolded = false;
  return {
    id: 'models',
    get wireframe() { return wireframe; },
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      const words = teModelWords[v.appearance.locale];
      // Nothing subscribed (or still reading): there is nothing to compare, so the lower half is the Quota page's own block
      // (the empty state, or the waiting line), the upper half is blank and the title carries no legend or hint.
      if (v.rows.length === 0) {
        return { top: '', lower: c.pages.list[0].render(c, v)?.lower ?? '', labels: '', showsFailed: true,
          heading: pageHeading(c, v), header: marker => marker };
      }
      // The knob unfolds the lit model. Held or dragged, it stays unfolded also at the current level: to compare by
      // holding, or to turn past it. Let go there, the view folds back (the 4 s delay is #2098 slice 3).
      unfolded = c.preview !== null || unfolded && (c.holdingDial || c.draggingDial);
      const { keys, facts: projected, waiting, notice, providerNotice, toolUse } = pagesFor(v.model).chart(v, c.tapeHome ?? v.range, c.detected);
      const facts = { ...projected, unfolded };
      const { read } = facts;
      // The offer to allow history stands in the chart's place; a plain sentence gives way to the chart of what is offered.
      const settingsOffer = historySettingsOffer(providerNotice, v.appearance.locale);
      // Other tools' models keep their chart; the waiting tools are named in the strip under it.
      const beside = toolUse && keys.length ? `<p class="te-muted te-map-waiting" title="${html(toolUse)}">${html(toolUse)}</p>` :
        waiting.notice && !notice ? `<p class="te-muted te-map-waiting" data-role="te-map-waiting">${historyNoticeHTML(waiting)}</p>` : '';
      // With no key at all the flat chart still marks the model it compares from; pressing its point lights its key.
      const strongest = !v.modelKey && !wireframe ? comparisonOf(keys, undefined, c.showAllModels, facts).base?.modelId : undefined;
      const selected = keys.find(entry => entry.model.id === (v.modelKey?.model.id ?? strongest));
      const key = selected ?? v.modelKey;
      const map = modelMap(keys, key, v.preview, wireframe, v.appearance.locale, key || settingsOffer ? undefined : toolUse || notice, c.showAllModels,
        { ...facts, chartOnly: !v.modelKey, pressable: v.modelKey?.ladder?.efforts });
      if (offer && !map.legend) return { top: '', lower: offer, labels: '', heading: pageHeading(c, v), showsFailed: true };
      const unscored = selected?.publicationStatus === 'unscored';
      const other = !map.wireframe && keys.find(entry => entry.model.id === c.modelComparison && entry !== key);
      const comparison = key && other && !unscored ? compareModels(c, key, other, read) : undefined;
      const marker = key?.unlisted ? teWhereWords[v.appearance.locale].unlistedModel : '';
      const entry = key && !map.wireframe && !facts.unfolded ?
        entryLower(keys, key, c.showAllModels, { ...facts, chartOnly: !v.modelKey, threeD: map.threeD }, v.appearance.locale) : undefined;
      // What hollow and solid say, beside the title, for as long as the flat chart draws rings, also with the knob
      // turned. With no local history, whether a model was used is not known.
      const usage = key && !map.wireframe ? comparisonOf(keys, key.model.id, c.showAllModels, facts) : undefined;
      // Unfolded, the levels of one model are a line, not rings.
      // Where history was read, a ring whose use a capped ranking hides does not stand for "not used".
      const unknown = new Set(read ? keys.filter(entry => entry.useUnknown).map(entry => entry.model.id) : []);
      const unfilled = usage?.points.filter(point => !point.used &&
        (entry !== undefined || usage.mode !== 'levels' || point.modelId !== key!.model.id)) ?? [];
      const rings = unfilled.some(point => !unknown.has(point.modelId));
      const nothingUsed = usage?.mode === 'models' && !usage.usedCount && !unknown.size && (entry !== undefined || rings);
      // While a tool waits for history permission, All does not say that nothing was used (#2709).
      // In 3D the same place says what the open mark is.
      const history = !read && map.legend && !settingsOffer ? notice ?? words.noHistory : undefined;
      const note = map.speedless ? '○ ' + words.noSpeed :
        settingsOffer || offer ? undefined : map.wireframe ? history :
        !rings && !nothingUsed || nothingUsed && read && waiting.tools.size ? undefined : !read ? words.noHistory :
        nothingUsed ? words.noneUsed(words.ranges[c.tapeHome ?? c.range]) : words.ringNote;
      const hint = map.wireframe ? `<span data-role="te-3d-hint">${html(key ? words.seeAll : words.singleOut)}</span>` : '';
      const lower = offer || (comparison ?? (!key ? hint : marker ?
        `<h2>${unlistedNameHTML(key.model.name, marker)}</h2><p>${unlistedHTML(marker)}</p><p>${html(words.noScores)}</p>` :
        selected && unscored ? missingScore(selected, keys, v.appearance.locale) :
        entry ?? compare(c, key, true, map.hint, hint)));
      const count = v.models.filter(entry => !entry.unused && !entry.chartExcluded).length;
      // The number counts used models: with one not seen used drawn too, ringed or of unknown use, it says so, as the
      // points no longer add up to it.
      const ringed = map.wireframe ? map.hasCatalogue : unfilled.length > 0;
      // A used model with no published score has no point, so the count says how many the chart cannot draw.
      const missing = unplottedModels(v.models);
      const unplotted = missing.length;
      // Beside the open-mark note there is room only for what the chart cannot draw, so the title stays whole (#3292).
      const counted = unplotted ? map.speedless ? words.notScoredAlone(unplotted) :
        words.usedCount(count - unplotted) + ' · ' + words.notScored(unplotted) :
        ringed ? words.usedCount(count) : words.modelCount(count);
      const names = missing.map(item => item.model.name).join(' · ');
      const indexOf = (item: typeof missing[number]) => keys.findIndex(entry => entry.model.id === item.model.id);
      const hidden = missing.some(item => v.models.indexOf(item) >= 3);
      const action = hidden ? 'model3' : unplotted ? 'chart-model:' + indexOf(missing[unplotted - 1]) : '';
      const counter = unplotted ?
        `<button type="button" data-act="${action}" aria-label="${html(counted + ' · ' + names)}"><small data-role="te-model-count">${html(counted)}</small></button>` :
        map.legend && count > 8 ? `<small data-role="te-model-count">${html(counted)}</small>` : '';
      const labels = !map.speedless ? missing.slice(0, 2).map(item =>
        `<button type="button" class="te-name" data-act="chart-model:${indexOf(item)}">${html(item.model.name)}</button>`).join('') : '';
      return {
        top: settingsOffer && !map.legend ? historySettingsOffer(providerNotice, v.appearance.locale, ' data-role="te-effort-map" data-view="ladder"') :
          map.html + earlierMarks(keys, v.appearance.locale) + settingsOffer + beside + (history && map.speedless && !beside ?
          `<p class="te-muted te-map-waiting" data-role="te-history-note">${html(history)}</p>` : ''),
        lower: settingsOffer && !v.modelKey && !map.wireframe ? '' : lower, labels: '', showsFailed: true,
        overridesEffortPreview: comparison !== undefined,
        heading: pageHeading(c, v, map.wireframe ? words.view3D : undefined),
        header: marker => `${note ? `<small class="te-entry-note" data-role="te-entry-note">${html(note)}</small>` : ''}<span class="te-map-header">${map.legend ? `<small>${map.legend}</small>` : ''}${labels}${counter}</span>${marker}`,
      };
    },
    onReselect() { wireframe = !wireframe; },
    onLeave() { wireframe = false; },
    clear() { wireframe = false; },
  };
}
