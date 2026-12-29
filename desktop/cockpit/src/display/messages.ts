// SPDX-License-Identifier: MIT
import { displayMessages, type WireCockpitData, type WireDisplayMessage, type WireText } from '../../generated/wire.js';

export type MessageRef = WireDisplayMessage;

/** Replace the catalog's slots once. A display name may itself contain braces or dollar signs. */
export function resolveMessage({ key, args }: MessageRef): WireText | undefined {
  const template = displayMessages[key];
  if (!template || !Object.hasOwn(displayMessages, key)) return;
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
