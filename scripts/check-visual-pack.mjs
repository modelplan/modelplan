// SPDX-License-Identifier: MIT
// Public-data-only integrity check. No private checkout or credentials are used.
import assert from 'node:assert/strict';
import { verifyPortholePack } from './check-porthole-pack.mjs';
import { keys, pngSize, privateText, webpSize } from './visual-pack-format.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const license = 'LicenseRef-ModelPlan-Visuals-1.0';
const prefix = 'desktop/official-visuals/runtime/';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const common = ['file', 'kind', 'sha256', 'bytes', 'license', 'size'];

export const fieldRocketVehicles = ['falcon9', 'falcon-heavy', 'new-glenn', 'vulcan', 'long-march-2f', 'long-march-5', 'long-march-3b', 'starship'];
// WP-22 (D298): the 2D fallback's side views, one per vehicle and maker livery the component renders, at 2x and 3x.
const usMakers = ['anthropic', 'google', 'meta', 'openai', 'xai'];
const cnMakers = ['alibaba', 'deepseek', 'kimi', 'minimax', 'tencent', 'volcengine', 'xiaomi', 'zhipuai'];
export const fieldFlatSprites = [
  ...['falcon9', 'falconHeavy', 'newGlenn', 'vulcan'].flatMap(v => usMakers.map(m => `${v}-${m}`)),
  ...['cz2f', 'cz3b', 'cz5'].flatMap(v => cnMakers.map(m => `${v}-${m}`)),
  ...[...usMakers, ...cnMakers].map(m => `heavy-${m}`),
];

function expectedFiles(porthole) {
  const files = new Map([['README.md', { kind: 'notice' }]]);
  for (const theme of ['day', 'night']) for (const state of ['idle', 'pressed']) for (const scale of [2, 3]) {
    files.set(`ignition-a5/a5-cap-${theme}-${state}-44x44@${scale}x.png`, { kind: 'ignition-cap', theme, state, scale });
  }
  for (const [part, size] of [['inner-contact-shadow', 52], ['outer-contact-shadow', 56], ['recessed-guard', 52]]) {
    for (const scale of [2, 3]) files.set(`ignition-a5/a5-${part}-${size}x${size}@${scale}x.png`, { kind: 'ignition-layer', scale });
  }
  for (const tier of [640, 890]) for (const scale of [1, 2]) {
    for (const layer of ['canopy', 'pane', 'window', 'aperture', 'solid-outline']) {
      files.set(`canopy-c01/${layer}-${tier}-${scale}x.png`, { kind: 'canopy-layer', tier, scale });
    }
  }
  // WP-22 (D298): the minified launch-field component, script and styles (reserved licence, official edition only,
  // loaded on demand). It replaced the D39/D-A scene bundle.
  files.set('field-scene/README.md', { kind: 'notice' });
  files.set('field-scene/launch-field.js', { kind: 'field-scene' });
  files.set('field-scene/launch-field.css', { kind: 'field-scene' });
  // D207: the fleet r4 rockets' albedo (512/256 px) and material atlases, read by the scene at runtime.
  for (const vehicle of fieldRocketVehicles) for (const part of ['512', '256', 'mat']) {
    files.set(`field-scene/rockets/${vehicle}-${part}.webp`, { kind: 'field-rocket-atlas' });
  }
  for (const sprite of fieldFlatSprites) for (const scale of [2, 3]) {
    files.set(`field-scene/rockets/flat/${sprite}@${scale}x.webp`, { kind: 'field-rocket-sprite', scale });
  }
  // D644: the live 3D porthole's baked fleet geometry, its manifest and notice (official edition only).
  files.set('porthole-3d/README.md', { kind: 'notice' });
  files.set('porthole-3d/manifest.json', { kind: 'porthole-3d-manifest' });
  files.set('porthole-3d/porthole-fleet.bin', { kind: 'porthole-3d-geometry' });
  if (porthole) for (const f of porthole.descriptors) {
    const meta = { kind: f.kind };
    for (const k of ['theme', 'scale']) if (Object.hasOwn(f, k)) meta[k] = f[k];
    files.set('porthole-stills/' + f.file, meta);
  }
  return files;
}

