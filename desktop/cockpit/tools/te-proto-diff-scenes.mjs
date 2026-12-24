// SPDX-License-Identifier: MIT
// Scene fixtures of the TE prototype diff tool (D766), derived from tests/cockpit/browser/te-deck.spec.mjs and te-alerts.spec.mjs.
import { acceptanceFixture, NOW } from '../../tests/cockpit/acceptance-fixture.mjs';
import { sampleWithDetails } from '../../tests/cockpit/fixture.mjs';

export { NOW };

const readings = () => acceptanceFixture().data;

function models() {
  const data = readings();
  const ref = data.subscriptions[0].subscriptionRef;
  const [alpha, bravo] = data.details.publication.models;
  alpha.efforts[0].time = 60; alpha.efforts[1].time = 120; bravo.efforts[0].time = 90;
  data.details.recentSessions = [
    { sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: alpha.id, effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:55:00Z', totalTokens: 4000 },
    { sessionRef: '00000000000000a2', subscriptionRef: ref, source: 'codex', model: bravo.id, effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T11:50:00Z', totalTokens: 3000 },
  ];
  data.details.publishedModels = ['Charlie', 'Delta'].map((name, index) => ({ ...bravo, id: 'extra-' + index, name }));
  for (const [index, model] of data.details.publishedModels.entries()) {
    data.details.recentSessions.push({ ...data.details.recentSessions[1], sessionRef: '00000000000000b' + index, model: model.id, totalTokens: 2000 - index * 1000 });
  }
  return data;
}

// The #2487 edge scenarios (tests/cockpit/te-edge-fixture.mjs) and their native captures keep their own readings.
function edgeBase() {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: 'model-a',
    effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:59:00Z', totalTokens: 1000 }];
  for (const [index, row] of data.projection.rows.entries()) {
    const stamp = '2026-11-04T11:55:00Z';
    row.expiresAt = null; row.state = 'fresh';
    for (const account of row.accounts) {
      account.observedAt = stamp; account.freshUntil = '2026-11-04T13:00:00Z'; account.valueState = 'current';
      const seed = account.windows[0];
      account.windows = [
        { ...seed, id: 'five', role: 'session', durationSeconds: 18_000, label: { en: '5 hours', zh: '5时' } },
        { ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Week', zh: '周' } },
      ];
      for (const window of account.windows) {
        window.current = true; window.validUntil = account.freshUntil; window.resetsAt = account.freshUntil;
        window.remainingPercent = 79 - index * 19;
      }
    }
  }
  const codex = data.projection.rows[0].accounts[0];
  codex.windows.push({ ...codex.windows[0], id: 'extra', poolKey: 'models', remainingPercent: 0, label: { en: 'Extra model', zh: '专项型号' } });
  const gemini = data.projection.rows[3].accounts[0];
  gemini.windows = [{ ...gemini.windows[0], full: true, remainingPercent: 0 }];
  return data;
}

export const scenes = {
  'edge-base': () => ({ data: edgeBase() }),
  models: () => ({ data: models() }),
  default: () => acceptanceFixture(),
  'six-plans': () => acceptanceFixture('six'),
  consent: () => acceptanceFixture('consent'),
  empty: () => acceptanceFixture('empty'),
  alerts: () => acceptanceFixture('alerts'),
  where: () => acceptanceFixture('where'),
};

// scene mutators
const bucket=(at,source,p,u=0)=>({at,source,pricedTokens:p,unpricedTokens:u,estimatedUsd:p/1e6});
const tokens=total=>({total,input:total,output:0,cacheRead:0,cacheWrite:0,complete:true});
function rich(d){
 const srcs=['codex','claude','cursor','gemini'];const refs=srcs.map((s,i)=>'00000000000000'+(30+i));
 d.subscriptions=refs.map(r=>({...d.subscriptions[0],subscriptionRef:r}));
 d.projection.rows.forEach((r,i)=>{r.accounts[0].subscriptionRef=refs[i]});
 const blank={inputTokens:null,outputTokens:0,cacheReadTokens:null,cacheWriteTokens:null,eligibleRequests:0,observedRequests:0,generationTps:null,cacheHitRatio:null};
 const models=[{model:'model-a',source:'codex',pricedTokens:600000,unpricedTokens:0,estimatedUsd:0.6},{model:'model-b',source:'claude',pricedTokens:9000000,unpricedTokens:0,estimatedUsd:9},{model:'model-a',source:'cursor',pricedTokens:3000000,unpricedTokens:0,estimatedUsd:3},{model:'model-b',source:'gemini',pricedTokens:1500000,unpricedTokens:0,estimatedUsd:1.5}];
 const ranking={attribution:'source',measure:'observed-output-tokens',recent7d:{entities:0,top:[],totalObservedOutputTokens:0},recent30d:{entities:0,top:[],totalObservedOutputTokens:0}};
 const start='2026-11-04T10:01:00Z',last='2026-11-04T11:55:00Z';
 const entry={projectRef:'p1',projectKind:'repo',projectState:'named',projectLabel:'Workshop',model:'model-a',effort:'medium',modelApprox:false,costUsd:null,costState:'unpriced',firstObservedAt:start,lastObservedAt:last,running:false,share:0.25};
 const sessions=srcs.map((s,i)=>({...entry,title:s+' work',sessionRef:'00000000000000b'+i,source:s,subscriptionRef:refs[i],tokens:tokens((4-i)*2000),running:i===1}));
 const project={ref:'p1',label:'Workshop',kind:'repo',tokens:tokens(20000),share:1,sessions:4,running:true,firstObservedAt:start,lastObservedAt:last,model:'model-a',modelApprox:false,effort:'medium',costUsd:null,costState:'unpriced',sources:srcs,subscriptionRefs:refs};
 const other={tokens:tokens(0),costUsd:null,costState:'unpriced',count:0,share:0};
 const today={tokens:tokens(20000),costUsd:null,costState:'unpriced',projectCount:1,sessionCount:4,projects:[project],sessions,otherProjects:other,otherSessions:other,backgroundReview:null};
 d.history={version:1,coverage:'local-history',dailyFrom:'2026-10-06',recordingSince:null,cycles:[],daily:[],hourly:[],sources:srcs,tools:ranking,models:ranking,projects:{recent7d:[],recent30d:[]},
  subscriptions:refs.map((r,i)=>({subscriptionRef:r,sources:[{source:srcs[i],bindingBasis:'source-wide-current-binding',recent7d:blank,recent30d:blank}]})),
  cost:{basis:'api-list-price',currency:'USD',pricesAsOf:null,models:{today:models,recent7d:models,recent30d:models},
   hourly:[bucket('2026-11-04T02:00:00Z','codex',600000,400000),bucket('2026-11-04T08:00:00Z','claude',9000000),bucket('2026-11-04T09:00:00Z','cursor',3000000),bucket('2026-11-04T10:00:00Z','gemini',1500000),bucket('2026-11-04T11:00:00Z','codex',2000000)],
   daily:[bucket('2026-10-30','codex',4000000),bucket('2026-11-01','claude',6000000),bucket('2026-11-03','codex',2000000),bucket('2026-11-04','claude',9000000),bucket('2026-11-04','cursor',3000000)]},
  usage:{measure:'total-tokens',today,recent7d:today,recent30d:today}};
 return d}
export const mutators = { rich };
