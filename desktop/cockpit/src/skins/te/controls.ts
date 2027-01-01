// SPDX-License-Identifier: MIT
import { teWhereWords } from '../../strings/te/where.js';
import { keyEffort, shortModelName } from '../../../shared/runtime/model-display.js';
import { teParams } from '../../../generated/te-params.js';
import { COCKPIT_RANGES } from '../../range.js';
import { teCommonWords, teFixedKeys, tePageNames, teRangeNames } from '../../strings/te/common.js';
import { lockedKeyReason } from './input.js';
import { teModelWords } from '../../strings/te/models.js';
import { brand, brandLegend, fitBrands } from './brand.js';
import { dotMatrix, effortMark, fullMatrix } from './dot.js';
import { fitName, labelCanvas, labelFont } from './label.js';
import { launchShown, paintLaunchDisplay } from './launch-display.js';
import { pendingTools } from './overlays/consent.js';
import type { TELegend } from './hardware.js';
import { brandID } from './page.js';
import { keyExhausted } from '../../display/quota-page.js';
import { PAGE_SIZE } from './quota.js';
import { subscriptionKeyNumber } from '../../display/quota-events.js';
import type { ModelKey, QuotaRow } from './quota.js';
import type { TE } from './state.js';
import { after } from './state.js';
import { escapeHTML as html } from './tape.js';

const icons = ['M1 2h12v2H1zm0 4h9v2H1zm0 4h6v2H1z', 'M1 8h3v5H1zm5-3h3v8H6zm5-4h3v12h-3z',
  'M2 7h4l5-5m-5 5l5 5m-2-10h3v3m-3 7h3V9', 'M2 11l3-5 3 3 4-7M2 11h.5m3-5h.5m3 3h.5m4-7h.5',
  'M2 3l5 5 5-5M2 11h10', 'M3 5l4 4 4-4', ''];
export const icon = (index: number) => index === 6 ?
  `<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
    <rect x="4" y="2" width="8" height="12" rx="1" fill="currentColor"/>
    <path d="M8 4.6v4.6M8 11v.6" stroke="var(--te-alert-ink)" stroke-width="1.6" stroke-linecap="round"/>
  </svg>` :
  `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d="${icons[index]}" ${index < 2 ? 'fill="currentColor"' : 'fill="none" stroke="currentColor"'}/>
  </svg>`;

/** #4063: the sign of a page's key beside its title: the drawing the native page key is printed with
 *  (NativeDeckMount.drawIcon), from the one parameter table. Inside the app and in the web body it is the same glass. */
export function titleSign(page: number) {
  const I = teParams.deckPrint.icons;
  const stroke = (width: number) => `fill="none" stroke="currentColor" stroke-width="${width}"`;
  const line = (points: readonly number[], width: number, cap: 'round' | 'butt') =>
    `<polyline points="${points.join(' ')}" ${stroke(width)} stroke-linecap="${cap}" stroke-linejoin="round"/>`;
  const boxes = (numbers: readonly number[], paint: string) => Array.from({ length: numbers.length / 4 }, (_, index) => {
    const [x, y, width, height] = numbers.slice(4 * index, 4 * index + 4);
    return `<rect x="${x}" y="${y}" width="${width}" height="${height}" ${paint}/>`;
  }).join('');
  const dots = (points: readonly number[]) => Array.from({ length: points.length / 2 }, (_, index) =>
    `<circle cx="${points[2 * index]}" cy="${points[2 * index + 1]}" r="${I.dotRadius}" fill="currentColor"/>`).join('');
  const drawing = [
    boxes(I.quotaBars, 'fill="currentColor"') + boxes(I.quotaOutline, stroke(I.outline)),
    boxes(I.usageBars, 'fill="currentColor"'),
    line(I.branchUp, I.normal, 'round') + line(I.branchDown, I.normal, 'round'),
    line(I.modelPath, I.thin, 'butt') + dots(I.modelPath),
  ][page];
  return `<span class="te-title-sign" data-page="${page}" aria-hidden="true"><svg width="${I.pageSize}" height="${I.pageSize}" viewBox="0 0 ${I.pageSize} ${I.pageSize}">${drawing}</svg></span>`;
}

// D24 LP and ANG from the signed knob renderer. D712 keeps the first two stars clear of the lamps.
const detents = [
  ['L', -120, 'low', 455.8, 501.1, 23],
  ['M', -60, 'medium', 455.8, 450.1, 23],
  ['H', 0, 'high', 500, 424.6, 10],
  // D-knob review A: XH and MAX start at x 542 (left edge, clear of the lamps at 533-538); the others stay centred.
  ['XH', 60, 'xhigh', 542, 450.1, 21.2, true],
  ['MAX', 120, 'max', 542, 501.1, 29.7, true],
] as const;

