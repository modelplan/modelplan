// SPDX-License-Identifier: MIT
import { modelNameWords } from './strings/model-name.js';

/** The producer has already sanitised modelDisplay; enforce the display boundary on older or malformed replies too. */
export function modelName(published: string | undefined, raw: unknown, locale = 'en') {
  const words = modelNameWords[locale === 'en' ? 'en' : 'zh'];
  if (published) return { name: published, label: published, unlisted: false, unknown: false };
  const name = typeof raw === 'string' ? raw.trim().replace(/ {2,}/g, ' ') : '';
  if (name.length <= 48 && /^[A-Za-z0-9][A-Za-z0-9 .()-]*$/.test(name) &&
      !/(^|[-_./ ])(sk|key|token|secret|pk)([-_./ ]|$)/i.test(name) && !/^unknown$/i.test(name)) {
    return { name, label: name + ' · ' + words.unlisted, unlisted: true, unknown: false };
  }
  return { name: words.unknown, label: words.unknown, unlisted: false, unknown: true };
}
