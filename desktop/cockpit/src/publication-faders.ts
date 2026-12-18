// SPDX-License-Identifier: MIT
// Map published model verdicts to the study's fader inputs. This does not fill
// missing values. Order (C8, owner 11-29): 7-day tokens descending, ties by ability; models used in the last 7 days
// stay in the set even when no own plan offers them (D135).
import {orderModels,starAbility} from './model-order.js';
import {cardUsage} from './model-card.js';
import {speedTierFor,type FastTier} from './speed-tiers.js';
import { modelName } from './model-name.js';
type Fader = {id:string;name:string;short:string;rec:string;e:([string,number|null,number|null,number|null]|[string,number|null,number|null,number|null,number])[];accounts:string[];sessions:{ref:string;sub:string|null}[];recordedEffort?:string;recordedFast?:boolean|null;tier?:FastTier;unlisted?:true;/** D541/D637: the publication gives this model no ★ (or no effort rows at all); `rec` is empty and no ★ is drawn. */noRec?:true;/** D640: with no ★, the highest-ability effort that has a cost: the lever rests there, with no ★ drawn. */top?:string};
const object=(value:unknown):Record<string,unknown>|null=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;
const text=(value:unknown):string|null=>typeof value==='string'&&value.length>0&&value.length<=200?value:null;
const number=(value:unknown):number|null=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=1e12?value:null;
const level=(value:unknown):string|null=>{
 if(typeof value!=='string')return null;
 const levels:Readonly<Record<string,string>>={low:'Low',med:'Med',medium:'Med',high:'High',xhigh:'XHigh',max:'Max'};
 return levels[value.toLowerCase()]??null;
};

/** One fader per model (CKP-FAD-01, owner: one per model, three per bank). The engine's publication carries at most three
 * models, in use first; `more` adds the other published models the cockpit may show. This is only a safety bound at the
 * deck's own 100-fader read limit; the D123 cap of 12 is `FADER_SET_LIMIT`, which "show all models" lifts. */
export const FADER_LIMIT=100;
/** The ability of a model's highest published effort, for ordering a model without a ★ (never shown as ★). */
const topAbility=(rows:Fader['e']):number|null=>rows.reduce<number|null>((best,r)=>r[1]!==null&&(best===null||r[1]>best)?r[1]:best,null);
/** A subscription a fader can name: its member key, the developer whose models it runs, its identity colour and its
 * roster (b8-owner-15: the models the tool reports for the account, else its published plan list; plan-models.ts
 * memberModelList). null or absent: no roster is known, and only the developer match decides. */
export type FaderSubscription={readonly key:string;readonly developer:string|null;readonly colour:string;readonly models?:ReadonlySet<string>|null};
type Carrier={readonly developer:string|null;readonly models?:ReadonlySet<string>|null};
/** b8-owner-15: whether a subscription carries a published model. A roster decides alone (an Antigravity, Copilot or
 * Cursor plan runs several developers' models, and a Codex plan not every OpenAI model); without one, the developer
 * match does (the same rule as the HUD, hud-fleet.ts). A subscription with neither carries nothing. */
export const carries=(s:Carrier,id:string,developer:string|null):boolean=>s.models?s.models.has(id):developer!==null&&s.developer===developer;
type Account={id:string;colour:string};
/** `subscriptions` gives each fader its vendor strip (CKP-FAD-03): one segment per subscription that runs the model's
 * developer. Sessions keep the subscription they were bound to; `live` should already carry that binding. */
