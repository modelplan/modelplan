// SPDX-License-Identifier: MIT
import {shortLabel} from "../../../study/shared/short-label.js";
export const escapeHTML = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

/** Keep the full name in the accessibility tree and let the column clip only its paint. */
export function nameHTML(name: string, tag: 'b' | 'small' | 'span' = 'span', className = '', display = name) {
  const text = escapeHTML(name);
  return `<${tag} class="te-name${className ? ' ' + className : ''}" title="${text}"${display === name ? '' : ` aria-label="${text}"`}>${escapeHTML(display)}</${tag}>`;
}

/** SVG labels use the prototype's measured ellipsis, retaining a trailing version and tier. */
export function fitName(name: string, suffix: string, fits: (text: string) => boolean) {
  if (fits(name + suffix)) return name + suffix;
  const short = shortLabel(name, "model", label => label !== "Model" && fits(label + suffix));
  if (short !== "Model") return short + suffix;
  const trailingVersion = name.match(/ (\S*\d\S*)$/)?.[0] ?? '';
  const prefix = [...(trailingVersion ? name.slice(0, -trailingVersion.length) : name)];
  const end = '…' + trailingVersion + suffix;
  while (prefix.length && !fits(prefix.join('') + end)) prefix.pop();
  return prefix.join('').trimEnd() + (fits(end) ? end : '…' + suffix);
}
