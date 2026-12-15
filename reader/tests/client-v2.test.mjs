import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ClientDataReader, encodePublicJSON, publicContentHash} from '../public-reader.mjs';

// cli/internal/digest/testdata/client-v2-packed.json is the codex fixture's client component packed by the
// producer's record codec, so this checks the reader against the producer's bytes, not against itself.
const fixture=JSON.parse(await readFile(new URL('../../codex/tests/fixtures/client-publication.json',import.meta.url),'utf8'));
const packedBytes=new Uint8Array(await readFile(new URL('../../cli/internal/digest/testdata/client-v2-packed.json',import.meta.url)));

async function serve(body,refVersion){
 const {schemaVersion,comparisonVersion,methods}=fixture.manifest;
 const components={...fixture.manifest.components,client:{schemaVersion:refVersion,hash:await publicContentHash(body),bytes:body.length}};
 const publicationId=(await publicContentHash(encodePublicJSON({schemaVersion,comparisonVersion,methods,components}))).slice(0,24);
 const manifest={...fixture.manifest,components,publicationId},mb=encodePublicJSON(manifest),paths=[];
 const fetcher=async input=>{const path=new URL(input).pathname;paths.push(path);
  if(path.endsWith('/current.json'))return new Response(JSON.stringify({schemaVersion:1,publicationId,manifestHash:await publicContentHash(mb)}));
  if(path.endsWith('/manifest.json'))return new Response(mb);
  if(path===`/publications/objects/${components.client.hash}.json`)return new Response(body);
  throw Error('unexpected download: '+path);
 };
 return {fetcher,paths,publicationId};
}

test('a schemaVersion 2 client reads as the same data and verifies again from the cache',async()=>{
 const {fetcher,paths,publicationId}=await serve(packedBytes,2);
 let saved=null;
 const cache={load:async()=>saved,save:async v=>{saved=structuredClone(v);}};
 const r=await new ClientDataReader({baseUrl:'https://example.test/',fetcher,cache}).refresh();
 assert.equal(r.state,'current',r.errorCode);
 assert.equal(r.digest.manifest.publicationId,publicationId);
 assert.equal(r.digest.component.schemaVersion,2);
 assert.deepEqual(r.digest.component.data,fixture.component.data);
 assert.equal(JSON.stringify(r.digest.component.data),JSON.stringify(fixture.component.data),'key order is kept');
 assert.ok(saved);
 // A new process verifies the cached digest (re-packed to the published hash) and needs no object download.
 paths.length=0;
 const again=await new ClientDataReader({baseUrl:'https://example.test/',fetcher,cache}).refresh();
 assert.equal(again.state,'current',again.errorCode);
 assert.ok(!paths.some(p=>p.includes('/objects/')),'cached schemaVersion 2 digest failed verification');
});

test('a schemaVersion 1 client still reads',async()=>{
 const {fetcher}=await serve(encodePublicJSON(fixture.component),1);
 const r=await new ClientDataReader({baseUrl:'https://example.test/',fetcher}).refresh();
 assert.equal(r.state,'current',r.errorCode);
 assert.deepEqual(r.digest.component.data,fixture.component.data);
});

test('the client body must carry the schemaVersion its manifest reference names',async()=>{
 for(const [body,ref] of [[packedBytes,1],[encodePublicJSON(fixture.component),2]]){
  const {fetcher}=await serve(body,ref);
  const r=await new ClientDataReader({baseUrl:'https://example.test/',fetcher}).refresh();
  assert.equal(r.state,'unavailable');
  assert.equal(r.errorCode,'publication_incompatible_component');
 }
});

test('a malformed or non-canonical record table is rejected',async()=>{
 const packed=JSON.parse(new TextDecoder().decode(packedBytes));
 const variants={
  // An unused record decodes but cannot be the producer's packing: re-packing misses the published hash.
  publication_client_hash_mismatch:{...packed,data:{...packed.data,records:[...packed.data.records,{o:[0,...packed.data.shapes[0].map(()=>null)]}]}},
  publication_invalid_record_table:{...packed,data:{...packed.data,data:{r:packed.data.records.length}}},
  publication_private_field:{...packed,data:{...packed.data,shapes:[...packed.data.shapes,['apiKey']]}},
 };
 for(const [code,value] of Object.entries(variants)){
  const {fetcher}=await serve(encodePublicJSON(value),2);
  const r=await new ClientDataReader({baseUrl:'https://example.test/',fetcher}).refresh();
  assert.equal(r.state,'unavailable');
  assert.equal(r.errorCode,code);
 }
});
