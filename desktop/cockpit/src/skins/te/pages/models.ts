// SPDX-License-Identifier: MIT
import { historyConsentHTML } from '../overlays/consent.js';
import { teModelWords } from '../../../strings/te/models.js';
import { compare, compareModels } from '../overlays/comparison.js';
import { historySettingsHTML, historyNoticeHTML } from '../usage-data.js';
import { pagesFor } from '../../../display/pages.js';
import { modelMap } from '../models.js';
import { launchShown } from '../launch-display.js';
import { teLaunchWords } from '../../../strings/te/launch.js';
import { modelLegend } from '../../../display/models-page.js';
import { earlierMarks, entryLower, fitEntry, missingScore, undrawnLine } from '../models-entry.js';
import type { ModelsPage } from '../page.js';
import { pageHeading } from '../page.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

/** The chart's focus over a repaint of the upper half: a level at once, a model's point when the whole screen stands. */
export function keepChartFocus(c: TE) {
  const focused = document.activeElement instanceof SVGElement && c.top.contains(document.activeElement)
    ? document.activeElement.dataset : undefined;
  const focusedLevel = focused?.level;
  const focusedChartModel = focused?.role === 'te-model-point' ? focused.modelId : undefined;
  return {
    restoreLevel() {
      if (focusedLevel) {
        c.top.querySelector<SVGElement>(`[data-level="${CSS.escape(focusedLevel)}"]`)?.focus({ preventScroll: true });
      }
    },
    repainted: () => c.modelChartRepainted?.(focusedChartModel),
  };
}

export function fitModelsLower(c: TE) {
  if (c.screenPage === 3) fitEntry(c.lower);
}

