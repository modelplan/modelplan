// SPDX-License-Identifier: MIT
import { escapeHTML } from './tape.js';
import type { ModelKey } from './quota.js';

const glyphs: Readonly<Record<string, string>> = {
  L:'100100100100111', M:'101111111101101', H:'101101111101101', X:'101101010101101',
  A:'010101111101101', '★':'010111010101000', '—':'000000111000000',
};
export const effortMark = (effort?: string | null) =>
  ({ low: 'L', medium: 'M', high: 'H', xhigh: 'XH', max: 'MAX' })[effort ?? ''] ?? '—';

export function dotMatrix(entry: ModelKey | undefined, effort: string | null, preview: boolean, previewLabel: string) {
  const mark = effortMark(effort), recommended = effort !== null && effort === entry?.model.recommended;
  const count = (entry?.model.efforts.findIndex(level => level.effort === effort) ?? -1) + 1;
  const cells = [...mark.padEnd(3) + (recommended ? '★' : ' ')].flatMap((letter, cell) =>
    [...glyphs[letter] ?? '0'.repeat(15)].map((lit, index) =>
      `<circle cx="${10 + cell * 14 + (index % 3) * 3}" cy="${26 + Math.floor(index / 3) * 3}" r=".85"
        class="${lit === '0' ? 'off' : letter === '★' ? 'star' : 'on'}"/>`)).join('');
  const ladder = Array.from({ length: 5 }, (_, index) => `<rect x="${8 + index * 11}" y="65" width="8" height="3"
    class="${index < count ? 'on' : 'off'}"/>`).join('');
  return `<svg viewBox="0 0 68 76" aria-hidden="true">
    <text x="34" y="13" text-anchor="middle">${escapeHTML(entry?.model.name ?? '—')}</text>${cells}${ladder}
    ${preview ? `<rect x="8" y="46" width="52" height="14" class="on"/><text x="34" y="56" text-anchor="middle" class="inverse">${escapeHTML(previewLabel)}</text>` : ''}
  </svg>`;
}
