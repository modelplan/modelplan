import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {ClientDataReader, encodePublicJSON, publicContentHash} from '../public-reader.mjs';

// One published client component, padded to exactly `size` bytes through a model name, served as plain bytes or
// as the storage envelope the producer may use (MPGZ1, declared decoded length).
async function serve(size, {envelope = false, declared} = {}) {
  const v = JSON.parse(await readFile(new URL('../../codex/tests/fixtures/client-publication.json', import.meta.url), 'utf8'));
  const pad = n => { const c = structuredClone(v.component); c.data.models[0].name += 'x'.repeat(n); return encodePublicJSON(c); };
  const cb = pad(size - pad(0).length);
  assert.equal(cb.length, size);
  const {schemaVersion, comparisonVersion, methods} = v.manifest;
  const components = {...v.manifest.components, client: {...v.manifest.components.client, hash: await publicContentHash(cb), bytes: cb.length}};
  const publicationId = (await publicContentHash(encodePublicJSON({schemaVersion, comparisonVersion, methods, components}))).slice(0, 24);
  const mb = encodePublicJSON({...v.manifest, components, publicationId});
  let body = cb;
  if (envelope) {
    const z = gzipSync(cb), head = Buffer.from([77, 80, 71, 90, 49, 0, 0, 0, 0, 0]);
    head.writeUInt32BE(declared ?? cb.length, 6);
    body = new Uint8Array(Buffer.concat([head, z]));
  }
  const fetcher = async input => {
    const path = new URL(input).pathname;
    if (path.endsWith('/current.json')) return new Response(JSON.stringify({schemaVersion: 1, publicationId, manifestHash: await publicContentHash(mb)}));
    if (path.endsWith('/manifest.json')) return new Response(mb);
    if (path === `/publications/objects/${components.client.hash}.json`) return new Response(body);
    throw Error('unexpected download: ' + path);
  };
  return new ClientDataReader({baseUrl: 'https://example.test/', fetcher}).refresh();
}

test('a client component above 250 kB and up to 1 MB is accepted', async () => {
  for (const size of [250_001, 600_000, 1_000_000]) {
    const r = await serve(size);
    assert.equal(r.state, 'current', size + ': ' + r.errorCode);
  }
});

test('a client component above 1 MB is rejected', async () => {
  const r = await serve(1_000_001);
  assert.equal(r.state, 'unavailable');
  assert.equal(r.errorCode, 'publication_object_too_large');
});

test('a compressed client keeps its storage guards under the new cap', async () => {
  const ok = await serve(400_000, {envelope: true});
  assert.equal(ok.state, 'current', ok.errorCode);
  const over = await serve(400_000, {envelope: true, declared: 1_000_001});
  assert.equal(over.state, 'unavailable');
  const wrong = await serve(400_000, {envelope: true, declared: 399_999});
  assert.equal(wrong.state, 'unavailable');
});
