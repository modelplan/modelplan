// SPDX-License-Identifier: MIT
import { escapeHTML } from './tape.js';
import type { ModelKey } from './quota.js';

// D24.2 small display (spec 1.2): 68 x 80, three 5 x 7 dot glyphs at a 3.6 pitch, the ★ glyph orange,
// a five-step ladder at the bottom; a preview inverts the display and marks the current step in orange.
const glyphs: Readonly<Record<string, readonly string[]>> = {
  '1': ['..#..', '.##..', '..#..', '..#..', '..#..', '..#..', '.###.'],
  '0': ['.###.', '#...#', '#..##', '#.#.#', '##..#', '#...#', '.###.'],
  '★': ['..#..', '..#..', '#####', '.###.', '.###.', '##.##', '#...#'],
  L: ['#....', '#....', '#....', '#....', '#....', '#....', '#####'],
  M: ['#...#', '##.##', '#.#.#', '#.#.#', '#...#', '#...#', '#...#'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  '—': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
};
const blank = Array(7).fill('.....') as readonly string[];
const pitch = 3.6, left = 5.2, top = 21;
const knownMarks: ReadonlyMap<string, string> = new Map([['low', 'L'], ['medium', 'M'], ['high', 'H'], ['xhigh', 'XH'], ['max', 'MAX']]);
// #2119: tiers without a knob detent have fixed short forms of at most four characters, so none reads as a cut-off id.
const shortMarks: ReadonlyMap<string, string> = new Map([['minimal', 'MIN'], ['none', 'NONE'], ['non-reasoning', 'NR'],
  ['non-reasoning-high', 'NR'], ['reasoning', 'R'], ['observed', 'OBS'], ['ultra', 'ULT']]);
export const effortMark = (effort?: string | null) => !effort ? '—' :
  knownMarks.get(effort) ?? shortMarks.get(effort) ?? [...effort.split(/[-_]/)[0].toUpperCase()].slice(0, 4).join('');

export function dotMatrix(entry: ModelKey | undefined, effort: string | null, preview: boolean, caption: string, baseCaption: string, marker = '') {
  const levels = entry?.model.efforts ?? [];
  const star = levels.find(level => level.effort === entry?.model.recommended && level.ability !== null)?.effort;
  const mark = effortMark(effort), recommended = effort !== null && effort === star;
  const count = levels.findIndex(level => level.effort === effort) + 1;
  const current = levels.findIndex(level => level.effort === entry?.current);
  // No model yet (first run, nothing readable): the display stays dark, as in the prototype.
  const unknown = !!effort && !knownMarks.has(effort);
  const letters = entry && effort && !unknown ? [...mark] : [];
  const shown = (recommended && letters.length < 3 ? ['★', ...letters] : letters).concat([' ', ' ', ' ']).slice(0, 3);
  const cells = drawGlyphs(shown);
  const starMark = star ? effortMark(star) : '';
  const right = !starMark ? '' : recommended ? '<tspan class="star">★</tspan>' : `<tspan class="star">★</tspan>${escapeHTML(starMark)}`;
  const ladder = Array.from({ length: 5 }, (_, index) => {
    const x = +(5.8 + index * 11.6).toFixed(1);
    return (index < count ? `<rect x="${x}" y="62" width="10" height="5" class="on"/>` :
      `<rect x="${x + .4}" y="62.4" width="9.2" height="4.2" class="slot"/>`) +
      (preview && index === current ? `<rect x="${x}" y="70" width="10" height="2" class="cur"/>` : '');
  }).join('');
  return `<svg viewBox="0 0 68 80" aria-hidden="true"${preview ? ' class="preview"' : ''}>
    <rect class="bg" width="68" height="80"/>
    <text class="name${entry ? '' : ' note'}" x="5" y="13"${caption === 'Recommended' ? ' textLength="58" lengthAdjust="spacingAndGlyphs"' : ''}>${escapeHTML(caption)}</text>
    ${baseCaption ? `<text class="name note" x="63" y="13" text-anchor="end"${[...effortMark(entry?.base)].length >= 3 ?
      ' textLength="36" lengthAdjust="spacingAndGlyphs"' : ''}>${escapeHTML(baseCaption)}</text>` : ''}${unknown ? `<text class="name" x="34" y="44" text-anchor="middle">${escapeHTML(mark)}</text>` : cells}
    ${right ? `<text class="name" x="63" y="56" text-anchor="end">${right}</text>` : ''}
    ${marker ? `<text class="name note" x="63" y="56" text-anchor="end">${escapeHTML(marker)}</text>` : ''}${ladder}
  </svg>`;
}

function drawGlyphs(shown: string[]) {
  return shown.map((letter, cell) => {
    const rows = glyphs[letter] ?? blank;
    let dots = '';
    for (let row = 0; row < 7; row++) for (let column = 0; column <= (cell < 2 ? 5 : 4); column++) {
      const lit = column < 5 && rows[row][column] === '#';
      dots += `<circle cx="${(left + (cell * 6 + column) * pitch).toFixed(2)}" cy="${(top + row * pitch).toFixed(2)}" r="${lit ? 1.33 : .86}"
        class="${lit ? letter === '★' ? 'star' : 'on' : 'off'}"/>`;
    }
    return dots;
  }).join('');
}

export function fullMatrix(subscription: string) {
  return `<svg viewBox="0 0 68 80" aria-hidden="true">
    <rect class="bg" width="68" height="80"/>
    <text class="name" x="5" y="13">${escapeHTML(subscription)}</text>
    ${drawGlyphs(['1', '0', '0'])}
    <text x="5" y="56" font-family="monospace">FULL</text>
  </svg>`;
}
