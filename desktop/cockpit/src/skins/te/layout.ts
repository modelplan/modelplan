// SPDX-License-Identifier: MIT
export interface TELayoutRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface TELayoutPart {
  readonly id: string;
  readonly kind: 'mark' | 'lcd' | 'key' | 'knob' | 'lever';
  readonly rect: TELayoutRect;
  readonly focusIndex?: number;
}

export interface TELayoutSurface {
  readonly width: number;
  readonly height: number;
  readonly wordmark: { readonly x: number; readonly y: number; readonly baseline: number };
  readonly parts: readonly TELayoutPart[];
}

export interface TELayout {
  readonly version: 1;
  readonly surfaces: {
    readonly deck: TELayoutSurface;
    readonly deckWithRangeLever: TELayoutSurface;
    readonly glance: TELayoutSurface;
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const nonnegative = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;
const positive = (value: unknown): value is number => nonnegative(value) && value > 0;
const rangeKeys = new Set(['key-range-today', 'key-range-7d', 'key-range-30d']);

function parseSurface(value: unknown, name: string): TELayoutSurface {
  if (!isObject(value) || !positive(value.width) || !positive(value.height)
      || !Array.isArray(value.parts) || !value.parts.length) {
    throw new Error(`Invalid TE layout surface ${name}`);
  }
  const { width, height, wordmark } = value;
  if (!isObject(wordmark) || !nonnegative(wordmark.x) || !nonnegative(wordmark.y)
      || !nonnegative(wordmark.baseline) || wordmark.x >= width
      || wordmark.baseline <= wordmark.y || wordmark.baseline > height) {
    throw new Error(`Invalid TE layout wordmark anchor in ${name}`);
  }
  const ids = new Set<string>();
  const focus: number[] = [];
  const parts: TELayoutPart[] = [];
  for (const part of value.parts as unknown[]) {
    if (!isObject(part) || typeof part.id !== 'string' || !part.id || ids.has(part.id)) {
      throw new Error(`Missing or duplicate TE layout part ID in ${name}`);
    }
    const { id, kind, rect, focusIndex } = part;
    if (kind !== 'mark' && kind !== 'lcd' && kind !== 'key' && kind !== 'knob' && kind !== 'lever') {
      throw new Error(`Invalid TE layout part kind for ${name}/${id}`);
    }
    if (!isObject(rect) || !nonnegative(rect.x) || !nonnegative(rect.y)
        || !positive(rect.w) || !positive(rect.h) || rect.x + rect.w > width || rect.y + rect.h > height) {
      throw new Error(`Invalid TE layout rectangle for ${name}/${id}`);
    }
    const { x, y, w, h } = rect;
    for (const { id: otherId, rect: other } of parts) {
      if (x < other.x + other.w && other.x < x + w && y < other.y + other.h && other.y < y + h) {
        throw new Error(`TE layout parts overlap in ${name}: ${id}, ${otherId}`);
      }
    }
    ids.add(id);
    if (kind === 'mark' || kind === 'lcd') {
      if (Object.hasOwn(part, 'focusIndex')) throw new Error(`Unexpected focusIndex for ${name}/${id}`);
      parts.push({ id, kind, rect: { x, y, w, h } });
    } else {
      if (!nonnegative(focusIndex) || !Number.isSafeInteger(focusIndex)) {
        throw new Error(`Invalid focusIndex for ${name}/${id}`);
      }
      focus.push(focusIndex);
      parts.push({ id, kind, rect: { x, y, w, h }, focusIndex });
    }
  }
  if (focus.sort((a, b) => a - b).some((index, expected) => index !== expected)) {
    throw new Error(`Noncontiguous focusIndex in ${name}`);
  }
  return { width, height, wordmark: { x: wordmark.x, y: wordmark.y, baseline: wordmark.baseline }, parts };
}

/** Decode layout.json from its shared source or a copy supplied by the host build. */
export function parseTELayout(json: string): TELayout {
  const value: unknown = JSON.parse(json);
  if (!isObject(value) || value.version !== 1) throw new Error('Unsupported TE layout version');
  if (!isObject(value.surfaces)) throw new Error('Missing TE layout surfaces');
  const deck = parseSurface(value.surfaces.deck, 'deck');
  const parts = deck.parts.filter(part => !rangeKeys.has(part.id)).map(part =>
    part.focusIndex === undefined ? part : { ...part, focusIndex: part.focusIndex - 2 });
  const lever = { id: 'range-lever', kind: 'lever', rect: value.deckRangeLever, focusIndex: 0 };
  return {
    version: value.version,
    surfaces: {
      deck,
      deckWithRangeLever: parseSurface({ ...deck, parts: [lever, ...parts] }, 'deckWithRangeLever'),
      glance: parseSurface(value.surfaces.glance, 'glance'),
    },
  };
}
