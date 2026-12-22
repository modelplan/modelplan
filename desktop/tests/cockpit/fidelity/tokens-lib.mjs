// SPDX-License-Identifier: MIT
// Design tokens of the TE skin (D815): measure the same named parts on the prototype and on the skin, store the prototype's values in
// desktop/shared/te/params/params.json (the parameter table, P2-11) and compare the skin against them. Boxes, colours, radii, shadows and the press/release
// durations and curves come from computed styles; thresholds and timings that live in code come from named source patterns that fail
// loudly when the pattern is missing (a silent miss would turn a drifted token into a green test).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { STYLE_PROPS, diffBox, diffStyles } from '../../../cockpit/tools/te-proto-diff-lib.mjs';
import { PARTS, SNAPSHOT, cockpit } from './harness.mjs';

export const TOKENS_FILE = resolve(cockpit, '../shared/te/params/params.json');
export const EXTRA_PROPS = ['transform', 'transitionMs', 'transitionEasing'];
export const PROPS = [...STYLE_PROPS, ...EXTRA_PROPS];
const KEY = id => id.startsWith('key-') || id === 'knob';

/** In-page: boxes and computed styles of one part at rest and (keys) pressed. press: 'pr7' class on the prototype, data-down on the skin. */
export const MEASURE = ({ root, spec, region, props, kind, key }) => {
  const r = document.querySelector(root);
  const rr = r.getBoundingClientRect();
  const read = el => {
    for (const a of document.getAnimations()) { try { if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish(); } catch {} }
    const cs = getComputedStyle(el), out = Object.fromEntries(props.filter(p => !['transitionMs', 'transitionEasing'].includes(p)).map(p => [p, cs[p]]));
    const ms = cs.transitionDuration.split(',').map(s => s.trim()).map(s => s.endsWith('ms') ? parseFloat(s) : parseFloat(s) * 1000);
    out.transitionMs = String(Math.max(0, ...ms.filter(Number.isFinite)));
    out.transitionEasing = cs.transitionTimingFunction.split(/,(?![^(]*\))/)[0].trim();
    return out;
  };
  if (region) return { box: { x: region[0], y: region[1], w: region[2], h: region[3] }, style: null };
  const el = [...r.querySelectorAll(spec.sel)][spec.nth || 0];
  if (!el) return null;
  const b = el.getBoundingClientRect();
  const out = { box: { x: b.x - rr.x, y: b.y - rr.y, w: b.width, h: b.height }, style: read(el) };
  if (key) {
    if (kind === 'proto') el.classList.add('pr7'); else el.dataset.down = 'true';
    out.pressed = read(el);
    if (kind === 'proto') el.classList.remove('pr7'); else el.dataset.down = 'false';
    for (const a of document.getAnimations()) { try { if (Number.isFinite(a.effect?.getComputedTiming().endTime)) a.finish(); } catch {} }
  }
  return out;
};
const round = o => o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 100) / 100 : v]));

/** Every mapped part of the default quota state on one side. */
export async function measureParts(side) {
  const out = {};
  for (const part of PARTS.parts) {
    if (!(part.states === '*' || part.states.includes('quota-4plans'))) continue;
    const spec = side.kind === 'proto' ? part.proto : part.impl;
    const m = await side.page.evaluate(MEASURE, { root: side.root, spec, region: spec.region ?? null, props: PROPS, kind: side.kind, key: KEY(part.id) });
    if (!m) { out[part.id] = null; continue; }
    out[part.id] = { box: round(m.box), ...(m.style ? { style: m.style } : {}), ...(m.pressed ? { pressed: m.pressed } : {}) };
  }
  return out;
}

