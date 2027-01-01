// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { verifyPortholePack } from '../check-porthole-pack.mjs';
import { verifyVisualPack } from '../check-visual-pack.mjs';
const root = fileURLToPath(new URL('../..', import.meta.url));
const pack = 'desktop/official-visuals/runtime/porthole-stills';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// #2524 removed the shipped images. Use synthetic PNG headers for the format and tampering tests.
const license = 'LicenseRef-ModelPlan-Visuals-1.0';
const point = { x: 0, y: 0 };
function sample(directory, policy) {
  const files = [], sprites = [], backgrounds = [], projections = [];
  mkdirSync(join(directory, 'assets/projected'), { recursive: true });
  function image(file, kind, theme, scale, width, height) {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
    png.writeUInt32BE(width, 16); png.writeUInt32BE(height, 20);
    writeFileSync(join(directory, file), png);
    files.push({ file, kind: 'porthole-' + kind, theme, scale, size: { width, height }, license, sha256: hash(png), bytes: png.length });
    policy.reservedVisuals.binaries[pack + '/' + file] = hash(png);
    return file;
  }
  for (const theme of ['day', 'night']) {
    for (let n = 0; n < 17; n++) for (const variant of ['standard', 'heavy']) for (const scale of [1, 2]) {
      const modelId = 'm' + n, name = `assets/${modelId}-${theme}-${variant}`, width = 112 * scale, height = 192 * scale;
      sprites.push({ modelId, name: modelId, variant, theme, scale, anchor: point, flameAnchor: point,
        logicalSize: { width: 112, height: 192 }, size: { width, height },
        body: image(`${name}-${scale}x.png`, 'body', theme, scale, width, height),
        flame: image(`${name}-flame-${scale}x.png`, 'flame', theme, scale, width, height) });
    }
    for (const layout of [640, 890]) for (const profile of ['short', 'tall']) {
      backgrounds.push({ theme, layout, profile, scale: 2, size: { width: 2, height: 2 },
        file: image(`assets/background-${theme}-${layout}-${profile}-2x.png`, 'background', theme, 2, 2, 2) });
    }
  }
  const defaultProjectionId = '4ff2bad27654';
  for (let i = 0; i < 28; i++) {
    const id = i ? String(i).padStart(12, '0') : defaultProjectionId;
    const base = 'assets/projected/' + id, models = [];
    for (let n = 0; n < (i ? 1 : 7); n++) {
      const model = { id: 'm' + n, root: point, nose: point, nozzle: point, variant: 'standard' };
      for (const kind of ['body', 'flame', 'halo']) {
        const pixelScale = kind === 'halo' ? .5 : 2, px = 4 * pixelScale, name = `${base}-${model.id}-${kind}`;
        model[kind] = { width: 4, height: 4, left: 0, top: 0, pixelScale, pixelScale1x: pixelScale / 2,
          file: image(name + '-2x.png', kind, 'night', 2, px, px), file1x: image(name + '-1x.png', kind, 'night', 1, px / 2, px / 2) };
        if (kind !== 'body') Object.assign(model[kind], { blend: 'plus-lighter', encoding: 'premultiplied display-sRGB contribution; straight RGB/alpha PNG' });
      }
      models.push(model);
    }
    projections.push({ id, models, theme: 'night', layout: 890, width: 1, height: 1, backgroundScale: 2,
      background: image(base + '-background.png', 'background', 'night', 2, 2, 2) });
  }
  const notice = 'SPDX-License-Identifier: ' + license + '\n';
  writeFileSync(join(directory, 'README.md'), notice);
  writeFileSync(join(directory, 'BADGE-NOTICE.txt'), notice + 'Vendor marks are third-party trademarks of their owners, used only to identify each maker; they are not covered by the reserved visuals licence.');
  return { schemaVersion: 1, 'SPDX-License-Identifier': license, copyright: 'Copyright 2026 ModelPlan', trademarkNotice: 'ModelPlan trademark',
    files, fileCount: files.length, pngBytes: files.reduce((sum, f) => sum + f.bytes, 0), sprites, backgrounds, projections, defaultProjectionId,
    animation: { opacity: [1, 1], scaleX: [1, 1], scaleY: [1, 1], reduceMotion: 'static' } };
}
function fixture(t) {
  mkdirSync(join(root, '.tmp'), { recursive: true });
  const dir = mkdtempSync(join(root, '.tmp/porthole-check-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const directory = join(dir, pack), path = join(directory, 'manifest.json');
  const policy = { reservedVisuals: { binaries: {} } };
  const manifest = sample(directory, policy);
  function save() { writeFileSync(path, JSON.stringify(manifest)); writeFileSync(join(dir, 'source-policy.json'), JSON.stringify(policy)); }
  function replacePng(entry, bytes) {
    writeFileSync(join(directory, entry.file), bytes); entry.sha256 = hash(bytes); entry.bytes = bytes.length;
    manifest.pngBytes = manifest.files.reduce((n, f) => n + f.bytes, 0);
    policy.reservedVisuals.binaries[pack + '/' + entry.file] = entry.sha256;
    const checksums = '# SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0\n' + [...manifest.files].sort((a,b) => a.file < b.file ? -1 : 1).map(f => `${f.sha256}  ${f.file}\n`).join('');
    writeFileSync(join(directory, 'SHA256SUMS'), checksums); save();
  }
  replacePng(manifest.files[0], readFileSync(join(directory, manifest.files[0].file)));
  return { dir, directory, path, manifest, policy, save, replacePng };
}
test('checks every still, both scales, runtime layers and default still in the synthetic pack', t => {
  // D508: counts and bytes are derived from the generated manifests at test time, never typed in, so a regenerated pack
  // changes its manifest and nothing here.
  const { dir, manifest } = fixture(t);
  const result = verifyPortholePack(dir);
  assert.ok(manifest.files.length > 0);
  assert.equal(result.pngCount, manifest.files.length);
  assert.equal(result.pngBytes, manifest.files.reduce((n, f) => n + f.bytes, 0));
});
test('#2524 and #4126 ship the field and launch flight without porthole stills', () => {
  const stills = verifyPortholePack(root);
  assert.equal(stills.pngCount, 0);
  assert.equal(stills.manifestSha256, null);
  const field = verifyVisualPack(root);
  assert.equal(field.pngCount, 0);
  assert.match(field.manifestSha256, /^[a-f0-9]{64}$/);
  const manifest = JSON.parse(readFileSync(join(root, 'desktop/official-visuals/runtime/manifest.json'), 'utf8'));
  const modules = new Set(manifest.files.map(({ file }) => file.split('/')[0]));
  assert.deepEqual(modules, new Set(['field-scene', 'launch-flight']));
  for (const entry of ['field-scene/launch-field.js', 'launch-flight/launch-flight.js']) {
    assert.ok(manifest.files.some(({ file }) => file === entry), entry);
  }
});
test('rejects drifted PNG bytes and mismatched dimensions', t => {
  const f = fixture(t), entry = f.manifest.files[0], path = join(f.directory, entry.file), original = readFileSync(path);
  writeFileSync(path, Buffer.concat([original, Buffer.from('changed')]));
  assert.throws(() => verifyPortholePack(f.dir), /size|hash/);
  writeFileSync(path, original); entry.size.width++; f.save();
  assert.throws(() => verifyPortholePack(f.dir), /dimensions/);
});
test('rejects extra images and unlisted empty directories', t => {
  const f = fixture(t); writeFileSync(join(f.directory, 'assets/unlisted.png'), readFileSync(join(f.directory, f.manifest.files[0].file)));
  assert.throws(() => verifyPortholePack(f.dir), /outside porthole manifest/);
  rmSync(join(f.directory, 'assets/unlisted.png')); mkdirSync(join(f.directory, 'controls'));
  assert.throws(() => verifyPortholePack(f.dir), /directory outside manifest/);
});
test('rejects checksum drift, policy registry drift and missing reserved licence', t => {
  const f = fixture(t), sums = join(f.directory, 'SHA256SUMS'), original = readFileSync(sums);
  writeFileSync(sums, original.toString().replace(/[a-f0-9]{64}/, '0'.repeat(64)));
  assert.throws(() => verifyPortholePack(f.dir), /checksums/);
  writeFileSync(sums, original); const key = pack + '/' + f.manifest.files[0].file;
  f.policy.reservedVisuals.binaries[key] = '0'.repeat(64); f.save();
  assert.throws(() => verifyPortholePack(f.dir), /registry/);
  f.policy.reservedVisuals.binaries[key] = f.manifest.files[0].sha256; f.manifest.files[0].license = 'MIT'; f.save();
  assert.throws(() => verifyPortholePack(f.dir));
});
test('rejects private provenance fields, escaped paths and nested render metadata', t => {
  const f = fixture(t); f.manifest.provenance = 'unapproved'; f.save();
  assert.throws(() => verifyPortholePack(f.dir), /field/); delete f.manifest.provenance;
  f.manifest.copyright += ' /mnt/shared/not-public'; f.save();
  writeFileSync(f.path, readFileSync(f.path, 'utf8').replace('/mnt/shared', '/mnt\\u002fshared'));
  assert.throws(() => verifyPortholePack(f.dir), /private/);
  f.manifest.copyright = 'Copyright (c) 2026 ModelPlan. All rights reserved.';
  f.manifest.projections[0].models[0].world = [0, 0, 0]; f.save();
  assert.throws(() => verifyPortholePack(f.dir), /field/);
});
test('rejects missing runtime references, changed crop geometry and an absent default still', t => {
  const f = fixture(t), layer = f.manifest.projections[0].models[0].body, file = layer.file;
  layer.file = 'assets/missing.png'; f.save(); assert.throws(() => verifyPortholePack(f.dir));
  layer.file = file; layer.width++; f.save(); assert.throws(() => verifyPortholePack(f.dir), /layer dimensions/);
  layer.width--; f.manifest.defaultProjectionId = '000000000000'; f.save(); assert.throws(() => verifyPortholePack(f.dir));
});
test('rejects symlinked images and directories', t => {
  const f = fixture(t), file = f.manifest.files[0].file; rmSync(join(f.directory, file));
  symlinkSync(join(f.directory, f.manifest.files[1].file), join(f.directory, file));
  assert.throws(() => verifyPortholePack(f.dir), /linked|symlink/);
});
test('rejects compressed PNG metadata even after all hash records are updated', t => {
  const f = fixture(t), entry = f.manifest.files[0], png = readFileSync(join(f.directory, entry.file));
  const payload = Buffer.concat([Buffer.from('provenance\0\0'), deflateSync(Buffer.from('not-public'))]);
  const chunk = Buffer.alloc(payload.length + 12); chunk.writeUInt32BE(payload.length); chunk.write('zTXt', 4); payload.copy(chunk, 8);
  f.replacePng(entry, Buffer.concat([png.subarray(0, png.length - 12), chunk, png.subarray(png.length - 12)]));
  assert.throws(() => verifyPortholePack(f.dir), /PNG metadata/);
});
test('requires the approved badge notice and complete model variants', t => {
  const f = fixture(t), notice = join(f.directory, 'BADGE-NOTICE.txt'), text = readFileSync(notice, 'utf8');
  writeFileSync(notice, text.replace('third-party trademarks of their owners', 'unspecified'));
  assert.throws(() => verifyPortholePack(f.dir), /badge notice/);
  writeFileSync(notice, text); f.manifest.sprites[0].modelId = f.manifest.sprites[1].modelId + '-extra'; f.save();
  assert.throws(() => verifyPortholePack(f.dir));
});
