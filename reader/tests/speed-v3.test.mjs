import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {encodePublicJSON, publicContentHash, validateComponent, verifyClientDigest} from '../public-reader.mjs';

// Synthetic data only: no value here comes from a source.
const at = '2026-12-20T00:00:00Z', hash = 'a'.repeat(64);
const base = {
  unit: 'output_tokens_per_second', observedAt: at, firstObservedAt: at, source: 'synthetic', sourceUrl: 'https://example.test/speed',
  sourceSnapshotId: 'synthetic-1', configurationId: 'synthetic-config', claim: false, channel: 'api', status: 'available', reason: null, stale: false,
};
const row = {channel: 'api', source: 'artificial-analysis', unit: 'output_tokens_per_second', claim: false, configurationId: 'synthetic-config',
  status: 'available', observedAt: at, firstObservedAt: at, sourceSnapshotHash: hash};
const medianRow = {...row, value: 100, field: 'median_output_tokens_per_second'};
const v3Row = {...row, value: 80, field: 'performance_v3.mean_output_tokens_per_second', statistic: 'source-reported-end-to-end-mean', windowDays: 5};
const median = {...base, value: 100, statistic: 'source-reported-median', tokenBasis: 'source-defined-output',
  sourceField: 'median_output_tokens_per_second', history: [medianRow]};
const v3 = {...base, value: 80, statistic: 'source-reported-end-to-end-mean', windowDays: 5, tokenBasis: 'output-including-reasoning',
  sourceField: 'performance_v3.mean_output_tokens_per_second', history: [v3Row]};
const diagnostics = {taskTimeQuantile: 0.5, throughputQuantile: 0.5, throughputVsMedian: 1, populationId: 'synthetic', reason: null};

function validate(speed) {
  const indexMetrics = {
    methodId: 'unified-v03-estimator-0.1.0-internal', abilityIndex: 1, expenseMultiplier: 1, taskTimeMultiplier: 1, taskSeconds: 1,
    taskSource: null, taskBoundary: null, taskCohort: null, taskReferenceSeconds: null, taskSourceUrl: null, basis: 'synthetic',
    completeness: {ability: 1, expense: 1, taskTime: 1}, sources: [], effortGains: {}, expenseRatios: {}, ...speed,
  };
  const dataset = {mode: 'index', timeMetric: 'task_duration', statistic: 'mean', updatedAt: at, models: [{
    id: 'synthetic-model', family: 'other', name: 'Synthetic', subtitle: '', color: 'synthetic', recommended: null,
    efforts: [{effort: 'medium', label: 'Medium', capability: 1, cost: 1, time: 1, available: true, indexMetrics}],
  }]};
  const data = {index: dataset, legacy: {...dataset, models: []}, publicModels: [], configurations: [],
    metrics: {profiles: [{modelId: 'synthetic-model', name: 'Synthetic', recommended: null, configurations: [{...indexMetrics, effort: 'medium'}]}]}};
  const components = Object.fromEntries(['registry', 'methods', 'models'].map(kind => [kind, {schemaVersion: 1, hash, bytes: 2}]));
  validateComponent('models', {schemaVersion: 1, kind: 'models', evidence: [], dependencies: {registry: hash, methods: hash}, data}, {components});
}
const rejected = (speed, part) => assert.throws(() => validate(speed), error => {
  assert.equal(error.message, 'publication_invalid_data_models');
  // Both places that carry indexMetrics reject it, for the expected reason.
  const hits = error.validationIssues.filter(i => i.path.includes(part) || i.message === part);
  assert.ok(hits.some(i => i.path.startsWith('index.')) && hits.some(i => i.path.startsWith('metrics.')), JSON.stringify(error.validationIssues));
  return true;
});

test('the old median shape, the v3 measure, both and neither validate', () => {
  for (const speed of [{}, {outputThroughput: median}, {outputThroughputV3: v3}, {outputThroughput: median, outputThroughputV3: v3},
    {outputThroughputV3: {...v3, value: null, status: 'missing', reason: 'synthetic gap', history: []}}]) validate(speed);
});

test('a v3 value is rejected under the median field, whole or by any single name', () => {
  rejected({outputThroughput: v3}, 'outputThroughput');
  for (const key of ['statistic', 'tokenBasis', 'sourceField']) rejected({outputThroughput: {...median, [key]: v3[key]}}, `outputThroughput.${key}`);
  rejected({outputThroughputV3: median}, 'outputThroughputV3');
});

test('the v3 measure must state its statistic, window, token basis and source field', () => {
  for (const key of ['statistic', 'windowDays', 'tokenBasis', 'sourceField']) {
    const {[key]: _, ...missing} = v3;
    rejected({outputThroughputV3: missing}, `outputThroughputV3.${key}`);
  }
  rejected({outputThroughputV3: {...v3, windowDays: 7}}, 'outputThroughputV3.windowDays');
  rejected({outputThroughputV3: {...v3, value: null}}, 'outputThroughputV3');
  rejected({outputThroughputV3: {...v3, note: 'unknown field'}}, 'outputThroughputV3');
});

test('the median and v3 histories never join', () => {
  rejected({outputThroughput: {...median, history: [medianRow, v3Row]}}, 'outputThroughput.history.1');
  rejected({outputThroughputV3: {...v3, history: [v3Row, medianRow]}}, 'outputThroughputV3.history.1');
  rejected({outputThroughputV3: {...v3, history: [{...v3Row, configurationId: 'another-config'}]}}, 'outputThroughputV3');
});

test('median diagnostics beside a v3 value need an available median', () => {
  validate({outputThroughput: median, speedDiagnostics: diagnostics});
  validate({outputThroughput: median, outputThroughputV3: v3, speedDiagnostics: diagnostics});
  validate({outputThroughputV3: v3, speedDiagnostics: {...diagnostics, throughputQuantile: null, throughputVsMedian: null}});
  rejected({outputThroughputV3: v3, speedDiagnostics: diagnostics}, 'speed_v3_in_median_diagnostics');
  rejected({outputThroughputV3: v3, speedDiagnostics: {...diagnostics, throughputQuantile: null},
    outputThroughput: {...median, value: null, status: 'missing'}}, 'speed_v3_in_median_diagnostics');
});

test('an index metric field a reader does not know is ignored, so readers released before v3 accept it', () => {
  validate({outputThroughput: median, outputThroughputFuture: {statistic: 'synthetic-future-measure'}});
});

test('the client component carries no v3 speed: its efforts reject the field', async () => {
  const v = JSON.parse(await readFile(new URL('../../codex/tests/fixtures/client-publication.json', import.meta.url), 'utf8'));
  await verifyClientDigest(v);
  v.component.data.models[0].efforts[0].outputThroughputV3 = v3;
  const bytes = encodePublicJSON(v.component);
  v.manifest.components.client = {schemaVersion: 1, hash: await publicContentHash(bytes), bytes: bytes.length};
  const {schemaVersion, comparisonVersion, methods, components} = v.manifest;
  v.manifest.publicationId = (await publicContentHash(encodePublicJSON({schemaVersion, comparisonVersion, methods, components}))).slice(0, 24);
  await assert.rejects(() => verifyClientDigest(v), error => error.message === 'publication_invalid_data_client'
    && error.validationIssues.some(i => i.code === 'unrecognized_keys' && i.path === 'models.0.efforts.0'));
});
