// SPDX-License-Identifier: MIT
import { sentence } from '../../generated/catalogue.js';
import { displayMessages, type WireCockpitData, type WireDisplayMessage, type WireText } from '../../generated/wire.js';

export type MessageRef = WireDisplayMessage;

/** Replace the catalog's slots once. A display name may itself contain braces or dollar signs. */
export function resolveMessage({ key, args }: MessageRef): WireText | undefined {
  const messages: Partial<Record<MessageRef['key'], WireText>> = displayMessages;
  const template = Object.hasOwn(messages, key) ? messages[key] : undefined;
  if (!template) return;
  let complete = true;
  const format = (locale: keyof WireText) => template[locale].replace(/\{(tools|action)\}/g, (_, name: keyof MessageRef['args']) => {
    const label = args[name];
    if (!label) complete = false;
    return label?.[locale] ?? '';
  });
  const text = { en: format('en'), zh: format('zh') };
  return complete ? text : undefined;
}

/** During rollout a newer engine can change the wording before the bundled catalog catches up. */
export function summaryText(data: WireCockpitData): WireText {
  const fallback = data.projection.rowsSummary.text;
  const text = data.summaryMessage && resolveMessage(data.summaryMessage);
  return text && text.en === fallback.en && text.zh === fallback.zh ? text : fallback;
}

/** The summary by its key, in the requested locale. Undefined when the text catalogue does not hold that key: an older
 *  engine sent none, or a newer one sent a key this build does not know. The caller then shows `summaryText`. */
export function summarySentence(data: WireCockpitData, locale: string): string | undefined {
  if (data.summaryMessage?.key === 'summary.readersOff') return sentence(locale, 'summary.readersOff');
  return undefined;
}
