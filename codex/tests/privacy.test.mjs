import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createReader } from '../data.mjs';
import { encodePublicJSON, publicContentHash } from '../lib/client-reader.mjs';
import { pickCodex } from '../quota.mjs';
process.env.MODELPLAN_SERVER_NO_MAIN = '1';
const { makeServer } = await import('../server.mjs');

const v = JSON.parse(await readFile(new URL('./fixtures/client-publication.json', import.meta.url)));
const expected = JSON.parse(await readFile(new URL('../../cli/internal/quota/testdata/expected.json', import.meta.url), 'utf8'));
const mb = encodePublicJSON(v.manifest), cb = encodePublicJSON(v.component), mh = await publicContentHash(mb);
const fetcher = async input => {
  const path = new URL(input).pathname;
  if (path.endsWith('/current.json')) return new Response(JSON.stringify({ schemaVersion: 1, publicationId: v.manifest.publicationId, manifestHash: mh, promotionId: '11111111-1111-4111-8111-111111111111' }));
  if (path.endsWith('/manifest.json')) return new Response(mb);
  if (path === `/publications/objects/${v.manifest.components.client.hash}.json`) return new Response(cb);
  throw Error('unexpected ' + path);
};

async function connect(t) {
  const calls = { quota: 0, advice: 0, measured: 0 };
  const quota = pickCodex(expected);
  const server = makeServer({
    reader: createReader({ cacheDir: await mkdtemp(join(tmpdir(), 'mp-priv-')), fetcher }),
    readQuota: async () => { calls.quota++; return quota; },
    readAdvice: async () => { calls.advice++; return { status: 'ok', events: [{ severity: 'info', text: { en: 'secret hint' } }] }; },
    readMeasured: async () => { calls.measured++; return { status: 'ok', rows: [] }; },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'privacy-test', version: '0' });
  await Promise.all([server.connect(a), client.connect(b)]);
  t.after(() => client.close());
  return { client, calls, quota };
}

test('get_model_dashboard returns publication data only by default and never reads local usage', async t => {
  const { client, calls, quota } = await connect(t);
  const r = await client.callTool({ name: 'get_model_dashboard', arguments: { lang: 'en' } });
  assert.equal(r.isError, undefined, r.content?.[0]?.text);
  assert.equal(calls.quota + calls.advice + calls.measured, 0);
  assert.equal(r.structuredContent.includesMyUsage, false);
  assert.equal(r.structuredContent.quota.account, null);
  assert.deepEqual(r.structuredContent.quota.others, []);
  assert.deepEqual(r.structuredContent.advice.events, []);
  assert.ok(r.structuredContent.models.length > 0);
  const all = JSON.stringify(r);
  assert.ok(!all.includes('secret hint'));
  assert.ok(!all.includes(String(quota.account.windows[0].usedPercent) + '% used'));
});

test('include_my_usage: true adds the user quota, and the description says so plainly', async t => {
  const { client, calls } = await connect(t);
  const r = await client.callTool({ name: 'get_model_dashboard', arguments: { lang: 'en', include_my_usage: true } });
  assert.equal(r.isError, undefined, r.content?.[0]?.text);
  assert.equal(calls.quota, 1);
  assert.equal(r.structuredContent.includesMyUsage, true);
  assert.ok(r.structuredContent.quota.account.windows.length > 0);
  assert.match(r.content.map(c => c.text).join('\n'), /5h 72% used/);
  const tool = (await client.listTools()).tools.find(x => x.name === 'get_model_dashboard');
  assert.match(tool.description, /include_my_usage: true/);
  assert.match(tool.description, /into this conversation/);
  assert.doesNotMatch(tool.description, /never sent anywhere/);
});

test('the user-facing card keeps showing the user quota and says it enters the conversation', async t => {
  const { client, calls } = await connect(t);
  const r = await client.callTool({ name: 'open_model_dashboard', arguments: {} });
  assert.equal(calls.quota, 1);
  assert.equal(r.structuredContent.includesMyUsage, true);
  const tool = (await client.listTools()).tools.find(x => x.name === 'open_model_dashboard');
  assert.match(tool.description, /puts the user's own quota into the conversation/);
});