const markAngle = (effort: string) => detents.find(([, , id]) => id === effort)?.[1];

export function scaleAngle(angle: number) {
  return Math.max(detents[0][1], Math.min(detents[detents.length - 1][1], angle));
}

// Keep the printed marks fixed. Divide the space between them in ladder order,
// using the ends of the scale for unmarked tiers before or after the marks.
export function ladderAngles(efforts: readonly string[]) {
  const angles = efforts.map(effort => markAngle(effort) ?? NaN);
  const first = angles.findIndex(Number.isFinite);
  if (first < 0) return []; // With no marks the dial is disabled.

  // Beyond an occupied end, keep distinct drag steps while the needle stays at the stop.
  const last = angles.length - 1;
  let lastMark = last;
  while (!Number.isFinite(angles[lastMark])) lastMark--;
  const { detentDeg } = teParams.knobAddendum.values;
  if (first > 0) angles[0] = Math.min(detents[0][1], angles[first] - first * detentDeg);
  if (lastMark < last) angles[last] = Math.max(detents[detents.length - 1][1], angles[lastMark] + (last - lastMark) * detentDeg);

  let left = 0;
  for (let right = 1; right <= last; right++) {
    if (!Number.isFinite(angles[right])) continue;
    const step = (angles[right] - angles[left]) / (right - left);
    for (let i = left + 1; i < right; i++) angles[i] = angles[left] + step * (i - left);
    left = right;
  }
  return angles;
}

export function dialAngle(effort: string | null | undefined, ladder?: ModelKey['ladder']) {
  if (!effort) return 0;
  const mark = markAngle(effort);
  if (mark !== undefined) return mark;
  const index = ladder?.efforts.indexOf(effort) ?? -1;
  return ladder && index >= 0 ? scaleAngle(ladderAngles(ladder.efforts)[index] ?? 0) : 0;
}

export function buildControls(c: TE) {
  const { snapMs, snapEase } = teParams.knobAddendum.values;
  c.root.style.setProperty('--te-knob-motion', snapMs + 'ms ' + snapEase);
  const dialLabels = detents.map(([label, , effort, x, y, starOffset, start]) =>
    `<text data-role="te-detent" data-effort="${effort}"${start ? ' class="te-detent-start"' : ''} x="${x}" y="${y}">${label}</text>
      <text class="te-recommended-star" x="${x + starOffset}" y="${y}">★</text>`
  ).join('');
  const dialLamps = detents.map(([label]) => `<i class="te-dial-lamp" data-level="${label}"></i>`).join('');
  const dialKeys = detents.map(([label, , effort]) =>
    `<button type="button" class="te-detent-key" data-role="te-detent-key" data-act="effort:${effort}"
      aria-label="${label}"></button>`).join('');
  c.root.className = 'te-deck private-content';
  c.root.dataset.role = 'te-deck';
  c.root.dataset.form = 'deck';
  c.root.style.transformOrigin = '50% 0';
  c.root.innerHTML = `<div class="te-chassis" aria-hidden="true"></div><div class="te-face" aria-hidden="true"></div>
    <i class="te-brand" data-grid aria-hidden="true"></i>
    <svg class="te-wordmark" width="120" height="24" aria-label="ModelPlan"><text data-role="wordmark" x="0" y="20">ModelPlan</text></svg>
    <div class="te-range" data-grid role="group">${rangeInk()}<i class="te-range-thumb" aria-hidden="true"><i class="te-range-lit">${rangeInk()}</i></i>${COCKPIT_RANGES.map(key => c.button('te-range-key', key)).join('')}<i class="te-range-ghost" aria-hidden="true"></i></div>
    ${c.button('te-close', 'close')}${c.button('te-all', 'all')}
    ${Array.from({length: PAGE_SIZE}, (_, index) => c.button('te-subscription', String(index), 'te-sub')).join('')}
    ${c.button('te-next', 'next')}${c.button('te-alert', 'alerts')}
    <div class="te-screen" data-grid data-role="te-screen"></div>
    <div class="te-pages">${tePageNames.en.map((_, index) => c.button('te-page-key', 'page' + index)).join('')}</div>
    <div class="te-models">${Array.from({length: 4}, (_, index) => c.button('te-model-key', 'model' + index)).join('')}</div>
    <output class="te-dot" data-grid data-role="te-dot"></output>
    <div class="te-dial-face" aria-hidden="true">
      <i class="te-dial-well"></i><i class="te-dial-skirt"></i><i class="te-dial-knurl"></i><i class="te-dial-cap"></i>
      <span class="te-dial-index"><i></i></span>
      <svg class="te-dial-scale" width="580" height="528">${dialLabels}</svg>
      ${dialLamps}
    </div>
    <button class="te-dial" data-grid data-role="te-dial" data-act="dial" type="button"></button>${dialKeys}`;
}

