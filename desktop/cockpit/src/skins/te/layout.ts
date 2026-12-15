// SPDX-License-Identifier: MIT

export type TELayoutFamily = "deck" | "glance" | "widget" | "windows";
export type TEPartKind = "key" | "knob" | "slider" | "lamp" | "lcd" | "label" | "plate-region";
export type TERect = Readonly<{ x: number; y: number; w: number; h: number }>;
export type TEPart = Readonly<{
  id: string;
  kind: TEPartKind;
  rect: TERect;
  section: string;
  focusIndex: number | null;
  a11yKey: string | null;
  parent?: string;
  opening?: TERect;
}>;
export type TESurface = Readonly<{ id: string; width: number; height: number; parts: readonly TEPart[] }>;
export type TELayout = Readonly<{ version: 1; family: TELayoutFamily; surfaces: readonly TESurface[] }>;

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected object in TE layout");
  return value as Record<string, unknown>;
}

function list(value: unknown): unknown[] {
  if (!Array.isArray(value) || !value.length) throw new Error("Expected a nonempty array in TE layout");
  return value;
}

function name(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9.-]*$/.test(value)) throw new Error("Invalid TE layout identifier");
  return value;
}

function number(value: unknown, min: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min) throw new Error("Invalid TE layout dimension");
  return value;
}

function decodeRect(value: unknown): TERect {
  const { x, y, w, h } = object(value);
  return { x: number(x, 0), y: number(y, 0), w: number(w, Number.MIN_VALUE), h: number(h, Number.MIN_VALUE) };
}

function decodePart(value: unknown): TEPart {
  const { id, kind, rect, section, focusIndex, a11yKey, parent, opening } = object(value);
  if (kind !== "key" && kind !== "knob" && kind !== "slider" && kind !== "lamp" &&
      kind !== "lcd" && kind !== "label" && kind !== "plate-region") throw new Error("Unknown TE layout part kind");
  if (focusIndex !== null && (typeof focusIndex !== "number" || !Number.isSafeInteger(focusIndex) || focusIndex < 0 || a11yKey === null)) {
    throw new Error("Invalid TE layout focus entry");
  }
  if (opening !== undefined && kind !== "lcd") throw new Error("Only a TE LCD may specify an opening");
  return {
    id: name(id), kind, section: name(section), focusIndex,
    rect: decodeRect(rect),
    a11yKey: a11yKey === null ? null : name(a11yKey),
    ...(parent === undefined ? {} : { parent: name(parent) }),
    ...(opening === undefined ? {} : { opening: decodeRect(opening) }),
  };
}

const right = (rect: TERect) => rect.x + rect.w;
const bottom = (rect: TERect) => rect.y + rect.h;

function decodeSurface(value: unknown): TESurface {
  const { id, width, height, parts } = object(value);
  const surface = { id: name(id), width: number(width, Number.MIN_VALUE), height: number(height, Number.MIN_VALUE), parts: list(parts).map(decodePart) };
  const byID = new Map(surface.parts.map((part) => [part.id, part]));
  if (byID.size !== surface.parts.length) throw new Error("Duplicate TE layout part");
  const focus = surface.parts.flatMap((part) => part.focusIndex === null ? [] : [part.focusIndex]).sort((a, b) => a - b);
  if (focus.some((index, expected) => index !== expected)) throw new Error("Noncontiguous TE layout focus order");

  for (const [index, { id, rect, parent, opening }] of surface.parts.entries()) {
    if (right(rect) > surface.width || bottom(rect) > surface.height) throw new Error(`TE layout part outside surface: ${id}`);
    if (opening && (right(opening) > surface.width || bottom(opening) > surface.height ||
        opening.x > rect.x || opening.y > rect.y || right(opening) < right(rect) || bottom(opening) < bottom(rect))) {
      throw new Error(`Invalid TE LCD opening: ${id}`);
    }
    if (parent !== undefined) {
      const host = byID.get(parent);
      if (!host || host.id === id || host.parent || rect.x < host.rect.x || rect.y < host.rect.y ||
          right(rect) > right(host.rect) || bottom(rect) > bottom(host.rect)) throw new Error(`Invalid TE layout parent: ${id}`);
    }
    for (const other of surface.parts.slice(index + 1)) {
      if (parent === other.id || other.parent === id) continue;
      if (rect.x < right(other.rect) && right(rect) > other.rect.x &&
          rect.y < bottom(other.rect) && bottom(rect) > other.rect.y) throw new Error(`TE layout overlap: ${id}, ${other.id}`);
    }
  }
  return surface;
}

export function decodeTELayout(value: unknown): TELayout {
  const { version, family, surfaces } = object(value);
  if (version !== 1 || (family !== "deck" && family !== "glance" && family !== "widget" && family !== "windows")) {
    throw new Error("Unknown TE layout version or family");
  }
  const decoded = list(surfaces).map(decodeSurface);
  if (new Set(decoded.map((surface) => surface.id)).size !== decoded.length) throw new Error("Duplicate TE layout surface");
  return { version, family, surfaces: decoded };
}
