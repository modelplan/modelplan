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

// AUD-01: the CLI keeps every other source's publication, schedule and backoff in the same state.json.
const other = {healthy: 'https://healthy.test', failing: 'https://failing.test', legacy: 'https://legacy.test', id: 'a'.repeat(24)};
async function sharedIndex() {
  const {dir, state} = await goWrittenCopy();
  const base = 'https://example.test', later = '2099-01-01T00:00:00Z', attempt = '2026-12-14T06:00:00Z';
  const sources = {
    [other.healthy]: {...state, base: other.healthy, publicationId: other.id, etag: '"other"', nextCheckAt: later},
    [other.failing]: {base: other.failing, lastAttemptAt: attempt, nextCheckAt: later, failures: 4, lastError: 'HTTP 503'},
  };
  const index = async () => JSON.parse(await readFile(join(dir, 'state.json'), 'utf8'));
  const write = more => writeFile(join(dir, 'state.json'), JSON.stringify({...state, base, sources, ...more}));
  await write();
  const object = join(dir, 'objects', state.componentHash + '.json');
  const published = await readFile(object);
  const manifestBytes = await readFile(join(dir, 'releases', state.publicationId, 'manifest.json'));
  const net = {offline: false};
  const fetcher = async input => {
    if (net.offline) throw Error('offline');
    const path = new URL(input).pathname;
    if (path.endsWith('/current.json')) return new Response(JSON.stringify({schemaVersion: 1, publicationId: state.publicationId, manifestHash: state.manifestHash}));
    if (path.endsWith('/manifest.json')) return new Response(manifestBytes);
    if (path === '/publications/objects/' + state.componentHash + '.json') return new Response(published);
    return new Response('', {status: 404});
  };
  return {dir, state, base, sources, index, write, object, published, net, later, attempt, reader: b => createReader({base: b, cacheDir: dir, fetcher})};
}

test('repairing the shared cache keeps the other sources and their backoff', async () => {
  const c = await sharedIndex();
  try {
    const read = c.reader(c.base);
    assert.equal((await read({refresh: true})).status, 'published');
    assert.deepEqual((await c.index()).sources, c.sources, 'an ordinary check lost another source');
    await writeFile(c.object, Buffer.concat([c.published, Buffer.from(' ')]));
    assert.equal((await read({refresh: true})).status, 'published');
    assert.equal(await publicContentHash(new Uint8Array(await readFile(c.object))), c.state.componentHash, 'not repaired');
    assert.deepEqual((await c.index()).sources, c.sources, 'the repair lost another source');
  } finally {
    await rm(c.dir, {recursive: true, force: true});
  }
});

test('repairing a source that is not displayed leaves the displayed one', async () => {
  const c = await sharedIndex(), path = join(c.dir, 'releases', c.state.publicationId, 'manifest.json');
  try {
    const read = c.reader(c.base);
    assert.equal((await read({refresh: true})).status, 'published');
    // The CLI now displays another base, with the same publication ID and other manifest bytes.
    const own = await c.index(), bytes = Buffer.concat([await readFile(path), Buffer.from(' ')]);
    delete own.sources;
    const {otherAttemptAt, otherNextCheckAt, ...state} = c.state; // the older clients' fields, empty here: a write drops them
    const shown = {...state, base: other.healthy, manifestHash: await publicContentHash(new Uint8Array(bytes))};
    await writeFile(join(c.dir, 'releases', c.state.publicationId, c.state.manifestHash + '.json'), await readFile(path));
    await writeFile(path, bytes);
    await writeFile(join(c.dir, 'state.json'), JSON.stringify({...shown, sources: {[c.base]: own}}));
    await writeFile(c.object, Buffer.concat([c.published, Buffer.from(' ')]));
    assert.equal((await read({refresh: true})).status, 'published');
    assert.ok(await diskCache({dir: c.dir, base: c.base}).load(), 'not repaired');
    const {sources, ...after} = await c.index();
    assert.deepEqual(after, shown, 'the repair changed the displayed source');
    assert.equal(sources[c.base].publicationId, c.state.publicationId);
    // The CLI reads the displayed source's manifest from manifest.json only.
    assert.deepEqual(await readFile(path), bytes, "the repair replaced the displayed source's manifest");
  } finally {
    await rm(c.dir, {recursive: true, force: true});
  }
});

test('pruning keeps the files another source of the shared index names', async () => {
  const c = await sharedIndex(), manifest = join(c.dir, 'releases', other.id, 'manifest.json');
  try {
    await mkdir(join(c.dir, 'releases', other.id), {recursive: true});
    await writeFile(manifest, '{}');
    await c.write({previousPublicationId: 'b'.repeat(24)});
    assert.equal((await c.reader(c.base)({refresh: true})).status, 'published');
    await readFile(manifest);
  } finally {
    await rm(c.dir, {recursive: true, force: true});
  }
});

test('a failed check of another base leaves the displayed source as it was', async () => {
  const c = await sharedIndex(), base = 'https://new.test';
  try {
    const before = await c.index();
    c.net.offline = true;
    await assert.rejects(c.reader(base)({refresh: true}));
    const after = await c.index();
    for (const key of ['base', 'publicationId', 'manifestHash', 'componentHash', 'checkedAt', 'lastAttemptAt']) assert.equal(after[key], before[key], key);
    assert.equal(after.sources[base].publicationId, undefined, 'another source was given this publication');
    assert.equal(await diskCache({dir: c.dir, base}).load(), null);
  } finally {
    await rm(c.dir, {recursive: true, force: true});
  }
});

test('a first publication of another base is displayed and keeps the previous one, with what an older client recorded', async () => {
  const c = await sharedIndex(), base = 'https://new.test';
  try {
    await c.write({otherBase: other.legacy, otherAttemptAt: c.attempt, otherNextCheckAt: c.later, otherFailures: 2});
    assert.equal((await c.reader(base)({refresh: true})).status, 'published');
    const after = await c.index();
    assert.equal(after.base, base);
    assert.equal(after.sources[c.base].publicationId, c.state.publicationId);
    assert.deepEqual(after.sources[other.failing], c.sources[other.failing]);
    assert.deepEqual(after.sources[other.legacy], {base: other.legacy, lastAttemptAt: c.attempt, nextCheckAt: c.later, failures: 2});
    assert.ok(await diskCache({dir: c.dir, base: c.base}).load(), 'the previous source can no longer be read');
  } finally {
    await rm(c.dir, {recursive: true, force: true});
  }
});
