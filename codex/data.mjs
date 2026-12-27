import { ClientDataReader,verifyClientDigest } from './lib/client-reader.mjs';
import { diskCache,sameRevision } from './disk-cache.mjs';
export const DEFAULT_BASE='https://modelplan.ai';
export const recommendation=m=>m.configurations.find(c=>c.effort===m.recommended);

// A shape adapter only. The producer supplies every metric, basis and verdict.
export function projectClient({manifest,component}){
  const d=component.data,models=d.models.filter(m=>m.developerId==='openai').map(({efforts,...m})=>({...m,configurations:efforts}));
  return {schemaVersion:1,source:'client',clientScope:'codex-openai',publicationId:manifest.publicationId,publishedAt:manifest.publishedAt,
    ...(d.projectionVersion?{projectionVersion:d.projectionVersion,multipliers:d.multipliers.filter(m=>m.provider==='openai'),multiplierHorizon:d.multiplierHorizon}:{}),
    builtAt:d.builtAt,units:d.units,models,modelNames:Object.fromEntries(models.map(m=>[m.id,m.name])),
    lineup:d.lineups.find(l=>l.developerId==='openai')??null,
    resetFeed:{status:'published',publicationId:manifest.publicationId,events:d.resets.filter(r=>r.provider==='openai'),personalEligibility:'unknown'},
    speedTiers:(d.speedTiers??[]).filter(t=>t.harness==='codex'),
    windows:d.windows.filter(w=>w.provider==='openai'),sourceUrl:DEFAULT_BASE+'/v1/client'};
}
export function createReader({base=process.env.MODELPLAN_BASE||DEFAULT_BASE,cacheDir,fetcher=fetch,now=Date.now,ttlMs=600000}={}){
  let cache,revision,pending,memo;
  const reader=new ClientDataReader({baseUrl:base,fetcher,
    cache:{load:async()=>await loadCached(await cache.state())?reader.current:null,
      save:async v=>{revision=await cache.save(v);}}});
  base=reader.baseUrl.href.replace(/\/$/,'');cache=diskCache({dir:cacheDir,base,now});
  async function loadCached(s){
    if(!sameRevision(revision,s)){
      try{
        const v=await cache.load(s);
        if(!v)return false;
        await verifyClientDigest(v);
        reader.current=v;
      }catch{return false;}
    }
    revision=s;
    return true;
  }
  function response(v,s,errorCode=null){
    if(memo?.digest!==v)memo={digest:v,data:projectClient(v)};
    const age=now()-Date.parse(s.checkedAt);
    return {...memo.data,sourceUrl:base+'/v1/client',verifiedAt:s.verifiedAt??null,checkedAt:s.checkedAt??null,
      stale:!!errorCode||age<0||age>48*3600000,status:errorCode?'last-good':'published',error:errorCode};
  }
  async function read(refresh){
    const s=await cache.state(),last=Math.max(Date.parse(s.checkedAt)||0,Date.parse(s.lastAttemptAt)||0);
    const age=now()-last;
    if(await loadCached(s)&&!refresh&&age>=0&&age<ttlMs)return response(reader.current,s,s.lastError||null);
    let unlock;
    try{
      unlock=await cache.lock();
      // Another compatible client may have committed a complete digest since our last call.
      const current=await cache.state();
      const matched=await loadCached(current);
      reader.etag=matched&&current.etagManifestHash===current.manifestHash?current.etag:null;
      const r=await reader.refresh();
      // A confirmed in-memory digest can repair a missing or damaged disk copy.
      if(r.state==='current'&&(!sameRevision(revision,current)||!(await cache.load(revision).catch(()=>null)))){
        revision=await cache.save(r.digest);
      }
      const state=await cache.note({errorCode:r.errorCode,etag:reader.etag,revision});
      if(sameRevision(revision,state))revision=state;
      if(!r.digest)throw Error(r.errorCode||'publication_client_unavailable');
      await cache.prune().catch(()=>{});
      return response(r.digest,revision,r.errorCode);
    }catch(e){if(reader.current&&revision)return response(reader.current,revision,e.message);throw e;}
    finally{if(unlock)await unlock();}
  }
  return ({refresh=false}={})=>{if(!pending)pending=read(refresh).finally(()=>{pending=null;});return pending;};
}
export function filterDashboard(data,modelIds){
  if(!modelIds?.length)return data;const wanted=new Set(modelIds),missing=[...wanted].filter(id=>!data.models.some(m=>m.id===id));
  if(missing.length)throw Error('unknown_model_ids:'+missing.join(','));
  return {...data,models:data.models.filter(m=>wanted.has(m.id))};
}
