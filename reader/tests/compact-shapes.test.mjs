import test from 'node:test';
import assert from 'node:assert/strict';
import {calendarEventUid, normalizePublicComponentData, validatePublicComponent} from '../public-reader.mjs';

const event=(id,extra={})=>({id,...extra,sequence:0,start:'2026-12-01T00:00:00Z',end:'2026-12-01T01:00:00Z',title:'t',kind:'peak',multiplier:2,eligibility:'eligible',sourceUrl:'',status:'CONFIRMED',description:'',ruleIds:['r'],lastModified:'2026-12-01T00:00:00Z'});
const view=(language,events)=>({provider:'zai',language,context:null,timezone:'Asia/Shanghai',from:'2026-12-01T00:00:00Z',to:'2026-12-08T00:00:00Z',events,announcements:[],notes:[],sources:[]});
const calendar=(events)=>({from:'2026-12-01T00:00:00Z',to:'2026-12-08T00:00:00Z',providers:{zai:{zh:view('zh',events),en:view('en',events)}}});
const manifest={components:{plans:{hash:'a'.repeat(64)},rules:{hash:'b'.repeat(64)},calendar:{schemaVersion:2}}};
const component=(data)=>({schemaVersion:2,kind:'calendar',dependencies:{plans:'a'.repeat(64),rules:'b'.repeat(64)},evidence:[],data});

test('calendar uid: published uid is kept, an omitted uid is id + @modelplan.ai',()=>{
 assert.equal(calendarEventUid({id:'e1',uid:'custom'}),'custom');
 assert.equal(calendarEventUid({id:'e1'}),'e1@modelplan.ai');
 const old=calendar([event('e1',{uid:'e1@modelplan.ai'}),event('e2',{uid:'x@y'})]);
 const compact=calendar([event('e1'),event('e2',{uid:'x@y'})]);
 assert.deepEqual(normalizePublicComponentData('calendar',old),old);
 const out=normalizePublicComponentData('calendar',compact);
 assert.equal(JSON.stringify(out.providers.zai.en.events[0]),JSON.stringify(old.providers.zai.en.events[0]),'key order is today\'s');
 assert.deepEqual(out.providers.zai.zh.events.map(e=>e.uid),['e1@modelplan.ai','x@y']);
 assert.equal(compact.providers.zai.en.events[0].uid,undefined,'input is not mutated');
});
test('calendar components validate in both shapes, and still reject a bad event',()=>{
 for(const events of [[event('e1',{uid:'e1@modelplan.ai'})],[event('e1')]])
  assert.doesNotThrow(()=>validatePublicComponent('calendar',component(calendar(events)),manifest));
 const bad=event('e1');bad.end=bad.start;
 assert.throws(()=>validatePublicComponent('calendar',component(calendar([bad])),manifest));
});

const rows=[
 {id:'modelsdev:a:m1',mappingStatus:'explicit-source-link',evidence:{source:'modelsdev'},provider:'a',sourceModelId:'m1',modelId:'modelsdev:x/m1',price:{text:{input:{price:1}}},priceUnit:'USD/million tokens'},
 {id:'modelsdev:b:p/m2',mappingStatus:'explicit-source-link',evidence:{source:'modelsdev'},provider:'b',sourceModelId:'p/m2',modelId:null,price:null,priceUnit:'USD/million tokens'},
];
const table=(over={})=>({format:'service-table-v1',keys:['id','mappingStatus','evidence','provider','sourceModelId','modelId','price','priceUnit'],
 constants:{mappingStatus:'explicit-source-link',priceUnit:'USD/million tokens'},derived:{id:'modelsdev:{provider}:{sourceModelId}'},
 columns:['evidence','provider','sourceModelId','modelId','price'],rows:rows.map(r=>[r.evidence,r.provider,r.sourceModelId,r.modelId,r.price]),...over});
const registry = services => ({
  revision: 'r', developers: [], releases: [], codingRecords: [], codingArchiveDays: 0,
  defaultPolicy: {defaultDevelopers: [], lineagesByDeveloper: {}}, providers: [], planAliases: {}, versions: [],
  catalog: {entries: [], models: [], configurations: [], services},
});
const registryManifest = {components: {registry: {schemaVersion: 1}}};
const validateRegistry = data => validatePublicComponent(
  'registry', {schemaVersion: 1, kind: 'registry', dependencies: {}, evidence: [], data}, registryManifest,
);

test('registry catalog.services: service-table-v1 decodes to today\'s rows, key order included',()=>{
 for (const services of [rows, table()]) assert.doesNotThrow(() => validateRegistry(registry(services)));
 const out=normalizePublicComponentData('registry',registry(table()));
 assert.equal(JSON.stringify(out.catalog.services),JSON.stringify(rows));
 assert.deepEqual(out.catalog.entries,[]);
 const old=registry(rows);
 assert.equal(normalizePublicComponentData('registry',old),old,'row arrays pass through untouched');
 assert.equal(normalizePublicComponentData('rules',{x:1}).x,1);
});
test('registry catalog.services: malformed tables are rejected',()=>{
 const bad=[table({format:'service-table-v2'}),table({rows:[['x']]}),table({keys:['id']}),table({derived:{id:'{missing}'}}),table({derived:{id:'{missing}'},rows:[]}),
  table({columns:['__proto__','provider','sourceModelId','modelId','price']}),{...table(),extra:1}];
 for(const t of bad)assert.throws(()=>normalizePublicComponentData('registry',registry(t)),/publication_invalid_registry/);
});
test('a service table cannot carry a field the array form rejects, with or without rows',()=>{
 const hidden=['apiKey',...table().keys];
 for(const over of [{columns:['apiKey',...table().columns],rows:rows.map(r=>['x',r.evidence,r.provider,r.sourceModelId,r.modelId,r.price])},{columns:['apiKey',...table().columns],rows:[]},{derived:{...table().derived,apiKey:'{provider}'}}])
  assert.throws(()=>validateRegistry(registry(table({keys:hidden,...over}))),/publication_private_field/);
});
test('a kind without a schema is refused by name, not by a TypeError',()=>{
 const kind='calendar-week-2026-12-14';
 assert.throws(()=>validatePublicComponent(kind,{...component(calendar([event('e1')])),kind,dependencies:{}},{components:{...manifest.components,[kind]:{schemaVersion:2}}}),/publication_incompatible_component/);
 assert.equal(normalizePublicComponentData(kind,calendar([event('e1')])).providers.zai.en.events[0].uid,'e1@modelplan.ai');
});

test('the registry keeps provisional aliases with future harness keys and enforces their wire types', () => {
  const alias = {
    modelId: 'model', sourceModelId: 'source', harnessIds: {api: [], 'claude-code': [], codex: [], future: ['id']},
    sourceUrls: [], qualification: 'synthetic', requiredEndpoints: {}, provisional: true,
  };
  const data = registry(rows);
  data.clientAliases = {revision: 'r', checkedAt: '2026-12-03', records: [alias]};
  assert.doesNotThrow(() => validateRegistry(data));
  alias.provisional = 'true';
  assert.throws(() => validateRegistry(data), /publication_invalid_data_registry/);
});
