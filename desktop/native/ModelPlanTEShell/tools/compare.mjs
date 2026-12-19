#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Compares the Metal render (from a mac-compile log, TESHELL-RAW lines) with the WebKit reference (capture-reference.mjs).
// Usage: PNG_MODULE=<dir>/node_modules/playwright-core/lib/utilsBundle.js node compare.mjs <ref dir> <log file> <out dir>
// Prints JSON: whole-canvas and plate |dG| / |dRGB| / alpha stats plus Astra's material metrics on both images, and
// writes <theme>-metal.png, <theme>-webkit.png and <theme>-diff.png (|dG| x 32, red = Metal brighter, blue = darker).
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { PNG } = require(process.env.PNG_MODULE);
const [refDir, logFile, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });

const parts = {};
for (const line of fs.readFileSync(logFile, "utf8").split("\n")) {
  const m = line.match(/TESHELL-RAW (silver|black) (\d+)x(\d+) (\d+)\/(\d+) ([A-Za-z0-9+/=]+)/);
  if (!m) continue;
  const t = (parts[m[1]] ||= { w: +m[2], h: +m[3], n: +m[5], c: [] });
  t.c[+m[4]] = m[6];
}

const F = 2, PAD = 64 * F;
function metrics(img, w, scene) {
  const g = (x, y) => img[((y + PAD) * w + x + PAD) * 4 + 1];
  const avg = (a) => a.reduce((p, c) => p + c, 0) / a.length;
  const rng = (n) => Array.from({ length: n }, (_, i) => i);
  const res = {};
  res.corners = [[43, 15], [1039, 15], [39, 1030], [1047, 1030]].map(([x, y]) => +avg(rng(72 * 11).map((i) => g(x + (i % 72), y + Math.floor(i / 72)))).toFixed(2));
  const lip = rng(688).map((i) => g(1123, 120 + i));
  res.lcdRightLip = { min: Math.min(...lip), peak: Math.max(...lip), over250: lip.filter((x) => x >= 250).length };
  const B = scene.uniforms.uB, BP = scene.uniforms.uBP, nb = scene.uniforms.uNB[0];
  let n = 0, worst = 255, inc = 0, maxup = 0;
  for (let k = 0; k < nb; k++) {
    const [x, y, wk, hk] = B.slice(k * 4, k * 4 + 4), m = BP[k * 4 + 2];
    if (!(m === 1 || m === 2) || BP[k * 4] < 0 || (x < 480 && y === 20)) continue;
    for (const top of [0, 1]) for (let t = 10; t < (top ? wk : hk) * F - 10; t++) {
      const a = rng(9).map((i) => g(Math.round(x * F) + (top ? t : i - 6), Math.round(y * F) + (top ? i - 6 : t)));
      const rise = Math.max(0, ...a.slice(2).map((e, i) => e - a[i + 1]));
      n++; worst = Math.min(worst, a[0] - a[1]); if (rise) inc++; maxup = Math.max(maxup, rise);
    }
  }
  res.keyEdges = { profiles: n, minDropIntoHole: worst, reBrightened: inc, maxReBrighten: maxup };
  res.keyFaceG = [[35, 75], [35, 116], [35, 434], [86, 490], [35, 312], [495, 479], [411, 23], [193, 30]].map(([x, y]) => g(x * F, y * F));
  return res;
}

