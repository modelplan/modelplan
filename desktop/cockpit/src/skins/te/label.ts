// SPDX-License-Identifier: MIT
import { shortModelName } from '../../../shared/runtime/model-display.js';
export const escapeHTML = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

/** Keep the full name in the accessibility tree and let the column clip only its paint. */
export function nameHTML(name: string, tag: 'b' | 'small' | 'span' = 'span', className = '') {
  const text = escapeHTML(name);
  return `<${tag} class="te-name${className ? ' ' + className : ''}" title="${text}">${text}</${tag}>`;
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
export function fitName(name: string, suffix: string, fits: (text: string) => boolean) {
  if (fits(name + suffix)) return name + suffix;
  const trailingVersion = name.match(/ (\S*\d\S*)$/)?.[0] ?? '';
  const prefix = [...(trailingVersion ? name.slice(0, -trailingVersion.length) : name)];
  const end = '…' + trailingVersion + suffix;
  while (prefix.length && !fits(prefix.join('') + end)) prefix.pop();
  return prefix.join('').trimEnd() + (fits(end) ? end : '…' + suffix);
}
