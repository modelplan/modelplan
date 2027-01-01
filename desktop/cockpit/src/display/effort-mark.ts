// SPDX-License-Identifier: MIT
export const knownMarks: ReadonlyMap<string, string> = new Map([['low', 'L'], ['medium', 'M'], ['high', 'H'], ['xhigh', 'XH'], ['max', 'MAX']]);
// #2119: tiers without a knob detent have fixed short forms of at most four characters, so none reads as a cut-off id.
const shortMarks: ReadonlyMap<string, string> = new Map([['minimal', 'MIN'], ['none', 'NONE'], ['non-reasoning', 'NR'],
  ['non-reasoning-high', 'NR'], ['reasoning', 'R'], ['observed', 'OBS'], ['ultra', 'ULT']]);
export const effortMark = (effort?: string | null) => !effort ? '—' :
  knownMarks.get(effort) ?? shortMarks.get(effort) ?? [...effort.split(/[-_]/)[0].toUpperCase()].slice(0, 4).join('');
