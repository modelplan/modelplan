// SPDX-License-Identifier: MIT
// #3422: what the Quota page of the Deck draws, for the reader journeys. This file is a function body: the native
// journey (D726ReaderRouteJourneys.swift) runs it in the app's own page and te-audit-fast.spec.mjs in a browser, so both
// read the same places. It answers with JSON: the figures the user can see, each under the role of its window, and how
// many subscriptions stand as lost readings.
const deck = document.querySelector('[data-role=te-deck]');
if (!deck) return null;
const sized = ({ width, height }) => width > 0 && height > 0;
// Hidden is no box (display: none), visibility, or no size, also when a box around it clips it to nothing.
const visible = (rect, element) => {
  if (!sized(rect) || getComputedStyle(element).visibility !== 'visible') return false;
  for (let box = element; box; box = box.parentElement) {
    const { display, overflowX, overflowY } = getComputedStyle(box);
    if (!['contents', 'inline'].includes(display) && (overflowX !== 'visible' || overflowY !== 'visible') && !sized(box.getBoundingClientRect())) return false;
  }
  return true;
};
// Every piece of text counts by itself: the "%" of a figure has its own size.
const drawn = node => {
  if (!node) return false;
  const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), range = document.createRange();
  let seen = visible(node.getBoundingClientRect(), node);
  while (seen && texts.nextNode()) {
    if (!texts.currentNode.data.trim()) continue;
    range.selectNodeContents(texts.currentNode);
    seen = visible(range.getBoundingClientRect(), texts.currentNode.parentElement);
  }
  return seen;
};
const figures = [...deck.querySelectorAll('[data-role=quota-value]')].flatMap(value => {
  // `data-reading` is the subscription and the window; the engine's id of a window begins with its role.
  const role = value.dataset.reading.slice(value.dataset.readingOwner.length + 1).split(':')[0];
  const number = value.querySelector('[data-role=reading-number]');
  return drawn(number) ? [{ role, text: number.textContent.trim() }] : [];
});
const lost = [...deck.querySelectorAll('[data-role=never-read]')].filter(drawn).length;
return JSON.stringify({ figures, lost });