export const FADER_SET_LIMIT=12;
const DAY=86_400_000;
export type FaderSetOptions={
 /** Current time (ms). With it, only sessions seen in the last 7 days count as "in use" (D123). */
 readonly now?:number;
 /** Keep only models of known subscribed developers, or models in admitted recent sessions. */
 readonly ownPlansOnly?:boolean;
 /** Recorded sessions (details.recentSessions, the 7-day ledger). They count as "in use" like live ones (sampling #930)
  * but never attach to a fader: a fader's `sessions` stay live only. */
 readonly recorded?:readonly unknown[];
 /** Observed output tokens per published model from the history ranking (cockpitHistoryV1 models.recent7d / recent30d), imported
  * or recorded. G3-133: a model the user runs every day leads the unused recommendations even when no session shows it. */
 readonly usage?:ReadonlyMap<string,{readonly d7:number;readonly d30:number}>;
};
/** Model usage from the history ranking, for `FaderSetOptions.usage`. Names are verified publication IDs. */
export function historyUsage(history:{readonly models?:{readonly recent7d?:{readonly top?:readonly {readonly name:string;readonly observedOutputTokens:number}[]};readonly recent30d?:{readonly top?:readonly {readonly name:string;readonly observedOutputTokens:number}[]}}}|null|undefined):Map<string,{d7:number;d30:number}>{
 const out=new Map<string,{d7:number;d30:number}>();
 for(const [key,list] of [['d7',history?.models?.recent7d?.top],['d30',history?.models?.recent30d?.top]] as const)for(const e of list??[]){
  if(typeof e.name!=='string'||!(e.observedOutputTokens>0))continue;
  const row=out.get(e.name)??{d7:0,d30:0};row[key]+=e.observedOutputTokens;out.set(e.name,row);
 }
 // C8 (owner 11-29, D474/D464): the order uses TOTAL tokens (input + output + cache read + cache write) where the producer's cost section
 // carries them (cardUsage); the ranking's output tokens stay as the fallback for a model the cost rows do not name.
 for(const [key,range] of [['d7','7d'],['d30','30d']] as const)for(const [name,u] of cardUsage(history as Parameters<typeof cardUsage>[0],range)){const row=out.get(name)??{d7:0,d30:0};row[key]=u.tokens;out.set(name,row);}
 return out;
}
/** D391 (owner 11-22): the history ranking carries no tool attribution (`WireCockpitRankedEntity` is name and tokens),
 * so a ranked model contributes only when a ticked subscription carries it — its recorded use cannot be the user's own
 * plans'. With no ticked subscription at all, no ranked model can be the user's own use, so every id is filtered. An
 * unknown developer cannot establish ownership of an unattributed history row. */
const carriedBy=(subscriptions:readonly Carrier[],id:string,developer:string|null):boolean=>subscriptions.some(s=>carries(s,id,developer));
/** Beyond the engine's three: published models in use (live or recorded), then those of a developer one of the user's
 * subscriptions runs, in publication order. Every subscription counts, whatever the state of its reading: a stale or
 * loading reading is still the user's plan (sampling #930). `publicationFaders` applies the 7-day and own-plan rules.
 * D391: sessions arrive already admitted, and history-ranked models pass the developer rule above. */