function walk(directory, relative = '') {
  const files = [];
  for (const item of readdirSync(directory)) {
    const name = relative ? `${relative}/${item}` : item;
    const path = join(directory, item), stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink(), `symlink in runtime pack: ${name}`);
    if (stat.isDirectory()) {
      assert.ok(['ignition-a5', 'canopy-c01', 'field-scene', 'field-scene/rockets', 'field-scene/rockets/flat', 'porthole-3d', 'porthole-stills', 'porthole-stills/assets', 'porthole-stills/assets/projected', 'launch-flight', 'launch-flight/brands'].includes(name), 'directory outside manifest');
      files.push(...walk(path, name));
    }
    else {
      assert.ok(stat.isFile(), `non-file in runtime pack: ${name}`);
      files.push(name);
    }
  }
  return files;
}

export function verifyVisualPack(root = fileURLToPath(new URL('..', import.meta.url))) {
  root = resolve(root);
  if (!lstatSync(join(root, 'desktop/official-visuals/runtime'), { throwIfNoEntry: false })) {
    const policy = JSON.parse(readFileSync(join(root, 'source-policy.json'), 'utf8'));
    assert.deepEqual(Object.keys(policy.reservedVisuals.binaries).filter(p => p.startsWith(prefix)), [], 'source-policy binary registry mismatch');
    return { manifestSha256: null, pngCount: 0, pngBytes: 0 };
  }
  for (const part of ['desktop', 'desktop/official-visuals', 'desktop/official-visuals/runtime']) {
    assert.ok(!lstatSync(join(root, part)).isSymbolicLink(), 'symlink in runtime path');
  }
  const directory = join(root, prefix), raw = readFileSync(join(directory, 'manifest.json'));
  assert.ok(!privateText.test(raw.toString('utf8')), 'private string in manifest');
  const manifest = JSON.parse(raw);
  assert.ok(!privateText.test(JSON.stringify(manifest)), 'private string in decoded manifest');
  keys(manifest, ['schemaVersion', 'SPDX-License-Identifier', 'copyright', 'trademarkNotice', 'files', 'baselines']);
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest['SPDX-License-Identifier'], license, 'manifest licence');
  assert.match(manifest.copyright, /Copyright.*2026.*ModelPlan/);
  assert.match(manifest.trademarkNotice, /ModelPlan.*trademark/i);
  assert.ok(Array.isArray(manifest.files) && Array.isArray(manifest.baselines), 'manifest lists required');
  const porthole = manifest.files.some(f => f.file?.startsWith('porthole-stills/')) ? verifyPortholePack(root) : null;
  const expected = expectedFiles(porthole), seen = new Map(), pngs = {};
  // After #2524 the shipped runtime contains just the standalone field.
  const fieldOnly = manifest.files.every(entry => entry.file?.startsWith('field-scene/') || entry.file?.startsWith('launch-flight/'));
  if (manifest.files.some(entry => entry.file?.startsWith('launch-flight/'))) {
    for (const name of ['README.md', 'manifest.json', 'launch-flight.js', 'launch-flight.d.ts']) expected.set('launch-flight/'+name, {kind: name === 'README.md' ? 'notice' : 'flight-component'});
    for (const name of ['alibaba.svg', 'claude.svg', 'kimi-white.svg', 'meta.svg', 'openai-white.svg', 'xiaomi-mi.svg']) expected.set('launch-flight/brands/'+name, {kind: 'flight-mark'});
  }
  if (fieldOnly) for (const path of expected.keys()) {
    if (!path.startsWith('field-scene/') && !path.startsWith('launch-flight/')) expected.delete(path);
  }
  for (const entry of manifest.files) {
    keys(entry, [...common, 'theme', 'state', 'scale', 'tier'], common);
    assert.ok(typeof entry.file === 'string' && !entry.file.includes('\\') &&
      entry.file.split('/').every(p => p && p !== '.' && p !== '..'), 'invalid file path');
    assert.ok(expected.has(entry.file) && !seen.has(entry.file), 'unapproved or duplicate file');
    for (const [key, value] of Object.entries(expected.get(entry.file))) assert.equal(entry[key], value, `file ${key}`);
    assert.equal(entry.license, license, 'file licence');
    assert.match(entry.sha256, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(entry.bytes) && entry.bytes > 0, 'file size');
    const path = join(directory, entry.file);
    assert.ok(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink(), 'file or symlink');
    const bytes = readFileSync(path);
    assert.equal(bytes.length, entry.bytes, 'file size mismatch');
    assert.equal(sha256(bytes), entry.sha256, 'file hash mismatch');
    assert.ok(!privateText.test(bytes.toString('utf8')), 'private string in runtime file');
    if (entry.kind === 'porthole-3d-geometry') {
      assert.equal(entry.size, null, 'geometry dimensions');
      assert.equal(bytes.subarray(0, 8).toString('ascii'), 'MPPF0001', 'porthole-3d magic');
      assert.equal(bytes.readUInt32LE(8), 8, 'porthole-3d vehicle count');
      assert.ok(bytes.length <= 600 * 1024, 'porthole-3d geometry too large');
      pngs[prefix + entry.file] = entry.sha256;
    } else if (entry.kind === 'flight-mark') {
      assert.equal(entry.size, null, 'mark dimensions');
      assert.match(bytes.toString(), /<svg\b/);
      pngs[prefix + entry.file] = entry.sha256;
    } else if (entry.size === null) {
      assert.equal(entry.size, null, 'notice dimensions');
      assert.ok(bytes.toString().includes('SPDX-License-Identifier') && bytes.toString().includes(license), 'notice licence');
      if (entry.kind === 'notice') assert.match(bytes.toString(), /ModelPlan.*trademark/i);
      // The minified component embeds three.js's own MIT notice, so it is registered by hash like a binary.
      if (entry.kind === 'field-scene' || entry.file === 'launch-flight/launch-flight.js') pngs[prefix + entry.file] = entry.sha256;
    } else {
      keys(entry.size, ['width', 'height']);
      assert.deepEqual(entry.file.endsWith('.webp') ? webpSize(bytes) : pngSize(bytes), entry.size, 'image dimensions mismatch');
      pngs[prefix + entry.file] = entry.sha256;
    }
    seen.set(entry.file, entry);
  }
  assert.deepEqual([...seen.keys()].sort(), [...expected.keys()].sort(), 'incomplete approved runtime pack');
  assert.deepEqual(walk(directory).sort(), ['manifest.json', ...seen.keys()].sort(), 'file outside manifest');
  const baselineFiles = new Set();
  for (const baseline of manifest.baselines) {
    keys(baseline, ['file', 'sha256', 'theme', 'state', 'scale']);
    const entry = seen.get(baseline.file);
    assert.ok(entry?.kind === 'ignition-cap' && !baselineFiles.has(baseline.file), 'invalid baseline file');
    for (const key of ['sha256', 'theme', 'state', 'scale']) assert.equal(baseline[key], entry[key], `baseline ${key}`);
    baselineFiles.add(baseline.file);
  }
  assert.equal(baselineFiles.size, fieldOnly ? 0 : 8, 'approved ignition baseline count');
  const policy = JSON.parse(readFileSync(join(root, 'source-policy.json'), 'utf8'));
  const registry = Object.fromEntries(Object.entries(policy.reservedVisuals.binaries).filter(([path]) => path.startsWith(prefix)));
  assert.deepEqual(registry, pngs, 'source-policy binary registry mismatch');
  return { manifestSha256: sha256(raw), pngCount: Object.keys(pngs).filter(k => k.endsWith('.png')).length,
    pngBytes: manifest.files.filter(e => e.size !== null).reduce((n, e) => n + e.bytes, 0) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const result = verifyVisualPack();
  console.log(`U9 runtime pack: ${result.pngCount} PNGs, ${result.pngBytes} bytes; manifest ${result.manifestSha256}`);
}
