// SPDX-License-Identifier: MIT

// #2093: keep versions and size words, and keep dates that disambiguate the view.
const genericFamily = /^(?:mini|nano|pro|flash|lite|ultra|max|turbo|small|medium|large)$/i;
const snapshot = /(?: \(\d{4}\)| \d{4})$/;

function withoutDate(name) {
  const stem = name.replace(snapshot, '');
  // A bare four-digit model version is not a snapshot date.
  return /\d/.test(stem) ? stem : name;
}

export function shortModelName(name, peers) {
  // A surface without the surrounding names cannot tell whether the snapshot is needed.
  const stem = peers ? withoutDate(name) : name;
  const peersShareStem = peers?.some(other => other !== name && withoutDate(other) === stem);
  const base = peersShareStem ? name : stem;
  const reordered = /^(?:GPT-|Gemini )(\d+(?:\.\d+)?) ([A-Za-z]+)(.*)$/.exec(base);
  if (reordered && !genericFamily.test(reordered[2])) return `${reordered[2]} ${reordered[1]}${reordered[3]}`;
  const claude = /^Claude ([A-Za-z]+) \d/.exec(base);
  if (claude && !genericFamily.test(claude[1])) return base.slice('Claude '.length);
  return base === 'GPT Astra' ? 'Astra' : base;
}

export function observedModelName(published, display) {
  if (published) return { kind: 'published', name: published };
  const name = display?.replace(/[^A-Za-z0-9 .()_-]/g, '').slice(0, 48).trim();
  return name && name.toLowerCase() !== 'unknown' ?
    { kind: 'unlisted', name } : { kind: 'unknown', name: '' };
}

// Callers supply the efforts eligible for their surface (e.g. positive cost for a log plot).
export function displayEffort(efforts, recommended) {
  const scored = efforts.filter(level => Number.isFinite(level.ability) && Number.isFinite(level.cost));
  const star = scored.find(level => level.star || level.effort === recommended);
  const effort = star ?? scored.reduce((best, level) => !best || level.ability > best.ability ||
    (level.ability === best.ability && level.cost < best.cost) ? level : best, null);
  return { effort, isStar: star !== undefined };
}

// D637 answer 4, both skins: a tentative (provisional) effort is drawn, but never compared across models.
export function comparableAcrossModels(effort) {
  return effort?.provisional !== true;
}

export function keyEffort(model, current) {
  return current ?? (model.efforts.some(level => level.effort === model.recommended) ? model.recommended : null);
}
