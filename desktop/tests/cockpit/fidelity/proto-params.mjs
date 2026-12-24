// SPDX-License-Identifier: MIT
// Reads the declared parameters of the frozen prototype (timing table TOK26, light89 block, section 16 contour widths) straight from its
// text, without a browser. A pattern that does not match throws: a silent miss would turn a drifted number into a green test.
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';

const need = (src, rx, what) => { const m = src.match(rx); if (!m) throw new Error('prototype pattern not found: ' + what + ' ' + rx); return m; };
const num = s => Number(s);

export function readProtoParams(src) {
  const i = src.indexOf('window.TOK26=');
  if (i < 0) throw new Error('prototype pattern not found: window.TOK26');
  const j = src.indexOf('</script>', i);
  const win = {};
  runInNewContext(src.slice(i, j), { window: win }, { timeout: 1000 });
  const sun = need(src, /float light89\(vec2 n\)\{return smoothstep\((-?[\d.]+),([\d.]+),facing89\(n\)\);\}/, 'light89 smoothstep');
  const edge = need(src, /const float WALL89=([\d.]+), SEAL89=([\d.]+), PRINT89=([\d.]+);/, 'WALL89/SEAL89/PRINT89');
  // v5 casts shadows from the height of each part and declares no CAST89: light89.cast is a declared value now (refreshDeclared keeps it).
  // A reference that declares CAST89 again no longer matches this pattern, and reading it throws.
  const pocket = need(src, /const float SLOT89=([\d.]+), DEPTH89=([\d.]+);/, 'SLOT89/DEPTH89');
  const lip = need(src, /const float LIP89=([\d.]+);/, 'LIP89');
  return {
    tok26: JSON.parse(JSON.stringify(win.TOK26)),
    light89: { sunLo: num(sun[1]), sunHi: num(sun[2]), slot: num(pocket[1]), depth: num(pocket[2]), lip: num(lip[1]) },
    lcdEdge: { wall: num(edge[1]), seal: num(edge[2]), print: num(edge[3]) },
  };
}

/** The table text with the prototype-declared sections refreshed from src; everything else is kept. Same input, same bytes. */
export function refreshDeclared(table, src) {
  const p = readProtoParams(src);
  const next = { ...table, declared: { sha256: createHash('sha256').update(src).digest('hex') }, tok26: p.tok26, light89: { ...table.light89, ...p.light89 }, lcdEdge: { ...table.lcdEdge, ...p.lcdEdge } };
  next.lcdEdge.total = Math.round((next.lcdEdge.wall + next.lcdEdge.seal + next.lcdEdge.print) * 1000) / 1000;
  return JSON.stringify(next, null, 1) + '\n';
}
