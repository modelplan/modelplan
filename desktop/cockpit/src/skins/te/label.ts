// SPDX-License-Identifier: MIT
export const escapeHTML = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

/** GPT family names on narrow surfaces keep the family and version together. */
export function compactModelName(name: string): string {
  const family = /^GPT-(\d+(?:\.\d+)?) ([A-Za-z]+)$/.exec(name);
  const sizeWord = /^(?:mini|nano|pro|flash|lite|ultra|max|turbo|small|medium|large)$/i;
  return family && !sizeWord.test(family[2]) ? `${family[2]} ${family[1]}` : name;
}

/** Keep the full name in the accessibility tree and let the column clip only its paint. */
export function nameHTML(name: string, tag: 'b' | 'small' | 'span' = 'span', className = '', visibleName = name) {
  const text = escapeHTML(name);
  const aria = visibleName === name ? '' : ` aria-label="${text}"`;
  return `<${tag} class="te-name${className ? ' ' + className : ''}" title="${text}"${aria}>${escapeHTML(visibleName)}</${tag}>`;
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
