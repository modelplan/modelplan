import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';
import {createReader} from '../data.mjs';import {encodePublicJSON,publicContentHash} from '../lib/client-reader.mjs';
const v=JSON.parse(await readFile(new URL('./fixtures/client-publication.json',import.meta.url)));
async function fixture(t){const dir=await mkdtemp(join(tmpdir(),'mp-client-'));t.after(()=>rm(dir,{recursive:true,force:true}));let time=Date.parse('2026-10-11T09:00:00Z'),mode='good',calls=[];
 let manifest=v.manifest,mb=encodePublicJSON(manifest),cb=encodePublicJSON(v.component),mh=await publicContentHash(mb),etag='"fixture"';
 async function publishB(){
  cb=new Uint8Array(await readFile(new URL('../../cli/internal/digest/testdata/client-v2-packed.json',import.meta.url)));
  const {schemaVersion,comparisonVersion,methods}=v.manifest;
  const components={...v.manifest.components,client:{schemaVersion:2,hash:await publicContentHash(cb),bytes:cb.length}};
  const publicationId=(await publicContentHash(encodePublicJSON({schemaVersion,comparisonVersion,methods,components}))).slice(0,24);
  manifest={...v.manifest,components,publicationId};
  mb=encodePublicJSON(manifest);
  mh=await publicContentHash(mb);
  etag='"B"';
  return publicationId;
 }
 const fetcher=async(input,options)=>{const path=new URL(input).pathname;calls.push({path,headers:options.headers});if(mode==='offline')throw Error('offline');
  if(path.endsWith('/current.json')){
   if(mode==='304'||options.headers['If-None-Match']===etag)return new Response(null,{status:304});
   return new Response(JSON.stringify({schemaVersion:1,publicationId:manifest.publicationId,manifestHash:mh,promotionId:'11111111-1111-4111-8111-111111111111'}),{headers:{etag}});
  }
  if(path.endsWith('/manifest.json'))return new Response(mode==='bad-manifest'?'{}':mb);
  if(path===`/publications/objects/${manifest.components.client.hash}.json`){
   if(mode==='disconnect')throw Error('offline');
   return new Response(mode==='bad-client'?'{}':cb);
  }
  throw Error('Unexpected dependency download: '+path);
 };
 return {dir,calls,publishB,options:{cacheDir:dir,fetcher,now:()=>time},mode:m=>mode=m,advance:()=>time+=600001,rewind:()=>time-=600001};
}
test('a broken download leaves the engine able to fetch the new publication',async t=>{
 const f=await fixture(t),read=createReader(f.options),a=await read();
 const b=await f.publishB();
 f.mode('disconnect');
 const failed=await read({refresh:true});
 assert.equal(failed.status,'last-good');
 assert.equal(failed.publicationId,a.publicationId);
 const state=JSON.parse(await readFile(join(f.dir,'state.json')));
 assert.equal(state.etag,'"fixture"');
 assert.equal(state.etagManifestHash,state.manifestHash);
 f.mode('good');
 // The engine sends the shared index's validator for its verified cache.
 const pointer=await f.options.fetcher('https://modelplan.ai/publications/current.json',{headers:{'If-None-Match':state.etag}});
 assert.equal(pointer.status,200);
 assert.equal((await pointer.json()).publicationId,b);
});
test('a changed manifest hash invalidates the warm projection even for the same publication ID',async t=>{
 const f=await fixture(t),read=createReader(f.options),a=await read();
 const path=join(f.dir,'state.json'),state=JSON.parse(await readFile(path));
 const manifest={...v.manifest,publishedAt:'2026-10-11T08:00:00Z'};
 const bytes=encodePublicJSON(manifest);
 state.manifestHash=await publicContentHash(bytes);
 await writeFile(join(f.dir,'releases',a.publicationId,'manifest.json'),bytes);
 await writeFile(path,JSON.stringify(state));
 const updated=await read();
 assert.equal(updated.publishedAt,manifest.publishedAt);
 assert.equal(f.calls.length,3);
 await read({refresh:true});
 assert.equal(f.calls.at(-1).headers['If-None-Match'],undefined);
});
test('a warm reader follows a second writer and rechecks after the clock moves back',async t=>{
 const f=await fixture(t),first=createReader(f.options),second=createReader(f.options);
 const a=await first();
 f.advance();
 const id=await f.publishB(),b=await second();
 assert.equal(b.publicationId,id);
 assert.notEqual(b.checkedAt,a.checkedAt);
 assert.deepEqual(await first(),b);
 f.rewind();
 const count=f.calls.length;
 const checked=await first();
 assert.equal(f.calls.length,count+1);
 assert.equal(checked.publicationId,id);
 assert.equal(checked.verifiedAt,b.verifiedAt);
 assert.equal(checked.checkedAt,new Date(f.options.now()).toISOString());
});
test('an unbound legacy validator is discarded even if the first check fails',async t=>{
 const f=await fixture(t),read=createReader(f.options);
 await read();
 const path=join(f.dir,'state.json'),state=JSON.parse(await readFile(path));
 delete state.etagManifestHash;
 state.etag='"B"';
 await writeFile(path,JSON.stringify(state));
 f.mode('offline');
 await read({refresh:true});
 assert.equal(f.calls.at(-1).headers['If-None-Match'],undefined);
 assert.equal(JSON.parse(await readFile(path)).etag,undefined);
 f.mode('good');
 await read({refresh:true});
 assert.equal(f.calls.at(-1).headers['If-None-Match'],undefined);
 await createReader(f.options)({refresh:true});
 assert.equal(f.calls.at(-1).headers['If-None-Match'],'"fixture"');
});
test('an unreadable replacement leaves the old digest with its own times',async t=>{
 const f=await fixture(t),read=createReader(f.options),a=await read();
 f.advance();
 await f.publishB();
 await createReader(f.options)();
 const state=JSON.parse(await readFile(join(f.dir,'state.json')));
 await rm(join(f.dir,'objects',state.componentHash+'.json'));
 f.mode('offline');
 const last=await read();
 assert.equal(last.status,'last-good');
 assert.equal(last.publicationId,a.publicationId);
 assert.equal(last.verifiedAt,a.verifiedAt);
 assert.equal(last.checkedAt,a.checkedAt);
});
test('shared verifier downloads only pointer, manifest and client, with coalescing and persistent Go-compatible cache',async t=>{
 const f=await fixture(t),read=createReader(f.options),[a,b]=await Promise.all([read(),read()]);assert.equal(a.publicationId,b.publicationId);assert.equal(f.calls.length,3);assert.equal(a.source,'client');assert.equal(a.units.cost,'usdPerReferenceTask');
 const s=JSON.parse(await readFile(join(f.dir,'state.json')));assert.equal(s.component,'client');assert.equal(s.componentHash,v.manifest.components.client.hash);f.mode('offline');const cold=await createReader(f.options)();assert.equal(cold.publicationId,a.publicationId);assert.equal(f.calls.length,3);
});
test('a failed refresh retains the whole verified digest, original timestamps and published verdicts',async t=>{
 const f=await fixture(t),read=createReader(f.options),a=await read();f.advance();f.mode('offline');const b=await read();assert.equal(b.status,'last-good');assert.equal(b.publicationId,a.publicationId);assert.deepEqual(b.lineup,a.lineup);assert.deepEqual(b.resetFeed,a.resetFeed);assert.equal(b.checkedAt,a.checkedAt);await read();assert.equal(f.calls.length,4);
});
test('the shared reader handles ETag 304 and a corrupt first read never seeds a value',async t=>{
 const f=await fixture(t),read=createReader(f.options);await read();f.advance();f.mode('304');assert.equal((await read()).status,'published');assert.equal(f.calls.at(-1).headers['If-None-Match'],'"fixture"');
 for(const mode of ['bad-client','bad-manifest','offline']){const x=await fixture(t);x.mode(mode);await assert.rejects(createReader(x.options)(),/publication_/);}
});
test('an old models-only cache cannot be used as runtime fallback; corrupted client cache is not served offline',async t=>{
 const f=await fixture(t);await createReader(f.options)();const p=join(f.dir,'state.json'),s=JSON.parse(await readFile(p));await writeFile(join(f.dir,'objects',s.componentHash+'.json'),'bad');f.mode('offline');await assert.rejects(createReader(f.options)({refresh:true}),/publication_/);
 s.component='models';await writeFile(p,JSON.stringify(s));await assert.rejects(createReader(f.options)(),/publication_/);
});