/** The dial, its detent scale and the finish of the deck; returns the effort shown on the dial. */
export function paintDial(c: TE, key: ModelKey | undefined) {
  const dial = c.get<HTMLButtonElement>('te-dial');
  dial.disabled = !key?.ladder?.efforts.some(effort => detents.some(([, , tier]) => effort === tier));
  dial.setAttribute('aria-label', c.text('preview'));
  const displayedEffort = (!c.holdingDial ? c.preview : null) ?? key?.base ?? null;
  const detent = detents.findIndex(([, , tier]) => tier === displayedEffort);
  const face = c.root.querySelector<HTMLElement>('.te-dial-face')!;
  face.style.setProperty('--te-detent', (dial.disabled ? 0 : dialAngle(displayedEffort, key?.ladder)) + 'deg');
  c.root.querySelectorAll<SVGTextElement>('[data-role=te-detent]').forEach((label, index) => {
    label.classList.toggle('current', index === detent);
    label.classList.toggle('observed', detents[index][2] === key?.current);
    label.classList.toggle('recommended', detents[index][2] === key?.model.recommended &&
      key.model.efforts.some(level => level.effort === key.model.recommended && level.ability !== null));
  });
  face.querySelectorAll<HTMLElement>('.te-dial-lamp').forEach(lamp => {
    lamp.classList.toggle('observed', detents.some(([label, , tier]) => label === lamp.dataset.level && tier === key?.current));
    // The previewed effort lights white; the orange lamp stays the current effort (D672).
    lamp.classList.toggle('preview', !dial.disabled && displayedEffort !== key?.base && detents.some(([label, , tier]) => label === lamp.dataset.level && tier === displayedEffort));
  });
  c.buttons('te-detent-key').forEach((button, index) => {
    button.disabled = dial.disabled || !key?.ladder?.efforts.includes(detents[index][2]);
    button.setAttribute('aria-pressed', String(index === detent));
    button.dataset.preview = String(index === detent && displayedEffort !== key?.base);
  });
  return displayedEffort;
}

export function paintFinish(c: TE) {
  c.root.dataset.finish = c.appearance.theme === 'day' ? 'silver' : 'black';
  c.root.dataset.contrast = String(!!c.appearance.teContrast || matchMedia('(prefers-contrast: more)').matches);
  document.documentElement.lang = c.appearance.locale;
  c.root.dataset.reduceMotion = String(c.appearance.reduceMotion || (!c.appearance.teMotionOff && c.reduced.matches));
  c.root.dataset.steadyLamp = String(c.appearance.teSteadyLamp === true);
}

export function synchronizeActivityLamps(c: TE) {
  if (!c.active || c.root.dataset.reduceMotion === 'true') return;
  // The page joins the native widget's wall-clock cycle, including after returning from occlusion.
  const now = Date.now(), timeline = document.timeline.currentTime;
  if (typeof timeline !== 'number') return;
  for (const lamp of c.root.querySelectorAll('.te-sub[data-running=true][aria-pressed=false] .te-running-lamp')) {
    for (const animation of lamp.getAnimations()) {
      const duration = animation.effect?.getTiming().duration;
      if (typeof duration === 'number' && duration > 0) animation.startTime = timeline - now % duration;
    }
  }
}

/** Writes a key's content only when it changed. A press held across a repaint ends on the node it began on; replacing the children takes its click away. */
const written = new WeakMap<Element, string>();
/** P2-60 (TE-D26-129): the lever's printed ink is two copies of the labels, one outside the thumb and one clipped to it. */
const rangeInk = () => '<i class="te-range-ink" aria-hidden="true">' + COCKPIT_RANGES.map(() => '<span></span>').join('') + '</i>';

export function writeKey(element: Element, html: string, text = false) {
  const next = (text ? 'text:' : 'html:') + html;
  if (written.get(element) === next) return;
  written.set(element, next);
  if (text) element.textContent = html; else element.innerHTML = html;
}

