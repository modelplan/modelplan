import test from 'node:test';
import assert from 'node:assert/strict';
import {validateComponent} from '../public-reader.mjs';

const hash = 'a'.repeat(64);
const url = 'https://example.test/pricing';
const date = '2026-12-20';
const manifest = {components: {registry: {hash}, plans: {schemaVersion: 1}}};

function plans(kinds) {
  const observations = kinds.map((kind, index) => ({
    id: 'row-' + index, entryId: 'entry', upstreamModel: 'model', formalModelId: null, upstreamGeneration: '',
    price: {
      amount: null, currency: 'USD', period: 'month', upstreamAmount: null, monthlyEquivalent: null,
      comparisonMonthlyUsd: null, status: 'upstream-observation',
    },
    economics: {
      monthlyTokens: null, effectiveUsdPerMillionTokens: null, upstreamEffectiveUsdPerMillionTokens: null,
      unmeteredPromotion: false, promotionUntil: null, sharedPool: 'unknown', additiveCapacity: false,
      comparisonEligible: false, diagnostics: [],
    },
    workload: {
      kind, cache: null, input: null, output: null, cacheWrite: null, monthWeeks: null,
      saturatedUsage: true, contextAndEffort: 'source-specific-or-unknown',
    },
    sample: {label: '', kind: '', precision: 'unknown', derivedFrom: ''},
    confidence: 'unknown',
    evidence: {sourceLabel: 'Synthetic', sourceUrl: url, links: [], note: '', observedAt: date, recordHash: hash},
  }));
  const knowledge = {
    schemaVersion: 1, revision: 'synthetic',
    source: {
      id: 'real-api-pricing', name: 'Real API Pricing', url, commit: 'b'.repeat(40), adoptedHash: hash,
      conventionsHash: hash, capturedAt: date, mappingRevision: 'synthetic', parserVersion: 1, attribution: 'Synthetic',
    },
    assumptions: {
      formula: 'synthetic', tokenPolicy: 'synthetic', unmeteredPolicy: 'synthetic', calculationVersion: '1',
      monthWeeks: 4, exchangeRate: {value: 7, units: 'CNY per USD', date, sourceUrl: url},
      capacityMeaning: 'scenario-estimate-at-saturated-usage', confidenceMeaning: 'upstream-evidence-grade-not-probability',
    },
    products: [{id: 'product', name: 'Product', vendor: 'Vendor', category: 'direct'}],
    entries: [{
      id: 'entry', upstreamPlanId: 'plan', productId: 'product', tierGroupId: 'tier', name: 'Plan', nameEn: 'Plan',
      upstreamNames: [], billing: 'subscription', scenario: '', region: 'unknown', generation: '',
      formalPlanId: null, mappingStatus: 'unmapped',
    }],
    observations, changes: [],
    reconciliation: {
      sourceRows: kinds.length, subscriptionRows: kinds.length, apiRows: 0, subscriptionKeys: 1, apiKeys: 0, unmappedEntries: 1,
    },
  };
  return {schemaVersion: 1, kind: 'plans', evidence: [], dependencies: {registry: hash}, data: {plans: [], coverage: [], knowledge}};
}

test('full plans preserve known workloads and read a future label as unknown', () => {
  const kinds = ['standard', 'lowCache', 'anthropic', 'measured', 'unknown', 'gemini', 'geminiHelium', 'futureKind'];
  const component = plans(kinds);
  const result = validateComponent('plans', component, manifest);
  const observations = result.data.knowledge.observations;
  assert.deepEqual(observations.map(row => row.workload.kind), [...kinds.slice(0, -1), 'unknown']);
  assert.equal(component.data.knowledge.observations.at(-1).workload.kind, 'futureKind');
});

test('missing and non-string workload kinds still fail plans validation', () => {
  for (const kind of [undefined, null, 42]) {
    assert.throws(() => validateComponent('plans', plans([kind]), manifest), error =>
      error.message === 'publication_invalid_data_plans' &&
      error.validationIssues.some(issue => issue.path === 'knowledge.observations.0.workload.kind'));
  }
});
