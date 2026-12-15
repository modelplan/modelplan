// SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0
// Builds AppIcon.icns from source/app-icon-c2.svg. No Mac tools needed: resvg renders the PNGs, this file packs the icns.
// Run: npm i --prefix <tmp dir> @resvg/resvg-js && node build-app-icon.mjs <tmp dir>/node_modules/@resvg/resvg-js [out dir for the size PNGs]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const { Resvg } = createRequire(import.meta.url)(resolve(process.argv[2] ?? '@resvg/resvg-js'));
const svg = readFileSync(join(here, 'app-icon-c2.svg'));
const pngs = new Map();
for (const px of [16, 32, 64, 128, 256, 512, 1024]) {
  pngs.set(px, Buffer.from(new Resvg(svg, { fitTo: { mode: 'width', value: px } }).render().asPng()));
}
if (process.argv[3]) {
  mkdirSync(process.argv[3], { recursive: true });
  for (const [px, png] of pngs) writeFileSync(join(process.argv[3], px + '.png'), png);
}
// Same entries, same order as the earlier AppIcon.icns: [type, pixels].
const entries = [['icp4', 16], ['ic11', 32], ['icp5', 32], ['ic12', 64], ['ic07', 128], ['ic13', 256], ['ic08', 256], ['ic14', 512], ['ic09', 512], ['ic10', 1024]];
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const toc = Buffer.concat([Buffer.from('TOC '), u32(8 + entries.length * 8), ...entries.flatMap(([t, px]) => [Buffer.from(t), u32(8 + pngs.get(px).length)])]);
const body = Buffer.concat([toc, ...entries.map(([t, px]) => Buffer.concat([Buffer.from(t), u32(8 + pngs.get(px).length), pngs.get(px)]))]);
writeFileSync(join(here, '..', 'AppIcon.icns'), Buffer.concat([Buffer.from('icns'), u32(8 + body.length), body]));