/** Every key's print goes through here, so the native shell gets what this page shows. */
export function print<T extends TELegend>(c: TE, button: HTMLButtonElement, legend: T): T {
  c.legends.set(button, legend);
  return legend;
}

export function paintNav(c: TE, selected: QuotaRow | undefined, maxPage: number) {
  const close = c.get<HTMLButtonElement>('te-close'), all = c.get<HTMLButtonElement>('te-all');
  const fixed = teFixedKeys[c.appearance.locale];
  writeKey(close, icon(4) + print(c, close, fixed['key-close']).text);
  writeKey(all, print(c, all, fixed['key-all']).text, true);
  // #2501: a managed subscription waiting for consent has no row, and its open review is not All.
  all.setAttribute('aria-pressed', String(!selected && !pendingTools(c).some(tool => c.scope === 'consent:' + tool.id)));
  const pageKey = c.get<HTMLButtonElement>('te-next');
  pageKey.disabled = maxPage === 0;
  writeKey(pageKey, icon(5) + print(c, pageKey, fixed['key-next']).text);
}

export function paintKeys(c: TE, selected: QuotaRow | undefined, detectionList: boolean, visible: QuotaRow[], visiblePending: ReturnType<typeof pendingTools>) {
  // D24 syncRangeSwitch: CSS gives the thumb one pitch per selected stop. D875: it follows the scale the strip shows,
  // also while an edge push has widened it; back to now restores the user's own range.
  c.root.querySelector<HTMLElement>('.te-range')!.style.setProperty('--te-range-index', String(COCKPIT_RANGES.indexOf(c.range)));
  c.buttons('te-range-key').forEach((button, index) => {
    const value = COCKPIT_RANGES[index];
    const label = teRangeNames[c.appearance.locale][value];
    writeKey(button, print(c, button, teFixedKeys[c.appearance.locale][`key-range-${value}`]).text, true);
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(value === c.range));
    for (const ink of c.root.querySelectorAll('.te-range-ink')) ink.children[index].textContent = button.textContent;
  });
  c.subKeys.forEach((button, index) => {
    const row = detectionList ? undefined : visible[index];
    const detectedOnly = detectionList ? visiblePending[index] : undefined;
    const name = row ? c.local(row.row.name) : detectedOnly?.name ?? '';
    button.disabled = !row && !detectedOnly;
    button.dataset.running = String(!!row?.workingUntil);
    button.dataset.exhausted = String(keyExhausted(row));
    button.setAttribute('aria-pressed', String((!!row && row === selected) || c.scope === "consent:" + detectedOnly?.id));
    const number = subscriptionKeyNumber(index);
    button.setAttribute('aria-label', name ? `${number} · ${name}` : String(number));
    const mark = row ? brandID(row) : detectedOnly?.id;
    const { text } = print(c, button, { text: String(number), ...(mark === undefined ? {} : brandLegend(mark, name)),
      ...(mark === undefined || button.dataset.exhausted === 'true' ? { dimmed: true } : {}) });
    writeKey(button, `<b>${text}</b>${mark === undefined ? '' : brand(mark, name)}${button.disabled ? '' : '<i class="te-running-lamp" aria-hidden="true"></i>'}`);
    fitBrands(button);
  });
  const pageKeys = (['key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models'] as const).map(id => teFixedKeys[c.appearance.locale][id]);
  c.buttons('te-page-key').forEach((button, index) => {
    const { text } = print(c, button, pageKeys[index]);
    writeKey(button, icon(index) + text);
    button.setAttribute('aria-pressed', String(index === c.screenPage));
  });
  paintModelKeys(c);
  if (document.fonts?.status === 'loading' && !waitingForFonts.has(c)) {
    waitingForFonts.add(c);
    void document.fonts.ready.then(() => {
      waitingForFonts.delete(c);
      paintModelKeys(c);
    });
  }
}

const waitingForFonts = new WeakSet<TE>();

