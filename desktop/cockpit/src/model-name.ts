// SPDX-License-Identifier: MIT
import { modelNameWords } from './strings/model-name.js';

/** The producer has already sanitised modelDisplay; enforce the display boundary on older or malformed replies too. */
export function modelName(published: string | undefined, raw: unknown, locale = 'en', peers: readonly string[] = []) {
  const words = modelNameWords[locale === 'en' ? 'en' : 'zh'];
  // A trailing snapshot date can be omitted only when the remaining name is unique in this view.
  const withoutDate = (name: string) => name.replace(/^(.*\d.*?) (?:\(\d{4}\)|\d{4}|\d{4}-\d{2}-\d{2})$/, '$1');
  const short = (name: string) => {
    const base = withoutDate(name);
    const distinct = peers.some(peer => peer !== name && withoutDate(peer) === base);
    const display = distinct ? name : base;
    return display
      .replace(/^GPT-(\d+(?:\.\d+)*) (Terra|Sol|Luna|Astra)(?= |$)/, '$2 $1')
      .replace(/^Claude ((?:Opus|Sonnet|Haiku|Fable) \d+(?:\.\d+)*)(?= |$)/, '$1')
      .replace(/^Gemini (\d+(?:\.\d+)*) (Hydrogen)(?= |$)/, '$2 $1');
  };
  if (published) {
    const display = short(published);
    return { name: published, label: published, short: display, shortLabel: display, unlisted: false, unknown: false };
  }
  const name = typeof raw === 'string' ? raw.trim().replace(/ {2,}/g, ' ') : '';
  if (name.length <= 48 && /^[A-Za-z0-9][A-Za-z0-9 .()-]*$/.test(name) &&
      !/(^|[-_./ ])(sk|key|token|secret|pk)([-_./ ]|$)/i.test(name) && !/^unknown$/i.test(name)) {
    const display = short(name);
    return { name, label: name + ' · ' + words.unlisted, short: display, shortLabel: display + ' · ' + words.unlisted, unlisted: true, unknown: false };
  }
  return { name: words.unknown, label: words.unknown, short: words.unknown, shortLabel: words.unknown, unlisted: false, unknown: true };
}
