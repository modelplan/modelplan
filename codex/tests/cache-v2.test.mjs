import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFile, cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {diskCache} from '../disk-cache.mjs';
import {createReader} from '../data.mjs';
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

const goCache = new URL('./fixtures/go-cache-v2/', import.meta.url);
async function goWrittenCopy() {
  const dir = await mkdtemp(join(tmpdir(), 'modelplan-go-cache-'));
  await cp(goCache, dir, {recursive: true});
  const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  await mkdir(join(dir, 'objects'), {recursive: true});
  await copyFile(new URL('../../cli/internal/digest/testdata/client-v2-packed.json', import.meta.url), join(dir, 'objects', state.componentHash + '.json'));
  return {dir, state};
}
function unusedRecordAdded(bytes) {
  const v = JSON.parse(new TextDecoder().decode(bytes));
  v.data.records.push({o: [0, ...v.data.shapes[0].map(() => null)]});
  return encodePublicJSON(v);
}

// tests/fixtures/go-cache-v2 is what the real modelplan CLI wrote (`modelplan sync`) for a schemaVersion 2
// client; the object is the same published bytes as cli/internal/digest/testdata/client-v2-packed.json.
test('a cache the Go CLI wrote for a schemaVersion 2 client loads and verifies', async () => {
  const fixture = JSON.parse(await readFile(new URL('./fixtures/client-publication.json', import.meta.url), 'utf8'));
  const {dir, state} = await goWrittenCopy();
  try {
    const loaded = await diskCache({dir, base: state.base}).load();
    assert.ok(loaded, 'Go-written cache was not read');
    assert.equal(loaded.manifest.publicationId, state.publicationId);
    assert.deepEqual(loaded.component.data, fixture.component.data);
    await verifyClientDigest(loaded);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a cached object or manifest that differs from its hash is never read', async () => {
  const {dir, state} = await goWrittenCopy();
  const object = join(dir, 'objects', state.componentHash + '.json');
  try {
    const cache = diskCache({dir, base: state.base});
    const good = await readFile(object);
    // Only an unused record is added: the data would decode the same, but the bytes are not the published ones.
    await writeFile(object, unusedRecordAdded(good));
    assert.equal(await cache.load(), null);
    await writeFile(object, good);
    assert.ok(await cache.load());
    const manifest = join(dir, 'releases', state.publicationId, 'manifest.json');
    await writeFile(manifest, (await readFile(manifest, 'utf8')).replace('"publishedAt":"', '"publishedAt":"1'));
    await rm(join(dir, 'releases', state.publicationId, state.manifestHash + '.json'), {force: true});
    assert.equal(await cache.load(), null, 'a manifest that is not the one state.json names was read');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a corrupt shared cache is repaired by downloading the publication again', async () => {
  const {dir, state} = await goWrittenCopy();
  const base = 'https://example.test';
  try {
    await writeFile(join(dir, 'state.json'), JSON.stringify({...state, base}));
    const object = join(dir, 'objects', state.componentHash + '.json');
    const published = await readFile(object);
    await writeFile(object, unusedRecordAdded(published));
    const manifestBytes = await readFile(join(dir, 'releases', state.publicationId, 'manifest.json'));
    const paths = [];
    const fetcher = async input => {
      const path = new URL(input).pathname; paths.push(path);
      if (path.endsWith('/current.json')) return new Response(JSON.stringify({schemaVersion: 1, publicationId: state.publicationId, manifestHash: state.manifestHash}));
      if (path.endsWith('/manifest.json')) return new Response(manifestBytes);
      if (path === '/publications/objects/' + state.componentHash + '.json') return new Response(published);
      return new Response('', {status: 404});
    };
    const r = await createReader({base, cacheDir: dir, fetcher})({refresh: true});
    assert.equal(r.status, 'published', r.error);
    assert.ok(paths.some(p => p.includes('/objects/')), 'the corrupt object was not downloaded again');
    assert.equal(await publicContentHash(new Uint8Array(await readFile(object))), state.componentHash, 'the cache was not repaired');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});

test('a forced refresh restores a shared cache object changed while the reader runs', async () => {
  const {dir, state} = await goWrittenCopy();
  const base = 'https://example.test';
  try {
    await writeFile(join(dir, 'state.json'), JSON.stringify({...state, base}));
    const object = join(dir, 'objects', state.componentHash + '.json');
    const published = await readFile(object);
    const manifestBytes = await readFile(join(dir, 'releases', state.publicationId, 'manifest.json'));
    let offline = false;
    const fetcher = async input => {
      if (offline) throw Error('offline');
      const path = new URL(input).pathname;
      if (path.endsWith('/current.json')) return new Response(JSON.stringify({schemaVersion: 1, publicationId: state.publicationId, manifestHash: state.manifestHash}));
      if (path.endsWith('/manifest.json')) return new Response(manifestBytes);
      if (path === '/publications/objects/' + state.componentHash + '.json') return new Response(published);
      return new Response('', {status: 404});
    };
    const read = createReader({base, cacheDir: dir, fetcher});
    assert.equal((await read({refresh: true})).status, 'published');
    await writeFile(object, Buffer.concat([published, Buffer.from(' ')]));
    const r = await read({refresh: true});
    assert.equal(r.status, 'published', r.error);
    assert.equal(await publicContentHash(new Uint8Array(await readFile(object))), state.componentHash, 'the shared object was not restored');
    assert.ok(await diskCache({dir, base}).load(), 'a fresh cache reader cannot load the restored cache');
    // A network failure keeps the last-good digest in memory.
    offline = true;
    const last = await read({refresh: true});
    assert.equal(last.status, 'last-good');
    assert.equal(last.publicationId, state.publicationId);
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
});
