// SPDX-License-Identifier: MIT
// #3422: what the Quota page of the Deck draws, for the reader journeys. This file is a function body: the native
// journey (D726ReaderRouteJourneys.swift) runs it in the app's own page and te-audit-fast.spec.mjs in a browser, so both
// read the same places. It answers with JSON: the figures the user can see, each under the role of its window, and how
// many subscriptions stand as lost readings. For a signed-out subscription it also reads the text left on All.
// The host has to admit this display's rendered receipt and deliver its scope first. An empty All page in the
// meantime is not a drawing of the requested subscription, even if a previous display was already drawn.
if (!rendered) return null;
const deck = document.querySelector('[data-role=te-deck]');
if (!deck) return null;
// The Deck fades in when it opens. The native journey's page is in no window, where animations stand still, so the fade
// would stay at its first frame. Bring every fade to its own end first: what is hidden then stays hidden. A loop has no end.
for (const animation of deck.getAnimations({ subtree: true })) {
  if (animation.effect.getComputedTiming().endTime === Infinity) continue;
  if (animation.effect.getKeyframes().some(frame => 'opacity' in frame)) animation.finish();
}
// The browser says whether an element can be seen; it also needs a box with an area.
const area = ({ width, height }) => width > 0 && height > 0;
const seen = node => node.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }) && area(node.getBoundingClientRect());
// The text has its own box: the "%" keeps the number's box open when the digits have no size.
const written = node => {
  const texts = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), range = document.createRange();
  while (texts.nextNode()) {
    range.selectNodeContents(texts.currentNode);
    if (texts.currentNode.data.trim() && !area(range.getBoundingClientRect())) return false;
  }
  return true;
};
const figures = [...deck.querySelectorAll('[data-role=quota-value]')].flatMap(value => {
  // `data-reading` is the subscription and the window; the engine's id of a window begins with its role.
  const role = value.dataset.reading.slice(value.dataset.readingOwner.length + 1).split(':')[0];
  const number = value.querySelector('[data-role=reading-number]');
  if (!number || !seen(value) || !seen(number) || !written(number)) return [];
  // innerText leaves out what display or visibility hides, the sign too. A figure without its sign does not count.
  const text = number.innerText.trim();
  return text.endsWith('%') ? [{ role, text }] : [];
});
const lost = [...deck.querySelectorAll('[data-role=never-read]')].filter(seen).length;
// D943 removes the signed-out row. The journey keeps other tools, whose consent lines still fill Quota All.
// Settings names the cause. Here the host supplies the name only from this display's signed-out row.
let spoken;
if (signedOutName) {
  const names = [...deck.querySelectorAll('.te-reading-name, .te-first-row .te-name')].map(node => node.innerText.trim());
  const line = [...deck.querySelectorAll('.te-consent-link, .te-lower h2')].find(node => seen(node) && written(node));
  if (!names.includes(signedOutName) && line) spoken = line.innerText.trim();
}
return JSON.stringify({ figures, lost, spoken });
