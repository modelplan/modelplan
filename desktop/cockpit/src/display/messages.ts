// SPDX-License-Identifier: MIT
import { sentence } from '../../generated/catalogue.js';
import { displayMessages, type WireCockpitData, type WireDisplayMessage, type WireText } from '../../generated/wire.js';

import { teCopy, tePageNames } from '../strings/te/common.js';
import { teConsentWords } from '../strings/te/consent.js';
import { providerMarkFile } from '../provider-marks.js';
import { subscriptionKeyNumber } from './member-labels.js';
import type { QuotaRow } from './quota.js';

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

type Locale = keyof typeof teCopy;

export function memberName(row: QuotaRow, locale: Locale) {
  return row.row.name[locale === 'en' ? 'en' : 'zh'];
}

export function memberBrand(row: QuotaRow) {
  const { vendorKey, id } = row.row;
  return vendorKey && providerMarkFile(vendorKey) ? vendorKey : id;
}

export function subscriptionKey(locale: Locale, index: number, row?: QuotaRow, detectedName = '') {
  const name = row ? memberName(row, locale) : detectedName;
  const number = subscriptionKeyNumber(index);
  return { name, number, label: name ? `${number} · ${name}` : String(number) };
}

export function pageTitle(locale: Locale, page: number, selected?: QuotaRow, scope?: string) {
  const label = scope ?? (selected ? memberName(selected, locale) : teCopy[locale].all);
  return tePageNames[locale][page] + ' · ' + label;
}

export function waitingTitle(locale: Locale, page: number, tool?: string) {
  return pageTitle(locale, page, undefined, tool === undefined ? undefined : teConsentWords[locale].waitingTitle(tool));
}

export function backTitle(locale: Locale, page: number, alerts: boolean, member?: QuotaRow) {
  const place = alerts ? teCopy[locale].alerts : pageTitle(locale, page, member);
  return teCopy[locale].back.replace('{place}', () => place);
}

export function consentTitle(locale: Locale, name: string) {
  return name + ' · ' + teCopy[locale].consentTitle;
}

export function consentReview(locale: Locale, name: string) {
  return teConsentWords[locale].reviewFirst(name);
}

/** The summary by its key, in the requested locale. Undefined when the text catalogue does not hold that key: an older
 *  engine sent none, or a newer one sent a key this build does not know. The caller then shows `summaryText`. */
export function summarySentence(data: WireCockpitData, locale: string): string | undefined {
  return data.summaryMessage && sentence(locale, data.summaryMessage.key);
}