export function moreFaderModels<T extends {readonly id:string;readonly developerId:string}>(published:readonly T[],live:readonly {readonly model:string}[],recorded:readonly {readonly model:string}[],subscriptions:readonly Carrier[],historyModels:ReadonlySet<string>=new Set()):T[]{
 const history=[...historyModels].filter(id=>published.some(m=>m.id===id&&carriedBy(subscriptions,m.id,m.developerId)));
 const used=new Set([...live,...recorded].map(s=>s.model).concat(history));
 return [...published.filter(m=>used.has(m.id)),...published.filter(m=>!used.has(m.id)&&carriedBy(subscriptions,m.id,m.developerId))];
}
export function publicationFaders(publication:unknown,live:unknown=null,more:readonly unknown[]=[],subscriptions:readonly FaderSubscription[]=[],options:FaderSetOptions={}):{accounts:Account[];faders:Fader[]} {
 const accounts:Account[]=subscriptions.slice(0,100).map(s=>({id:s.key,colour:s.colour}));
 const root=object(publication);
 if(!root||root.contractVersion!==1||!Array.isArray(root.models))return {accounts:[],faders:[]};
 const faders:Fader[]=[],taken=new Set<string>(),lastUsed=new Map<string,number>(),tierOf=new Map<string,number>();
 const filterPlans=options.ownPlansOnly===true&&subscriptions.length>0;
 // D391: ranked history has no tool attribution, so usage exempts a model from the plan filter only when a ticked
 // subscription carries it; an unknown developer does not grant unrelated history.
 const historyExempt=(id:string,developer:string|null)=>options.usage?.has(id)===true&&carriedBy(subscriptions,id,developer);
 const recent=[...(Array.isArray(live)?live:[]),...(options.recorded??[])].flatMap(value=>{
  const s=object(value),model=text(s?.model),at=typeof s?.lastObservedAt==='string'?Date.parse(s.lastObservedAt):NaN;
  if(!model||!text(s?.sessionRef))return [];
  if(options.now===undefined)return [[model,Number.isFinite(at)?at:0] as const];
  return Number.isFinite(at)&&at<=options.now&&options.now-at<=7*DAY?[[model,at] as const]:[];
 });
 for(const [model,at] of recent)lastUsed.set(model,Math.max(lastUsed.get(model)??0,at));
 // G3-200: the latest session in the last seven days (live or recorded) that reported an effort, for a model no live session
 // reports on (the deck's 15-minute rule decides first).
 const lastEffort=new Map<string,{at:number;effort:string;fast:boolean|null}>();
 for(const value of [...(Array.isArray(live)?live:[]),...(options.recorded??[])]){
  const s=object(value),model=text(s?.model),effort=level(s?.effort),at=typeof s?.lastObservedAt==='string'?Date.parse(s.lastObservedAt):NaN;
  if(!model||!effort||!Number.isFinite(at)||(options.now!==undefined&&(at>options.now||options.now-at>7*DAY)))continue;
  if(at>(lastEffort.get(model)?.at??-Infinity))lastEffort.set(model,{at,effort,fast:typeof s?.fast==='boolean'?s.fast:null});
 }
 const candidates=[...root.models.slice(0,3).map(v=>[v,1] as const),...more.map(v=>[v,2] as const)];
 for(const [value,rank] of candidates){
  if(faders.length>=FADER_LIMIT)break;
  const model=object(value),id=text(model?.id),name=text(model?.name),recommended=level(model?.recommended),developer=text(model?.developerId);
  if(!model||!id||!name||!Array.isArray(model.efforts)||taken.has(id))continue;
  if(filterPlans&&!lastUsed.has(id)&&!historyExempt(id,developer)&&!carriedBy(subscriptions,id,developer))continue;
  const rows:Fader['e']=[],seen=new Set<string>();let recommendedStarred=false;
  for(const value of model.efforts.slice(0,32)){
   const effort=object(value),label=level(effort?.effort),ability=number(effort?.ability),cost=number(effort?.cost),aa=number(effort?.aaScore);
   if(!label||seen.has(label))continue;
   seen.add(label);if(label===recommended&&effort?.star===true)recommendedStarred=true;rows.push(aa!==null&&aa>0?[label,ability,cost,number(effort?.time),aa]:[label,ability,cost,number(effort?.time)]); // aaScore (D292): a reference only, after time
  }
  rows.sort((a,b)=>['Low','Med','High','XHigh','Max'].indexOf(a[0])-['Low','Med','High','XHigh','Max'].indexOf(b[0]));
  const sessions=(Array.isArray(live)?live:[]).flatMap(value=>{const session=object(value),ref=text(session?.sessionRef);return ref&&session?.model===id?[{ref,sub:text(session.subscriptionRef)}]:[];});
  taken.add(id);tierOf.set(id,rank);const tier=speedTierFor(root.speedTiers,id);
  let top:string|undefined,topRow:Fader['e'][number]|undefined;
  if(!(recommendedStarred&&recommended))for(const r of rows)if(r[1]!==null&&r[2]!==null&&(!topRow||r[1]>topRow[1]!||(r[1]===topRow[1]&&r[2]<topRow[2]!))){topRow=r;top=r[0];}
  faders.push({id,name,short:name,rec:recommendedStarred&&recommended?recommended:'',e:rows,...(recommendedStarred&&recommended?{}:{noRec:true as const,...(top?{top}:{})}),accounts:subscriptions.filter(s=>carries(s,id,developer)).map(s=>s.key),sessions,...(lastEffort.has(id)?{recordedEffort:lastEffort.get(id)!.effort,recordedFast:lastEffort.get(id)!.fast}:{}),...(tier?{tier}:{})});
 }
 // C8 (owner 11-29): one order for the lever cards, the Models page and the HUD list: 7-day tokens (history ranking) descending,
 // ties by ability at the recommended effort (study/rocket-r1/model-order.js). A session no longer lifts a model to the front.
 // D494 (owner 11-29): a model with a session RUNNING now (live session state 'running', the lamp's signal) leads; a recorded session does not.
 const running=new Set((Array.isArray(live)?live:[]).flatMap(v=>{const x=object(v);return x?.state==='running'&&text(x.model)?[text(x.model)!]:[];}));
 const usage=options.usage,tokens7=(f:Fader)=>usage?.get(f.id)?.d7??0;
 // G3-134: a live session of a model the publication does not list, whose raw ID the producer could read
 // (`modelDisplay`, from modeldisplay.Display), gets a card by that name: no efforts, no lever. One card per name.
 const unlisted:Fader[]=[];
 for(const value of Array.isArray(live)?live:[]){
  const session=object(value),ref=text(session?.sessionRef);
  if(!session||!ref)continue;
  const name=modelName(faders.find(f=>f.id===session.model)?.name,session.modelDisplay);
  if(!name.unlisted)continue;
  const display=name.name;
  const id='unlisted:'+display,found=unlisted.find(f=>f.id===id);
  // A single-tool fallback can bind a session for display without proving which subscription ran it.
  const sub=text(session.subscriptionRef),confirmed=text(session.confirmedSubscriptionRef),account=confirmed&&confirmed===sub&&subscriptions.some(s=>s.key===confirmed)?confirmed:null;
  if(found){found.sessions.push({ref,sub});if(account&&!found.accounts.includes(account))found.accounts.push(account);}
  else if(faders.length+unlisted.length<FADER_LIMIT)unlisted.push({id,name:display,short:display,rec:'',e:[],accounts:account?[account]:[],sessions:[{ref,sub}],unlisted:true});
 }
 // A card for a model the publication does not list has no tokens or ability to rank by: it sits after the running models and before the rest.
 const ordered=orderModels(faders,f=>({live:running.has(f.id),tokens:tokens7(f),ability:starAbility(f.e,f.rec)??topAbility(f.e)})),firstIdle=ordered.findIndex(f=>!running.has(f.id));
 return {accounts,faders:firstIdle<0?[...ordered,...unlisted]:[...ordered.slice(0,firstIdle),...unlisted,...ordered.slice(firstIdle)]};
}

/** CKP-FAD-32 proposed (G3-110): a subscription scope shows only the faders of that subscription, as the opus-r7 study's faders()
 * does (models of the scoped subscription's pool; core.js scopePools). A fader belongs to the scope when the subscription
 * carries it (`accounts`: its roster, else its developer) or when one of its sessions was bound to that subscription.
 * `account` null is the All scope (the D123 set, unchanged). b8-owner-15: a subscription that names neither a roster nor
 * a developer keeps only its own sessions' models; it never falls back to every fader. */
export function scopedFaders<T extends {readonly accounts:readonly string[];readonly sessions:readonly {readonly sub:string|null}[]}>(faders:readonly T[],account:string|null):T[]{
 if(account===null)return [...faders];
 return faders.filter(f=>f.accounts.includes(account)||f.sessions.some(s=>s.sub===account));
}