// ---- thresholds and timings in code ----
const SKIN_DIR = resolve(cockpit, 'src/skins/te');
// A skin spec with `param` names the knobAddendum value the code reads: the pattern proves the code still reads it, the table gives the number.
export const CONSTANTS = [
  { id: 'key.press-hold-min-ms', note: 'a key stays down at least this long after the press',
    proto: { rx: /Math\.max\(0,(\d+)\*MO\(\)-\(performance\.now\(\)-t0\)\)/ }, skin: { file: 'input.ts', rx: /Math\.max\(0, (\d+) - \(performance\.now\(\) - press\.start\)\)/ } },
  { id: 'knob.px-per-detent', note: 'drag distance (up or right) for one detent',
    proto: { rx: /var drag=null,PX=(\d+)/ }, skin: { file: 'input.ts', rx: /knob\.detentDeg \/ knob\.centreDragPtPerDetent/, param: 'centreDragPtPerDetent' } },
  { id: 'knob.drag-start-px', note: 'movement below this is a click, not a drag',
    proto: { rx: /if\(!drag\.moved&&Math\.hypot\(dx,dy\)>(\d+)\)/ }, skin: { file: 'input.ts', rx: /< knob\.dragStartPt\) return/, param: 'dragStartPt' } },
  { id: 'knob.hold-compare-ms', note: 'holding the knob still this long shows the current effort',
    proto: { rx: /_d\.abT=setTimeout\([\s\S]{0,260}?\},(\d+)\)\}\}\)/ }, skin: { file: 'input.ts', rx: /after\(c, dial, knob\.abHoldMs,/, param: 'abHoldMs' } },
  { id: 'knob.centre-press-radius-px', note: 'a click inside this radius of the cap centre returns to the current effort',
    proto: { rx: /Math\.hypot\(ox,oy\)<(\d+)\)\{knobPress/ }, skin: { file: 'input.ts', rx: /<= knob\.grabOuterPt\) c\.act\('dial'\)/, param: 'grabOuterPt' } },
  { id: 'knob.detent-hysteresis', note: 'how far past a detent boundary (in detents) the drag must go before the preview changes; 0.5 means plain rounding',
    proto: { rx: /Math\.abs\(raw-cur\)>=(\.\d+)/, number: true }, skin: { file: 'input.ts', rx: /knob\.changeAtDetents \*/, param: 'changeAtDetents' } },
  { id: 'time-slider.return-ms', note: 'the dragged time snaps back to now after this long',
    proto: { rx: /S\.tapeT=setTimeout\(function\(\)\{if\(S\.tape\)tapeRelease\(\)\},(\d+)\)/ }, skin: { file: 'tape-input.ts', rx: /\bRETURN = ([\d_]+);/ } },
  { id: 'time-slider.unit-hours', note: 'detent size in hours for today, 7d, 30d',
    proto: { rx: /function tapeUnit\(\)\{return \{d:(\d+),w:(\d+),mo:(\d+)\}/, join: true }, skin: { file: 'tape.ts', rx: /tapeStep = \(range: CockpitRange\) => range === 'today' \? HOUR : range === '7d' \? 3 \* HOUR : DAY/, value: '1,3,24' } },
  { id: 'time-slider.drag-snaps-to-unit', note: 'a pointer drag lands on whole detents',
    proto: { test: /function tapeFromX\(x\)\{[^}]*Math\.round\(h\/u\)\*u/ }, skin: { file: 'tape-input.ts', rx: /c\.tapeOffset = held\.snapped \?\? held\.rawOffset;/, value: false } },
];
const read = (side, spec, src) => {
  const m = spec.rx ? src.match(spec.rx) : null;
  if (spec.test) return spec.test.test(src);
  if (!m) throw new Error(side + ' pattern for a design constant not found: ' + spec.rx + ' (the source changed shape: update tokens-lib.mjs)');
  if ('value' in spec) return spec.value;
  if (spec.param) return spec.param; // readConstants looks the number up
  if (spec.join) return m.slice(1).join(',');
  return Number(m[1].replaceAll('_', ''));
};
export function readConstants({ proto = true } = {}) {
  const psrc = proto ? readFileSync(SNAPSHOT, 'utf8') : '';
  const files = {};
  const out = {};
  const { values } = JSON.parse(readFileSync(TOKENS_FILE, 'utf8')).knobAddendum;
  for (const c of CONSTANTS) {
    const f = (files[c.skin.file] ??= readFileSync(resolve(SKIN_DIR, c.skin.file), 'utf8'));
    const skin = read('skin', c.skin, f);
    out[c.id] = { note: c.note, ...(proto ? { proto: read('prototype', c.proto, psrc) } : {}), skin: c.skin.param ? values[c.skin.param] : skin };
  }
  return out;
}

export const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
export const loadTokens = () => JSON.parse(readFileSync(TOKENS_FILE, 'utf8'));

// A border or outline colour that is never painted (zero width or no style) only echoes the text colour: comparing it double-counts one difference.
const visibleProps = want => PROPS.filter(p => !(p === 'borderTopColor' && want.borderTopWidth === '0px') && !(p === 'borderBottomColor' && want.borderBottomWidth === '0px') &&
  !(p === 'outlineColor' && (want.outlineWidth === '0px' || want.outlineStyle === 'none')));

/** Differences of the skin against the stored tokens: [{ theme, part, kind, prop, proto, impl }]. skin = { theme: measureParts(...) }. */
export function compareToTokens(tokens, skin, constants) {
  const out = [];
  for (const [theme, parts] of Object.entries(tokens.themes)) {
    for (const [part, want] of Object.entries(parts)) {
      const got = skin[theme]?.[part];
      if (!got) { out.push({ theme, part, kind: 'missing', prop: '-', proto: 'present', impl: 'not found' }); continue; }
      for (const d of diffBox(want.box, got.box)) out.push({ theme, part, kind: 'box', ...d });
      if (want.style) for (const d of diffStyles(want.style, got.style, visibleProps(want.style))) out.push({ theme, part, kind: 'style', ...d });
      if (want.pressed) for (const d of diffStyles(want.pressed, got.pressed ?? {}, visibleProps(want.pressed))) out.push({ theme, part, kind: 'pressed', ...d });
    }
  }
  for (const [id, c] of Object.entries(tokens.constants)) {
    const got = constants[id]?.skin;
    if (String(c.proto) !== String(got)) out.push({ theme: '-', part: id, kind: 'constant', prop: c.note, proto: c.proto, impl: got });
  }
  return out;
}