const report = {};
for (const theme of Object.keys(parts)) {
  const t = parts[theme];
  if (t.c.filter(Boolean).length !== t.n) { report[theme] = { error: "incomplete dump" }; continue; }
  // Apple's raw-deflate stream (NSData .zlib) may end without a final empty block; a sync flush reads it whole.
  const metal = zlib.inflateRawSync(Buffer.from(t.c.join(""), "base64"), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
  const ref = zlib.gunzipSync(fs.readFileSync(path.join(refDir, theme + ".rgba.gz")));
  const scene = JSON.parse(fs.readFileSync(path.join(refDir, theme + ".scene.json"), "utf8"));
  const [w, h] = scene.pixels;
  if (t.w !== w || t.h !== h || metal.length !== ref.length || metal.length !== w * h * 4) { report[theme] = { error: "size", metal: [t.w, t.h, metal.length], ref: [w, h, ref.length] }; continue; }
  const st = () => ({ n: 0, sumG: 0, maxG: 0, sumRGB: 0, maxRGB: 0, maxA: 0, over2: 0, over4: 0, hist: {} });
  const all = st(), plate = st(), worstAt = [];
  const diff = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) {
    const o = i * 4, dG = metal[o + 1] - ref[o + 1];
    const dRGB = Math.max(...[0, 1, 2].map((c) => Math.abs(metal[o + c] - ref[o + c]))), dA = Math.abs(metal[o + 3] - ref[o + 3]);
    for (const s of ref[o + 3] === 255 && metal[o + 3] === 255 ? [all, plate] : [all]) {
      s.n++; s.sumG += Math.abs(dG); s.maxG = Math.max(s.maxG, Math.abs(dG)); s.sumRGB += dRGB; s.maxRGB = Math.max(s.maxRGB, dRGB); s.maxA = Math.max(s.maxA, dA);
      if (Math.abs(dG) > 2) s.over2++; if (Math.abs(dG) > 4) s.over4++;
      s.hist[Math.abs(dG)] = (s.hist[Math.abs(dG)] || 0) + 1;
    }
    if (Math.abs(dG) > 4 && worstAt.length < 40) worstAt.push([i % w - PAD, Math.floor(i / w) - PAD, ref[o + 1], metal[o + 1]]);
    const v = Math.min(255, Math.abs(dG) * 32);
    diff.data[o] = dG > 0 ? v : 0; diff.data[o + 1] = 0; diff.data[o + 2] = dG < 0 ? v : 0; diff.data[o + 3] = 255;
  }
  const fin = (s) => ({ pixels: s.n, meanAbsG: +(s.sumG / s.n).toFixed(4), maxAbsG: s.maxG, meanAbsRGB: +(s.sumRGB / s.n).toFixed(4), maxAbsRGB: s.maxRGB, maxAbsAlpha: s.maxA, overG2: s.over2, overG4: s.over4, hist: s.hist });
  const toPng = (buf, file) => { const p = new PNG({ width: w, height: h }); for (let i = 0; i < w * h; i++) { const a = buf[i * 4 + 3]; for (let c = 0; c < 3; c++) p.data[i * 4 + c] = a ? Math.min(255, Math.round(buf[i * 4 + c] * 255 / a)) : 0; p.data[i * 4 + 3] = a; } fs.writeFileSync(path.join(out, file), PNG.sync.write(p)); };
  toPng(metal, theme + "-metal.png"); toPng(ref, theme + "-webkit.png");
  fs.writeFileSync(path.join(out, theme + "-diff.png"), PNG.sync.write(diff));
  // Rounded outer corners: alpha (coverage) in a 40x40 device-pixel box at each plate corner (radius 15 CSS px = 30 px).
  const pw = (scene.size[0]) * F, ph = (scene.size[1]) * F, B = 40;
  const cornerAlpha = [[0, 0], [pw - B, 0], [0, ph - B], [pw - B, ph - B]].map(([cx, cy]) => {
    let n = 0, diff = 0, max = 0, sw = 0, sm = 0, partial = 0;
    for (let y = cy; y < cy + B; y++) for (let x = cx; x < cx + B; x++) {
      const o = ((y + PAD) * w + x + PAD) * 4 + 3, a = ref[o], b = metal[o];
      n++; sw += a; sm += b; if (a > 0 && a < 255) partial++; if (a !== b) { diff++; max = Math.max(max, Math.abs(a - b)); }
    }
    return { px: n, edgePx: partial, alphaDiffPx: diff, maxAbsAlpha: max, sumWebKit: sw, sumMetal: sm };
  });
  report[theme] = { cornerAlpha, canvas: fin(all), plate: fin(plate), worstPixels: worstAt, webkit: metrics(ref, w, scene), metal: metrics(metal, w, scene) };
}
console.log(JSON.stringify(report, null, 1));
