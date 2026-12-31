// SPDX-License-Identifier: MIT
// Whether the lines of a locator are whole. scrollWidth and clientWidth are whole pixels: an overflow under a pixel passes
// them and WebKit still draws the ellipsis. So the text and the inner width of its box are compared in fractions, both as
// drawn, which keeps them in one space on a scaled page.

/** The drawn words of the lines that run past their box. With `words`, a copy of each line holding them is measured
 *  in its place: whether those words would fit there. */
export const cutLines = (locator, words) => locator.evaluateAll((lines, words) => lines.filter(line => {
  const measured = words === null ? line : line.cloneNode();
  if (words !== null) { measured.textContent = words; line.after(measured); }
  const text = document.createRange();
  text.selectNodeContents(measured);
  const box = measured.getBoundingClientRect(), style = getComputedStyle(measured);
  const edges = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
    .reduce((sum, edge) => sum + parseFloat(edge), 0);
  // The computed width is in the line's own pixels: its border box against the drawn one gives the scale.
  const own = parseFloat(style.width) + (style.boxSizing === 'border-box' ? 0 : edges);
  const over = text.getBoundingClientRect().width - box.width * (1 - edges / own);
  if (words !== null) measured.remove();
  return over > 0.001;
}).map(line => words ?? line.textContent), words ?? null);