function paintModelKeys(c: TE) {
  const peers = c.models.map(key => key.model.name);
  const measure = labelCanvas();
  // More is also lit while the selected model is one of those only its list holds, so that the row never goes dark.
  const inMore = c.models.findIndex(entry => entry.model.id === c.modelID) >= 3;
  c.modelButtons.forEach((button, index) => {
    const entry = c.models[index];
    const effort = entry && keyEffort(entry.model, entry.current);
    button.disabled = index === 3 ? c.models.length <= 3 : !entry;
    button.setAttribute('aria-pressed', String(index === 3 ? !!c.more || inMore : !!entry && entry.model.id === c.modelID));
    if (index === 3) {
      if (button.disabled) {
        c.legends.delete(button);
        writeKey(button, '');
      } else {
        const { text, detail } = print<TELegend>(c, button, { text: c.text('more'), detail: '+' + (c.models.length - 3) });
        writeKey(button, `<span class="te-model-window">${text} ${detail}</span>`);
      }
    } else if (entry) {
      const short = entry.unlisted ? entry.model.name : shortModelName(entry.model.name, peers);
      const { modelLeft, modelRight, modelGap, modelSize, modelInheritedTracking, medium, bold,
        modelStarGap, modelStarRadius } = teParams.deckPrint;
      const font = measure ? getComputedStyle(button).getPropertyValue('--te-font') : '';
      if (measure) measure.font = labelFont(medium, modelSize, font);
      // A family and version share the first line when they fit the 50 px key window. Longer names use two lines.
      const fitsKey = (text: string) => !measure || measure.measureText(text.trimEnd()).width <= 50;
      // Keep the first numbered word and its tier together, including hyphenated versions.
      const versioned = entry.unlisted ? null : short.match(/^([^\d]+?)[ -]([^ -]*\d.*)$/);
      const usual = entry.unlisted ? null : short.match(/^(.*)[- ]([A-Za-z][A-Za-z-]*)$/);
      // NativeDeckMount reserves the gap even for an empty tier and draws the star separately.
      const trackedWidth = (text: string) => measure ? measure.measureText(text).width + [...text].length * modelInheritedTracking : 0;
      let room = modelRight - modelLeft - modelGap;
      if (measure && effort) {
        measure.font = labelFont(bold, modelSize, font);
        room -= trackedWidth(effortMark(effort));
        if (effort === entry.model.recommended) room -= modelStarGap + modelStarRadius;
        measure.font = labelFont(medium, modelSize, font);
      }
      const parts = versioned && (!usual || (fitsKey(versioned[1]) && trackedWidth(versioned[2]) <= room)) ? versioned : usual;
      const { text, detail, recommended } = print<TELegend>(c, button, {
        text: parts && measure && measure.measureText(short).width > 50 ? parts[1].trimEnd() + '\n' + parts[2] : short,
        detail: entry.unlisted ? teWhereWords[c.appearance.locale].unlistedModel : effort ? effortMark(effort) : '',
        ...(effort && effort === entry.model.recommended ? { recommended: true } : {}),
      });
      const [name, rest = ''] = text!.split('\n');
      writeKey(button, `<span class="te-model-window"><span>${html(name)}</span>
        <span class="te-model-bottom"><span>${html(rest)}</span><b>${recommended ? '<i class="star">★</i>' : ''}${html(detail ?? '')}</b></span></span>`);
    } else {
      c.legends.delete(button);
      writeKey(button, '');
    }
    // A blank key prints nothing, so its name and its disabled reason live in the accessibility metadata only:
    // aria-label names it and the title (also the tooltip, as More has always had) gives the reason.
    if (button.disabled) {
      button.setAttribute('aria-label', index === 3 ? c.text('moreModels') : `${tePageNames[c.appearance.locale][3]} ${index + 1}`);
      button.title = lockedKeyReason(c, button);
    } else {
      if (index !== 3 && entry) {
        // The name replaces the printed content for a screen reader, so it also says the effort and the ★ the key prints.
        const { detail, recommended } = c.legends.get(button)!;
        const words = teModelWords[c.appearance.locale];
        const tier = words.knobHint.tiers[detents.findIndex(([mark]) => mark === detail)];
        const published = !entry.unlisted && entry.model.efforts.some(level => level.effort === effort);
        button.setAttribute('aria-label', [
          entry.model.name + (entry.unlisted ? teWhereWords[c.appearance.locale].unlistedModel : ''),
          tier ?? (published ? detail : ''),
          recommended ? words.recommendedDisplay : '',
        ].filter(Boolean).join(' · '));
      } else button.removeAttribute('aria-label');
      button.title = index === 3 ? c.text('moreModels') : entry?.model.name ?? '';
    }
  });
}

export function canPlayRefill(c: TE) {
  return c.active && !c.tapeOffset && !c.preview && !c.holdingDial && !launchShown(c) &&
    c.root.dataset.reduceMotion !== 'true' && c.root.dataset.tourStep === undefined;
}

