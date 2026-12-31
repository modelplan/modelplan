import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {encodePublicJSON, publicContentHash, verifyClientDigest} from '../public-reader.mjs';

// client-v1.7 (modelplans #781, design A'): efforts[].ability becomes the cross-model abilityIndex and every effort
// also carries abilityWithinModel, the within-model chain that step differences read. Built from the v1.6 example.
const example = readFileSync(new URL('../../testdata/client-v1.6/example.json', import.meta.url), 'utf8');

async function publication(edit = () => {}) {
  const components = Object.fromEntries(await Promise.all(
    ['methods', 'registry', 'models', 'plans', 'rules', 'news', 'calendar'].map(async kind => [
      kind, {schemaVersion: 1, hash: await publicContentHash(encodePublicJSON({synthetic: kind})), bytes: 2},
    ]),
  ));
  const component = {
    schemaVersion: 1, kind: 'client', evidence: [],
    dependencies: Object.fromEntries(['models', 'registry', 'rules', 'calendar'].map(kind => [kind, components[kind].hash])),
    data: JSON.parse(example),
  };
  edit(component.data);
  const bytes = encodePublicJSON(component);
  components.client = {schemaVersion: 1, hash: await publicContentHash(bytes), bytes: bytes.length};
  const identity = {
    schemaVersion: 1, comparisonVersion: 'synthetic-comparison-v1',
    methods: {index: 'unified-v03-estimator-0.1.0-internal', recommendation: 'balanced-coding-absolute-v4'},
    components,
  };
  const manifest = {
    ...identity, publicationId: (await publicContentHash(encodePublicJSON(identity))).slice(0, 24), publishedAt: '2026-11-21T00:00:00Z',
  };
  return {manifest, component};
}
const rejects = async (edit, code) => {
  const value = await publication(edit);
  await assert.rejects(() => verifyClientDigest(value), error => {
    assert.ok(error.validationIssues?.some(issue => issue.message === code), JSON.stringify(error.validationIssues ?? error.message));
    return true;
  });
};
const efforts = d => d.models.flatMap(m => m.efforts);
// The v1.6 ability was the chain: keep it as abilityWithinModel and publish a cross-model value as ability.
const v17 = d => {
  d.projectionVersion = 'client-v1.7';
  for (const e of efforts(d)) {
    e.abilityWithinModel = e.abilityBasis === 'abilityWithinModel' ? e.ability : null;
    if (e.abilityBasis === 'abilityWithinModel') {
      e.abilityBasis = 'abilityIndex';
      if (e.ability !== null) e.ability += 0.5;
    }
  }
};

function withEarlierScore(d, effort = 'medium') {
  v17(d);
  const score = {version: 'example-v1', asOf: '2026-10-15', ability: 42, effort};
  d.earlierScores = {'astra-6.2': score};
  return score;
}

test('an earlier score is accepted with its effort and without one, beside an unchanged pending row', async () => {
  const absent = await publication(v17);
  await verifyClientDigest(absent);
  assert.equal(absent.component.data.earlierScores, undefined);
  for (const effort of ['medium', null]) {
    const value = await publication(d => withEarlierScore(d, effort));
    await verifyClientDigest(value);
    assert.deepEqual(value.component.data.models, absent.component.data.models);
    assert.equal(value.component.data.earlierScores['astra-6.2'].effort, effort);
  }
});

test('an earlier score needs a published model, a calendar day and exactly its four fields', async () => {
  for (const edit of [
    (d, s) => { d.earlierScores.unknown = s; },
    (d, s) => { s.asOf = '2026-02-30'; },
    (d, s) => { s.asOf = '2026-10-15T00:00:00Z'; },
    (d, s) => { s.extra = true; },
    (d, s) => { s.cost = 1; },
    (d, s) => { s.version = ''; },
    (d, s) => { s.effort = ''; },
    (d, s) => { s.ability = null; },
    (d, s) => { s.ability = '42'; },
    (d, s) => { delete s.version; },
    (d, s) => { delete s.asOf; },
    (d, s) => { delete s.ability; },
    (d, s) => { delete s.effort; },
    d => { d.earlierScores = []; },
    d => { d.earlierScores = null; },
  ]) {
    const value = await publication(d => edit(d, withEarlierScore(d)));
    await assert.rejects(() => verifyClientDigest(value), error => !!error.validationIssues?.length, String(edit));
  }
  // An object literal cannot spell an own "__proto__" key; a parsed one can.
  await rejects(d => { d.earlierScores = JSON.parse(`{"__proto__":${JSON.stringify(withEarlierScore(d))}}`); },
    'invalid_client_earlier_score');
});

// The released reader is read from its tag, so this needs the repository's tags (git fetch --tags).
test('the reader released in v0.5.100 accepts a publication with earlier scores and ignores them', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-v0.5.100-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  writeFileSync(join(dir, 'public-reader.mjs'), execFileSync('git', ['show', 'v0.5.100:reader/public-reader.mjs'],
    {cwd: fileURLToPath(new URL('..', import.meta.url)), maxBuffer: 16 * 1024 * 1024}));
  symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), join(dir, 'node_modules'), 'junction');
  const released = await import(pathToFileURL(join(dir, 'public-reader.mjs')).href);
  assert.notEqual(released.verifyClientDigest, verifyClientDigest);
  for (const effort of ['medium', null]) await released.verifyClientDigest(await publication(d => withEarlierScore(d, effort)));
  // It does not read the key at all, so not even a value this reader rejects stops it.
  await released.verifyClientDigest(await publication(d => { v17(d); d.earlierScores = 'unread'; }));
  // The control: that reader is still strict where it reads, so its acceptance above means something.
  await assert.rejects(async () => released.verifyClientDigest(await publication(d => {
    withEarlierScore(d);
    d.models[0].earlierScore = d.earlierScores['astra-6.2'];
  })), error => !!error.validationIssues?.length);
});

test('a client-v1.7 digest verifies with abilityIndex abilities and the chain on every effort', async () => {
  const value = await publication(v17);
  await verifyClientDigest(value);
  const d = value.component.data;
  assert.ok(efforts(d).length > 0 && efforts(d).every(e => e.abilityWithinModel !== undefined));
  assert.ok(efforts(d).some(e => e.abilityBasis === 'abilityIndex'));
  // A missing bridge is null, not absent.
  await verifyClientDigest(await publication(d => { v17(d); efforts(d)[0].abilityWithinModel = null; }));
});

test('below client-v1.7 neither the abilityIndex basis nor the chain field is accepted', async () => {
  await verifyClientDigest(await publication());
  await rejects(d => { efforts(d)[0].abilityBasis = 'abilityIndex'; }, 'invalid_client_v17_projection');
  await rejects(d => { efforts(d)[0].abilityWithinModel = efforts(d)[0].ability; }, 'invalid_client_v17_projection');
});

test('from client-v1.7 every effort carries the chain and none is on the chain basis', async () => {
  await rejects(d => { v17(d); delete efforts(d)[0].abilityWithinModel; }, 'invalid_client_v17_projection');
  await rejects(d => { v17(d); efforts(d)[0].abilityBasis = 'abilityWithinModel'; }, 'invalid_client_v17_projection');
  for (const v of ['1', Number.NaN, true])
    await assert.rejects(async () => verifyClientDigest(await publication(d => { v17(d); efforts(d)[0].abilityWithinModel = v; })));
  await assert.rejects(async () => verifyClientDigest(await publication(d => { v17(d); efforts(d)[0].abilityBasis = 'chain'; })));
});
