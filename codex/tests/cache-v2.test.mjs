import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {diskCache} from '../disk-cache.mjs';
import {decodePublicComponent, encodePublicJSON, publicContentHash, verifyClientDigest} from '../lib/client-reader.mjs';

// The cache directory is shared with the Go CLI, which re-hashes object files: a schemaVersion 2
// client must be stored as its published (packed) bytes, never as the unpacked digest.
test('a schemaVersion 2 client is cached as its published bytes and loads unpacked', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/client-publication.json', import.meta.url), 'utf8'));
  const packed = new Uint8Array(await readFile(new URL('../../cli/internal/digest/testdata/client-v2-packed.json', import.meta.url)));
  const hash = await publicContentHash(packed);
  const {schemaVersion, comparisonVersion, methods} = fixture.manifest;
  const components = {...fixture.manifest.components, client: {schemaVersion: 2, hash, bytes: packed.length}};
  const publicationId = (await publicContentHash(encodePublicJSON({schemaVersion, comparisonVersion, methods, components}))).slice(0, 24);
  const manifest = {...fixture.manifest, components, publicationId};
  const digest = {manifest, component: decodePublicComponent(JSON.parse(new TextDecoder().decode(packed)))};
  await verifyClientDigest(digest);
  const dir = await mkdtemp(join(tmpdir(), 'modelplan-cache-v2-'));
  try {
    const cache = diskCache({dir, base: 'https://example.test/'});
    await cache.save(digest);
    const stored = new Uint8Array(await readFile(join(dir, 'objects', hash + '.json')));
    assert.equal(await publicContentHash(stored), hash, 'object file is not the published body');
    const loaded = await cache.load();
    assert.deepEqual(loaded.component.data, fixture.component.data);
    await verifyClientDigest(loaded);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