export function showFull(c: TE, subscription: string) {
  if (c.refill) return;
  const dot = c.get('te-dot');
  dot.setAttribute('aria-label', '100 FULL');
  delete dot.dataset.caption;
  dot.innerHTML = fullMatrix(subscription);
  const name = dot.querySelector<SVGTextElement>('text.name')!;
  // The effort display's rule: a name of up to 72 pt is condensed into the 58 pt, only a longer one is shortened.
  const width = name.getComputedTextLength();
  if (width > 72) {
    name.textContent = fitName(subscription, '', text => {
      name.textContent = text;
      return name.getComputedTextLength() <= 58;
    });
  } else if (width > 58) {
    name.setAttribute('textLength', '58');
    name.setAttribute('lengthAdjust', 'spacingAndGlyphs');
  }
  const timer = after(c, dot, 1000, () => {
    c.refill = undefined;
    c.refresh();
  });
  c.refill = { scope: c.scope, timer };
}

export function paintDot(c: TE, key: ModelKey | undefined, displayedEffort: string | null) {
  const dot = c.get('te-dot');
  const showingPreview = !!c.preview && !c.holdingDial;
  if (c.refill) {
    if (c.refill.scope === c.scope && canPlayRefill(c)) return showingPreview;
    c.refill.timer.cancel();
    c.refill = undefined;
  }
  if (paintLaunchDisplay(c, dot)) return showingPreview;
  const words = teModelWords[c.appearance.locale];
  const effort = showingPreview ? displayedEffort : key ? keyEffort(key.model, key.current) : null;
  const recommended = !!effort && effort === key?.model.recommended && !key?.current;
  const recommendedBase = !!key?.base && !key.current && key.base === key.model.recommended;
  const caption = showingPreview ? words.previewDisplay : key ?
    (key.unlisted ? key.model.name : shortModelName(key.model.name, c.models.map(entry => entry.model.name))) : words.emptyModelDisplay;
  const baseCaption = showingPreview && key?.base && (recommendedBase || key.current) ?
    `${recommendedBase ? words.recommendedNote : words.currentDisplay} ${effortMark(key.base)}` : '';
  const marker = key?.unlisted ? teWhereWords[c.appearance.locale].unlistedModel : '';
  const label = key ? `${showingPreview ? teCommonWords[c.appearance.locale].previewBadge : ''}${key.model.name}${marker} ${
    recommended && !showingPreview ? words.recommended : ''}${effort ? effortMark(effort) : ''}`.trimEnd() : words.emptyModelDisplay;
  const accessibleLabel = baseCaption ? `${label} · ${recommendedBase ? words.recommended + effortMark(key.base) : baseCaption}` : label;
  const labelChanged = dot.getAttribute('aria-label') !== accessibleLabel;
  if (c.readingIndicator) {
    if (!dot.querySelector('.te-reading-progress')) {
      dot.removeAttribute('aria-label');
      delete dot.dataset.caption;
      dot.innerHTML = '<span class="te-reading-progress" aria-hidden="true"><i></i><i></i><i></i></span>';
    }
  } else if (labelChanged || dot.dataset.caption !== caption) {
    if (labelChanged) dot.setAttribute('aria-label', accessibleLabel);
    dot.dataset.caption = caption;
    dot.innerHTML = dotMatrix(key, effort, showingPreview, caption, key?.current ? baseCaption : '', marker.trim());
  }
  // D691: the dot matrix prints the full name when it fits, and the short name otherwise. A short name a little too long
  // is condensed, as "Recommended" is; a much longer one ends in "…". The glass never cuts it.
  const name = dot.querySelector<SVGTextElement>('text.name');
  if (key && !showingPreview && name) {
    const fits = (text: string, width = 58) => {
      name.removeAttribute('textLength');
      name.textContent = text;
      return name.getComputedTextLength() <= width;
    };
    if ((key.unlisted || !fits(key.model.name)) && !fits(caption)) {
      if (fits(caption, 72)) {
        name.setAttribute('textLength', '58');
        name.setAttribute('lengthAdjust', 'spacingAndGlyphs');
      } else if (key.unlisted) {
        name.textContent = fitName(caption, '', fits, false);
      } else {
        // "DeepSeek V4 Pro" shortens its family, so the version and tier after it stay.
        const tail = caption.match(/ [A-Za-z]{0,2}\d+(?:\.\d+)*(?: [A-Za-z]+)*$/)?.[0] ?? '';
        const short = fitName(caption.slice(0, caption.length - tail.length), tail, fits);
        name.textContent = fits(short) ? short : fitName(caption, '', fits);
      }
    }
  }
  return showingPreview;
}
