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

// Machine-local setup state with values that must never reach the model unless the user opted in.
const LOCAL = { cli: { status: 'ok', source: 'user', path: '/home/secret-user/.local/bin/modelplan', version: '9.9.9', min: '0.0.1', fetchError: null, fetchOff: false },
  hook: { lastRun: '2026-01-02T03:04:05.000Z', version: '0.0.0', definition: 'def-secret', scope: 'machine', trust: 'unknown', current: true, result: 'ok secret-hook-result', lastSuccess: '2026-01-02T03:04:06.000Z' },
  codexbar: { enabled: ['secret-provider'], binary: '/opt/secret/codexbar', pinnedVersion: null, pinned: false, fetch: null, providers: [{ id: 'secret-provider', name: 'Secret Provider', status: 'failed', reason: 'secret-reason', needs: null }] },
  automaticHints: false };
const LOCAL_MARKERS = ['secret-user', 'def-secret', 'secret-hook-result', '2026-01-02T03:04', 'secret-provider', '/opt/secret', 'automaticHints', process.execPath];

async function connect(t) {
  const calls = { quota: 0, advice: 0, measured: 0, setup: 0, update: 0 };
  const quota = pickCodex(expected);
  const server = makeServer({
    reader: createReader({ cacheDir: await mkdtemp(join(tmpdir(), 'mp-priv-')), fetcher }),
    readQuota: async () => { calls.quota++; return quota; },
    readAdvice: async () => { calls.advice++; return { status: 'ok', events: [{ severity: 'info', text: { en: 'secret hint' } }] }; },
    readMeasured: async () => { calls.measured++; return { status: 'ok', rows: [] }; },
    setupStatus: async () => { calls.setup++; return structuredClone(LOCAL); },
    pluginUpdate: async () => { calls.update++; return { running: '0.0.1', installed: '0.0.2' }; },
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

test('get_model_dashboard by default carries no machine-local setup state anywhere in the result', async t => {
  const { client, calls } = await connect(t);
  const r = await client.callTool({ name: 'get_model_dashboard', arguments: { lang: 'en' } });
  assert.equal(r.isError, undefined, r.content?.[0]?.text);
  // Not even read: executable paths, hook activity, the hints preference and CodexBar status stay on the machine.
  assert.equal(calls.setup + calls.update, 0);
  assert.equal(r.structuredContent.setup, null);
  const all = JSON.stringify({ content: r.content, structuredContent: r.structuredContent, meta: r._meta ?? null });
  for (const m of LOCAL_MARKERS) assert.ok(!all.includes(m), 'local value in default result: ' + m);
  // Same for the effort view.
  const model = r.structuredContent.models[0].id;
  const e = await client.callTool({ name: 'get_model_dashboard', arguments: { lang: 'zh', view: 'effort', modelId: model } });
  assert.equal(e.isError, undefined, e.content?.[0]?.text);
  assert.equal(e.structuredContent.setup, null);
  const allE = JSON.stringify(e);
  for (const m of LOCAL_MARKERS) assert.ok(!allE.includes(m), 'local value in effort result: ' + m);
  assert.equal(calls.setup + calls.update, 0);
});

test('setup state follows the same opt-in as the user quota', async t => {
  const { client, calls } = await connect(t);
  const r = await client.callTool({ name: 'get_model_dashboard', arguments: { lang: 'en', include_my_usage: true } });
  assert.equal(calls.setup, 1);
  assert.equal(r.structuredContent.setup.cli.path, LOCAL.cli.path);
  const card = await client.callTool({ name: 'open_model_dashboard', arguments: {} });
  assert.equal(card.structuredContent.setup.hook.lastRun, LOCAL.hook.lastRun);
  assert.deepEqual(card.structuredContent.setup.pluginUpdate, { running: '0.0.1', installed: '0.0.2' });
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
