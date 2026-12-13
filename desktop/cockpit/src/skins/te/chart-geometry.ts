// SPDX-License-Identifier: MIT
export type Position = readonly [number, number];
export type Bounds = { left: number; right: number; top: number; bottom: number };
export type Segment = readonly [Position, Position];

// D24 LB.hitSeg clips a line against a candidate label rectangle.
export function crossesLabel(rect: Bounds, [[x, y], [endX, endY]]: Segment) {
  const dx = endX - x, dy = endY - y;
  const edges = [[-dx, x - rect.left], [dx, rect.right - x], [-dy, y - rect.top], [dy, rect.bottom - y]];
  let enter = 0, exit = 1;
  for (const [direction, distance] of edges) {
    if (direction === 0) {
      if (distance < 0) return false;
      continue;
    }
    const at = distance / direction;
    if (direction < 0) enter = Math.max(enter, at);
    else exit = Math.min(exit, at);
    if (enter > exit) return false;
  }
  return true;
}

