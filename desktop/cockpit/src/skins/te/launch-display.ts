// SPDX-License-Identifier: MIT
import type { HardwareKnobFace, HardwareLaunchDisplayState } from '../../../generated/hardware.js';
import { teLaunchWords } from '../../strings/te/launch.js';
import type { TE } from './state.js';
import { inputOwner } from './input.js';
import { escapeHTML } from './label.js';

// #4273: the native knob rises as the launch button over the 3D view. The shell owns the change and its clock and says what
// the small display shows; this file asks for the face and draws the display on the 17 x 14 dots of the ordinary one.
type Shown = Exclude<HardwareLaunchDisplayState, 'normal'>;

const arrow = ['    ##', '    ##', '    ##', ' ## ## ##', '  ######', '   ####', '    ##', '', '', '  rrrrrr', ' rrrrrrrr', ' rrrrrrrr', '', '----------'];
const patterns: Readonly<Record<Shown, readonly string[]>> = {
  preparing: [],
  waiting: arrow,
  skip: arrow,
  back: arrow,
  three: ['  ######', '  ######', '##      ##', '##      ##', '        ##', '        ##', '    ####', '    ####', '        ##', '        ##', '##      ##', '##      ##', '  ######', '  ######'],
  two: ['  ######', '  ######', '##      ##', '##      ##', '        ##', '        ##', '      ##', '      ##', '    ##', '    ##', '  ##', '  ##', '##########', '##########'],
  one: ['    ##', '    ##', '  ####', '  ####', ...Array<string>(8).fill('    ##'), '  ######', '  ######'],
};
const seconds = { three: 3, two: 2, one: 1 } as const;
const inks: Readonly<Record<string, string>> = { '#': 'on', r: 'star', '-': 'note' };

export function launchDisplay(state: Shown, locale: keyof typeof teLaunchWords) {
  const words = teLaunchWords[locale];
  const [text, label] = state === 'three' || state === 'two' || state === 'one' ?
    [words.counting, words.label.counting(seconds[state])] : [words[state], words.label[state]];
  let dots = '';
  for (let row = 0; row < 14; row++) for (let column = 0; column < 17; column++) {
    const ink = inks[patterns[state][row]?.[column] ?? ''];
    dots += `<circle cx="${(5.2 + column * 3.6).toFixed(2)}" cy="${(21 + row * 3.6).toFixed(2)}" r="${ink ? 1.33 : .86}" class="${ink ?? 'off'}"/>`;
  }
  return { label, html: `<svg viewBox="0 0 68 80" aria-hidden="true"><rect class="bg" width="68" height="80"/>
    <text class="name${state === 'preparing' ? ' note' : ''}" x="5" y="13">${escapeHTML(text)}</text>${dots}</svg>` };
}

// #4126: let WebKit rasterize the same localized SVGs as the live display. Resolve the Deck's
// colours and font on a hidden sibling, then remove it before any image loads or the next paint.
async function flightDisplays() {
  const deck = document.querySelector('.te-deck[data-hardware=native]');
  if (!deck) throw new Error('No native Deck');
  const locale = document.documentElement.lang === 'zh-CN' ? 'zh-CN' : 'en';
  const dot = document.createElement('output');
  dot.className = 'te-dot';
  dot.style.visibility = 'hidden';
  const sources = new Map<string, string>();
  const serializer = new XMLSerializer();
  deck.append(dot);
  try {
    for (const state of ['waiting', 'three', 'two', 'one', 'skip', 'back'] as const) {
      dot.innerHTML = launchDisplay(state, locale).html;
      const svg = dot.querySelector('svg')!;
      const { width, height } = svg.viewBox.baseVal;
      svg.setAttribute('width', String(width * 2));
      svg.setAttribute('height', String(height * 2));
      for (const part of svg.querySelectorAll<SVGElement>('rect, text, circle')) {
        const style = getComputedStyle(part);
        part.style.fill = style.fill;
        if (part.tagName === 'text') part.style.font = style.font;
      }
      sources.set(state, 'data:image/svg+xml,' + encodeURIComponent(serializer.serializeToString(svg)));
    }
  } finally {
    dot.remove();
  }
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d')!;
  const result: Record<string, string> = {};
  for (const [state, source] of sources) {
    const image = new Image();
    image.src = source;
    await image.decode();
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    context.drawImage(image, 0, 0);
    result[state] = canvas.toDataURL();
  }
  return result;
}

if (typeof window !== 'undefined') Object.assign(window, { flightDisplays });

const shown = new WeakMap<TE, Shown>();

/** True when the value changed; the caller repaints. */
export function setLaunchDisplay(c: TE, state: HardwareLaunchDisplayState) {
  if ((shown.get(c) ?? 'normal') === state) return false;
  if (state === 'normal') shown.delete(c);
  else shown.set(c, state);
  return true;
}

/** The button's face is on the shell: there is no knob to turn. */
export const launchShown = (c: TE) => shown.has(c);

/** Draws the launch button's display in place of the ordinary one. False: the ordinary one is due. */
export function paintLaunchDisplay(c: TE, dot: HTMLElement) {
  const state = shown.get(c);
  if (!state) return false;
  const caption = `launch ${state} ${c.appearance.locale}`;
  if (dot.dataset.caption !== caption) {
    const { label, html } = launchDisplay(state, c.appearance.locale);
    dot.setAttribute('aria-label', label);
    dot.dataset.caption = caption;
    dot.innerHTML = html;
  }
  return true;
}

/** The face the page asks for: the button only while a 3D view with something to launch is on the glass, and nothing over
 *  it (Alerts, the keyboard help, the tour) locks the part. */
export const knobFace = (c: TE): HardwareKnobFace =>
  !inputOwner(c) && c.screenPage === 3 && c.pages.models.wireframe && c.top.querySelector('svg[data-role="te-effort-map"][data-view="wireframe"]') ? 'button' : 'knob';