export function createModelsPage(): ModelsPage {
  let wireframe = false;
  function clearFlight() {
    if (typeof window !== 'undefined') Reflect.deleteProperty(window, 'flightData');
  }
  let unfolded = false;
  return {
    id: 'models',
    unpaged: true,
    get wireframe() { return wireframe; },
    render(c, v) {
      clearFlight();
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
      const chart = pagesFor(v.model).chart(v, c.tapeHome ?? v.range, c.detected, {
        wireframe, unfolded, showAll: c.showAllModels, comparisonID: c.modelComparison,
      });
      const { keys, facts, waiting, notice, toolUse, settingsNotice, key, unscored, missing, earlier, count, unscoredCount } = chart;
      const offer = chart.offerHistory ? historyConsentHTML(v.appearance.locale) : '';
      // The offer to allow history stands in the chart's place; a plain sentence gives way to the chart of what is offered.
      const settingsOffer = settingsNotice ? historySettingsHTML(settingsNotice, v.appearance.locale) : '';
      // Other tools' models keep their chart; the waiting tools are named in the strip under it.
      const beside = chart.beside === 'tool' ? `<p class="te-muted te-map-waiting" title="${html(toolUse)}">${html(toolUse)}</p>` :
        chart.beside === 'waiting' ? `<p class="te-muted te-map-waiting" data-role="te-map-waiting">${historyNoticeHTML(waiting)}</p>` : '';
      const line = undrawnLine(missing, keys, v.appearance.locale);
      const marks = earlierMarks(earlier, keys, v.appearance.locale);
      // Reserve room in the upper glass before placing the points and labels.
      const height = 192 - (line ? 24 : 0) - (settingsOffer ? 28 : 0) - (marks ? 24 : 0);
      const map = modelMap(keys, key, v.preview, wireframe, v.appearance.locale, chart.emptyNotice, c.showAllModels,
        facts, height, chart.comparison);
      const flightBase = 'flightBase' in map ? map.flightBase : undefined;
      if (flightBase && typeof window !== 'undefined') {
        // Resolve the publication only on a launch. No account, route or session crosses into the flight.
        Object.assign(window, { flightData: () => {
          if (c.screenPage !== 3 || !wireframe) return null;
          const published = pagesFor(v.model).publication();
          const rows = keys.flatMap(({ model, chartEffort, unused, chartExcluded }) => {
            const item = published.get(model.id);
            const tier = model.id === key?.model.id ? flightBase.effort ?? chartEffort : chartEffort;
            const level = model.efforts.find(e => e.effort === tier);
            if (!item || !level || chartExcluded) return [];
            const { ability, effort } = level;
            const cost = level.cost === null ? null : level.cost / flightBase.cost;
            const time = level.time === null || level.time <= 0 || !flightBase.speed ? null : level.time * flightBase.speed;
            return [{ id: item.id, name: item.name, maker: item.developerId, effort, ability, cost, time, unused }];
          });
          const used = rows.filter(row => !row.unused);
          const flies = (row: typeof rows[number]) => row.ability != null && row.cost != null && row.time != null;
          const fleet = used.some(flies) ? used : rows;
          const flying = fleet.filter(flies);
          const models = flying.concat(fleet.filter(row => !flies(row))).slice(0, 9);
          const picked = flying.find(row => row.id === key?.model.id);
          if (picked && !models.includes(picked)) models[8] = picked;
          return { models, total: count };
        } });
      }
      if (offer && !map.legend) return { top: '', lower: offer, labels: '', heading: pageHeading(c, v), showsFailed: true, offersHistory: true };
      const comparison = key && chart.other && !map.wireframe && !unscored ? compareModels(c, key, chart.other, facts.read) : undefined;
      const entry = key && !map.wireframe && !facts.unfolded ?
        entryLower(keys, key, c.showAllModels, { ...facts, threeD: map.threeD }, v.appearance.locale, chart.comparison) : undefined;
      const legend = modelLegend(chart, map.wireframe, map.hasCatalogue, entry !== undefined);
      const history = legend.history && map.legend ? notice ?? words.noHistory : undefined;
      const note = map.speedless ? '○ ' + words.noSpeed :
        !legend.showNote ? undefined : map.wireframe ? history : legend.history ? words.noHistory :
        legend.nothingUsed ? words.noneUsed(words.ranges[c.tapeHome ?? c.range]) : words.ringNote;
      const hint = map.wireframe ? `<span data-role="te-3d-hint">${html(key ? words.seeAll : words.singleOut)}</span>` : '';
      const lower = offer || (comparison ?? (!key ? hint : unscored ? missingScore(chart.selected!, keys, v.appearance.locale) :
        entry ?? compare(c, key, true, map.wireframe && launchShown(c) ? teLaunchWords[v.appearance.locale].seeFlat : map.hint, hint)));
      // The number counts used models: with one not seen used drawn too, ringed or of unknown use, it says so, as the
      // points no longer add up to it.
      const counted = unscoredCount ? words.withoutScore(count, unscoredCount) :
        missing.length || legend.ringed ? words.usedCount(count) : words.modelCount(count);
      const counter = missing.length ?
        `<button type="button" data-act="chart-more"><small data-role="te-model-count">${html(counted)}</small></button>` :
        map.legend && count > 8 ? `<small data-role="te-model-count">${html(counted)}</small>` : '';
      return {
        offersHistory: chart.offerHistory,
        top: settingsNotice && !map.legend ? historySettingsHTML(settingsNotice, v.appearance.locale, ' data-role="te-effort-map" data-view="ladder"') :
          line + map.html + settingsOffer + marks + beside + (history && map.speedless && !beside ?
          `<p class="te-muted te-map-waiting" data-role="te-history-note">${html(history)}</p>` : ''),
        lower: settingsOffer && !v.modelKey && !map.wireframe ? '' : lower, labels: '', showsFailed: true,
        overridesEffortPreview: unscored || comparison !== undefined,
        heading: pageHeading(c, v, map.wireframe ? words.view3D : undefined),
        header: marker => `${note ? `<small class="te-entry-note" data-role="te-entry-note">${html(note)}</small>` : ''}<span class="te-map-header"${map.speedless && unscoredCount ? ' data-no-speed' : ''}>${map.legend ? `<small>${map.legend}</small>` : ''}${counter}</span>${marker}`,
      };
    },
    onReselect() { wireframe = !wireframe; },
    onLeave() { wireframe = false; clearFlight(); },
    clear() { wireframe = false; clearFlight(); },
  };
}
