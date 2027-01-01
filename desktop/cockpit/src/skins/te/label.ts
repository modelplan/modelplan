// SPDX-License-Identifier: MIT
import { shortModelName } from '../../../shared/runtime/model-display.js';
import type { QuotaRow } from './quota.js';

export function labelCanvas(canvas = document.createElement('canvas')) {
  return canvas.getContext('2d');
}

export function labelFont(weight: number | string, size: number, family: string) {
  return `${weight} ${size}px ${family}`;
}

export const escapeHTML = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

/** Keep the full word in the DOM and reserve space for its chevron when the column clips it. */
export function leadName(word: string, linked: boolean) {
  return linked ? `<span class="te-lead-name">${word}<span class="te-lead-mark" aria-hidden="true"></span></span>` : word;
}

/** The row identity survives repaints, including several sessions or alerts with the same destination. */
export function leadRow(id: string, member?: string, model?: string) {
  if (!member && !model) return '';
  const destination = member ? `data-member="${escapeHTML(member)}"` : `data-model="${escapeHTML(model)}"`;
  return ` data-lead="${escapeHTML(id)}" ${destination} tabindex="-1"`;
}

/** Keep the full name in the accessibility tree and let the column clip only its paint. */
export function nameHTML(name: string, tag: 'b' | 'small' | 'span' = 'span', className = '') {
  const text = escapeHTML(name);
  return `<${tag} class="te-name${className ? ' ' + className : ''}" title="${text}">${text}</${tag}>`;
}

/** The last column's name. A selected subscription's plan stands at the right edge when both fit in the column, and is left out when not. */
export function lastColumnHTML(label: string, selected: QuotaRow | undefined, locale: 'en' | 'zh-CN') {
  const plan = selected?.account?.plan?.name?.[locale === 'en' ? 'en' : 'zh'];
  return `<span class="te-last-column"><small>${escapeHTML(label)}</small>${plan ? nameHTML(plan, 'small', 'te-column-plan') : ''}</span>`;
}

export function modelNameHTML(name: string, peers: readonly string[], tag: 'b' | 'small' | 'span' = 'span', className = '') {
  const full = escapeHTML(name);
  return `<${tag} class="te-name${className ? ' ' + className : ''}" title="${full}" aria-label="${full}">${escapeHTML(shortModelName(name, peers))}</${tag}>`;
}

/** #2118: the Unlisted marker is its own 11/500 muted element, so only the name beside or above it may truncate. */
export const unlistedHTML = (marker: string, effort = '') =>
  `<small class="te-unlisted">${effort ? escapeHTML(effort) + ' ' : ''}${escapeHTML(marker.trim())}</small>`;

/** An unpublished name prints alone; its title still reads in full with the marker. */
export function unlistedNameHTML(name: string, marker: string, tag: 'b' | 'span' = 'span') {
  return `<${tag} class="te-name" title="${escapeHTML(name + marker)}">${escapeHTML(name)}</${tag}>`;
}

/** SVG labels use the prototype's measured ellipsis, retaining a trailing version and tier. */
export function fitName(name: string, suffix: string, fits: (text: string) => boolean, keepVersion = true) {
  if (fits(name + suffix)) return name + suffix;
  const trailingVersion = keepVersion ? name.match(/ (\S*\d\S*)$/)?.[0] ?? '' : '';
  const prefix = [...(trailingVersion ? name.slice(0, -trailingVersion.length) : name)];
  const end = '…' + trailingVersion + suffix;
  while (prefix.length && !fits(prefix.join('') + end)) prefix.pop();
  return prefix.join('').trimEnd() + (fits(end) ? end : '…' + suffix);
}
