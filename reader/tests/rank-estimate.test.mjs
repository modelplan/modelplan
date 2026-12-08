import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {encodePublicJSON, publicContentHash, verifyClientDigest} from '../public-reader.mjs';

// D616 (modelplans #716): from client-v1.7 a single-configuration model may carry rankEstimate, the estimated
// score the producer ranks it at. The reader validates the published verdict; it never computes or re-ranks.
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
    ...identity, publicationId: (await publicContentHash(encodePublicJSON(identity))).slice(0, 24), publishedAt: '2026-12-08T00:00:00Z',
  };
  return {manifest, component};
}
const rejects = async (edit, code) => {
  const value = await publication(edit);
  await assert.rejects(() => verifyClientDigest(value), error => {
    assert.ok(error.validationIssues?.some(issue => issue.message === code || issue.code === code), JSON.stringify(error.validationIssues ?? error.message));
    return true;
  });
};
const v17 = d => {
  d.projectionVersion = 'client-v1.7';
  for (const e of d.models.flatMap(m => m.efforts)) {
    e.abilityWithinModel = e.abilityBasis === 'abilityWithinModel' ? e.ability : null;
    if (e.abilityBasis === 'abilityWithinModel') e.abilityBasis = 'abilityIndex';
  }
};
// The first model with a scored ★, published as a single configuration ranked at an estimate 5 points under it.
const target = d => d.models.find(m => typeof m.efforts.find(e => e.effort === m.recommended)?.ability === 'number');
const star = m => m.efforts.find(e => e.effort === m.recommended);
const estimated = (patch = () => {}) => d => {
  v17(d);
  const m = target(d);
  m.recommendationBasis = 'single-configuration';
  m.rankEstimate = {ability: Math.max(0, star(m).ability - 5), basis: 'population'};
  patch(m, d);
};

test('a client-v1.7 single-configuration model may carry a rank estimate', async () => {
  const value = await publication(estimated());
  await verifyClientDigest(value);
  const m = target(value.component.data);
  assert.equal(m.rankEstimate.basis, 'population');
});

test('the same-model basis and an assumed-highest ★ are accepted; publications without the field still verify', async () => {
  await verifyClientDigest(await publication(estimated(m => { m.recommendationBasis = 'assumed-highest'; m.rankEstimate.basis = 'same-model'; })));
  await verifyClientDigest(await publication(v17));
});

test('a rank estimate is rejected below client-v1.7, on a balanced ★, above the measured ★ or in another shape', async () => {
  await rejects(estimated((m, d) => { d.projectionVersion = 'client-v1.6'; for (const e of d.models.flatMap(x => x.efforts)) { delete e.abilityWithinModel; if (e.abilityBasis === 'abilityIndex') e.abilityBasis = 'abilityWithinModel'; } }), 'invalid_client_rank_estimate');
  await rejects(estimated(m => { m.recommendationBasis = 'balanced'; }), 'invalid_client_rank_estimate');
  await rejects(estimated(m => { m.rankEstimate.ability = star(m).ability + 1; }), 'invalid_client_rank_estimate');
  await rejects(estimated(m => { m.rankEstimate.basis = 'vendor'; }), 'invalid_value');
  await rejects(estimated(m => { m.rankEstimate.gap = 5; }), 'unrecognized_keys');
});

test('a client-v1.7 single-configuration model may carry a star setting label; elsewhere it is rejected', async () => {
  const value = await publication(estimated(m => { m.starSetting = 'top-only'; }));
  await verifyClientDigest(value);
  assert.equal(target(value.component.data).starSetting, 'top-only');
  await rejects(estimated(m => { m.starSetting = 'top-only'; m.recommendationBasis = 'balanced'; delete m.rankEstimate; }), 'invalid_client_star_setting');
  await rejects(estimated(m => { m.starSetting = 'maybe'; }), 'invalid_value');
});
