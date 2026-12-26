// SPDX-License-Identifier: MIT
// #3422: what the Quota page of the Deck draws, for the reader journeys. This file is a function body: the native
// journey (D726ReaderRouteJourneys.swift) runs it in the app's own page and te-audit-fast.spec.mjs in a browser, so both
// read the same places. It answers with JSON: the drawn figures, each under the role of its window, and how many
// subscriptions stand as lost readings.
const deck = document.querySelector('[data-role=te-deck]');
if (!deck) return null;
const drawn = node => node.getClientRects().length > 0;
const figures = [...deck.querySelectorAll('[data-role=quota-value]')].map(value => {
  // `data-reading` is the subscription and the window; the engine's id of a window begins with its role.
  const role = value.dataset.reading.slice(value.dataset.readingOwner.length + 1).split(':')[0];
  const number = value.querySelector('[data-role=reading-number]');
  return { role, text: number && drawn(number) ? number.textContent.trim() : '' };
});
const lost = [...deck.querySelectorAll('[data-role=never-read]')].filter(drawn).length;
return JSON.stringify({ figures, lost });
