// SPDX-License-Identifier: MIT
// Study fader/MFD hierarchy, with escaped renderer fields and bounded identifiers.
// Publication and session facts come from admitted cockpit details; unknown
// inputs stay unavailable, with synthetic values confined to test fixtures.
import {ht} from '../../host-text.js';
import {UI_TOKEN} from '../../ui-tokens.js';
import {faderLampLabel} from '../../a11y-labels.js';
import {accountLabel,footerState,updatedCopy,agoKey} from '../../account-line.js';
import {unavailablePrototypeDetailsFixture,type PrototypeDetailsFixture} from '../../prototype-details-fixture-adapter.js';
import {effectiveRedBelow,effectiveYellowBelow} from '../../threshold.js';
import {beginFaderPress,endFaderPress} from '../../fader-press.js';
import {publicationFaders,scopedFaders,historyUsage,moreFaderModels as moreModels,FADER_SET_LIMIT,type FaderSubscription} from '../../publication-faders.js';
import {positionalRemap,refreshComparison,comparisonInput} from '../../fader-identity.js';
import type {WireCockpitData,WireAccount,WireRow} from '../../../generated/wire.js';
import {cockpitMembers,hasHiddenMembers} from '../../members.js';
import {memberModelList} from '../../plan-models.js';
import {INITIAL_RANGE,isCockpitRange,nextCockpitRange,type CockpitRange} from '../../range.js';
import {workingLampFadersForDeck} from '../../session-activity.js';
import {sessionMember,sessionMembers,sessionAdmittedBy,memberColours,toolDevelopers,vendorPalette} from '../../session-binding.js';
import {engineMarkFile} from '../../provider-marks.js';
import {cautionItems,longDated} from '../../caution.js';
import {prototypeEngineSupplement,deckResetCards,currentWindow,displayWindow,scopedWindow,runOutMinutes,runOutFields,forecastOf,moneyText,deckWindow,isAPIAccount} from '../../prototype-data-adapter.js';
import {apiPlanText,apiBasisText,apiBaselineSinceText} from '../../api-account-text.js';
import {historyView,resetHistory,usageStats,scopedCardUsage} from './prototype-history.js';
import {costView,windowTokens} from '../../prototype-cost.js';
import {publishedFleet,listFleet} from './prototype-hud.js';
import {orderForPeriod,starAbility} from '../../model-order.js';
import {cardUsage,cardUsageIn,currentEffort,CURRENT_WINDOW_MS,type CardUse} from '../../model-card.js';
import {approxCost} from '../../../shared/runtime/mfd-pages/fmt.js';
import {scaleView,levelK,bankView,faderModel,lcdView,indicatorView,marksView,stripAria,slotSvg,TIER_Q} from '../../../study/rocket-r1/fader-view.js';
import {setLanguage,t,formatCredits} from '../../../shared/runtime/i18n.js';
import {overview} from '../../../study/rocket-r1/mfd-pages/overview.js';
import type {Page} from '../../../study/rocket-r1/mfd-pages/pages.js';
import {calendarModel,filterModel} from '../../calendar-model.js';
import {paintCalendarPage} from '../../calendar-page.js';
import {plans,subjectOf,bankedChip,creditsChipHtml,reserveRowHtml} from '../../../study/rocket-r1/mfd-pages/plans.js';
import {relativeMoment,tok,until,md} from '../../../shared/runtime/mfd-pages/fmt.js';
import {tune} from '../../../study/rocket-r1/mfd-pages/tune.js';
import {where} from '../../../study/rocket-r1/mfd-pages/where.js';
import {rangeKey} from '../../../study/rocket-r1/mfd-pages/scope.js';
import {alertsPage} from '../../../study/rocket-r1/mfd-pages/alerts.js';
import {shortLabel} from '../../../study/rocket-r1/short-label.js';
import {effortName} from '../../../study/rocket-r1/session-line.js';
import {compareSpeedTiers} from '../../speed-tiers.js';
import {comparison,compareKeys,compareView,type CompareArgs} from '../../../study/rocket-r1/mfd-pages/views.js';
import '../../../shared/runtime/strings/mfd.js';
import {DOCTOR_COMMAND,guidePageHTML,type DetectedTool,type GuidePage} from '../../first-run-guide.js';
// Carry prototype style metadata without parsing inline styles under the cockpit CSP.
const inertStyles=(html:string)=>html.replace(/ style="/g,' data-study-style="');
type Locale='en'|'zh-CN';
const node=<K extends keyof HTMLElementTagNameMap>(tag:K,cls?:string,text?:string):HTMLElementTagNameMap[K]=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
/** D387 / D413: the one open screen as the Overview | screen switch and the bottom keys show it (plugin-host PluginScreenInfo). */
type DeckScreen={readonly id:string;readonly name:string;readonly short:string|null;readonly icon:string;
 readonly toggle:{readonly value:string;readonly options:readonly {readonly value:string;readonly text:string}[];pick(value:string):void}|null};
// D413: the switch's back chevron and the small Overview mark the English switch shows instead of the word (three bars, as the overview's chart).
const SEG_CHEVRON='<svg class="ch" viewBox="0 0 4 7" width="4" height="7" aria-hidden="true"><path d="M3.4 .6 .8 3.5l2.6 2.9" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const SEG_OVERVIEW='<svg class="ic" viewBox="0 0 10 10" width="10" height="10" aria-hidden="true"><path d="M2 8.5V5.5M5 8.5V2M8 8.5V4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
// D466: 日历 is the fixed 5th page (总览 · 订阅 · 模型 · 去向 · 日历), no longer a plugin screen, so it has no "‹ 总览 │ 日历"
// switch. Its body is drawn by calendar-page.ts (DOM, not study markup); the module only names it.
// b8-owner-2: the bottom range key (今天 / 7天 / 30天) is the same app range the header and the other pages show; it picks the view.
const calendarPage:Page=Object.freeze({id:'calendar',title:'cal.tab',render:()=>'',optionKeys:(ui:unknown)=>[null,rangeKey(ui as {range?:unknown}),null]});
const cockpitPageRegistry=Object.freeze([Object.freeze({module:overview,key:'host.pageOverview'}),Object.freeze({module:plans,key:'host.pageSubscription'}),Object.freeze({module:tune,key:'host.pageEffort'}),Object.freeze({module:where,key:'host.pageBreakdown'}),Object.freeze({module:calendarPage,key:'cal.tabAria'})]);
export const cockpitPageIds=Object.freeze(cockpitPageRegistry.map(p=>p.module.id));
export function mountPrototypeDeck(root:HTMLElement,onScope?:(key:string)=>boolean,fixture:PrototypeDetailsFixture=unavailablePrototypeDetailsFixture(),redBelow:()=>number=()=>effectiveRedBelow(undefined),reportPins:(ids:string[])=>void=()=>{},onSettings:()=>boolean=()=>false,onRange?:(range:CockpitRange)=>boolean,onRefresh:(key:string)=>boolean=()=>false,appRange?:()=>CockpitRange,isRefreshing:()=>boolean=()=>false,onOpenCompare:()=>boolean=()=>false,beforeRedraw:()=>void=()=>{},showUsed:()=>boolean=()=>false,yellowBelow:()=>number=()=>effectiveYellowBelow(undefined,redBelow())){
 const scale=root.querySelector<HTMLElement>('.fd-scale')!,channels=root.querySelector<HTMLElement>('.fd-chs')!,mfd=root.querySelector<HTMLElement>('.dk-mfd')!;
 let details=fixture;const fixturePublication=fixture.publication!==null;fixture=unavailablePrototypeDetailsFixture();
 let publicationKey:string|null=null;
 let locale:Locale='en',selected=0,scope='all',data:WireCockpitData|null=null,renderedNow=0,completedEmpty=false;
 // b8-owner-55 (D549): with nothing read yet each page says what it will show and links to the one connect target; the
 // Overview carries the primary key and, under "Details", the host's detection list and the doctor command.
 let detected:readonly DetectedTool[]=[],guideDetails=false,onConnect:(key:string)=>boolean=()=>false;
 const GUIDE_PAGES=new Set<string>(['overview','sub','tune','where','calendar']);
 // Prototype mfd.js:39-58,75 (openMfdView/closeMfdView): the full alert list is a view over the current page, opened by the
 // ALERT lamp or the overview's "+N" line, closed by "‹ Back to <page>", Esc, a page key or a second lamp press.
 // D387: a plugin screen (Calendar, Resources) is one view of this panel, drawn by the plugin host over the page. While it
 // is open the page and its bottom keys are not shown, the Overview tab is the "Overview | <screen>" switch, and any other
 // view of the panel ends it first (endScreen), so a view never shows another view's content.
 let screenView:DeckScreen|null=null,closeScreenHook:(()=>void)|null=null;const endScreen=()=>{if(screenView)closeScreenHook?.();screenView=null;};
 let pageNote:((member:string)=>string|null)|null=null,pageFill:{w:number;h:number}|null=null,alertsView:{from:'caution'|'mfd';mark?:string|null;flash?:boolean}|null=null,returnPage:number|null=null,tuneModel:string|null=null;
 // The study's comparison view (mfd.js openComparison, views.js round D1): a fader trial shows "Compare · <model>" over
 // the current page, whose key goes dark; ‹ back, Esc, a page key or the same source again returns. One trial at a time.
 let compare:{modelId:string;current:string|null;trial?:string;fast?:boolean;currentFast:boolean}|null=null,cmpFill:{w:number;h:number}|null=null,cmpWatch:ResizeObserver|null=null,clearView:(()=>boolean)|null=null,viewFocus:{on:(e:FocusEvent)=>void;off:(e:FocusEvent)=>void}|null=null;root.dataset.detailsAvailable=String(details.liveSessions!==null);
 // The study controller's fixed three-channel skeleton. No fixture data is
 // bundled; absent publication and session capabilities leave all bays empty, and the bank row says so.
 const skeleton=(i:number)=>`<div class="fd-ch empty" data-slot="${i}"><div class="fd-leds"></div><button class="fd-strip" data-mat="well" tabindex="-1"></button>
  <div class="fd-travel" role="slider" aria-orientation="vertical" aria-valuemin="0" aria-valuemax="4" tabindex="-1"><span class="fd-slot"></span><span class="fd-marks"></span><span class="fd-tline" hidden></span><span class="fd-peek"></span><span class="fd-ghost" data-mat="part" hidden></span><span class="fd-cap" data-mat="part" hidden></span></div></div>`;
 channels.innerHTML=Array.from({length:3},(_,i)=>skeleton(i)).join('');
 for(const b of channels.querySelectorAll<HTMLButtonElement>('.fd-strip'))b.disabled=true;
 const bank=root.querySelector<HTMLElement>('.fd-bank')!;bank.innerHTML=bankView({bank:0,banks:1});
 // CKP-FAD-54 / V1-FINAL §15: a click on empty fader space deselects the model and closes its effort page.
 const fadPanel=root.querySelector<HTMLElement>('.dk-fad'),emptyClick=(e:MouseEvent)=>{if(!e.isTrusted||!compare)return;
  // The event path, not target.closest: a card click repaints the card, so its target is detached by the time it bubbles here.
  if(e.composedPath().some(n=>n instanceof Element&&n.matches('.fd-strip,.fd-travel,button,a,input')))return;closeCompare();};fadPanel?.addEventListener('click',emptyClick);
 const ladder=['Low','Med','High','XHigh','Max'] as const,BANK_SIZE=3;let bankIndex=0,selectedModel:string|null=null,previews:Record<string,string>={};
 // WP-08 / WP-09: cards follow the app's time range (rangeNow(), from shell.range; V1-FINAL §0: use, ≈cost and shares follow it).
 // heldCurrent keeps each model's current effort for the hysteresis (CKP-FAD-53).
 const heldCurrent=new Map<string,string>();
 let showAllModels=false,pins:string[]=[],unpinned=new Set<string>(),press:{pointer:number;started:number;sourceId:string;pinned:boolean}|null=null,suppressClick=false;
 // CKP-FAD-24/-17 (D115, D122): a drag moves only the trial ghost, continuously; the release snaps it to the nearest effort
 // the model has (back on the real lever = no trial). The real lever shows one of 33 baked frames (Low 0 .. Max 32) and
 // glides through them when its effort changes (CKP-FAD-12); the community edition draws the same state flat.
 let drag:{pointer:number;slot:number;sourceId:string;k:number}|null=null;
 // macrevc-1223-1: the page gives only the lever position (--fd-pos, 0 = Low .. 1 = Max). The official throttle sheet turns it
 // into a frame of its own sprite (--fd-frame = pos x (--knob-frames - 1), a registered integer, so its transition steps through
 // the frames); new knob art with another frame count needs no page change. data-frame reports the same frame (33 by default).
 const knobFrames=(cap:HTMLElement)=>{const n=parseInt(getComputedStyle(cap).getPropertyValue('--knob-frames'),10);return Number.isFinite(n)&&n>1?n:33;};
 function setLever(cap:HTMLElement,k:number){const pos=Math.max(0,Math.min(1,1-k));cap.style.setProperty('--fd-pos',String(pos));cap.dataset.frame=String(Math.round(pos*(knobFrames(cap)-1)));}
 // The trial ghost and the thin blue slot line from the real lever to it (D122); k is continuous while dragging.
 function placeGhost(ch:HTMLElement,leverK:number,k:number|null,dragging:boolean){
  const ghost=ch.querySelector<HTMLElement>('.fd-ghost')!,line=ch.querySelector<HTMLElement>('.fd-tline')!;
  // CKP-FAD-54 step 5: a cancelled trial's ghost glides back onto the real lever in 280 ms (CSS .back), then hides.
  const owner=ch.dataset.model??'',same=!!owner&&ghost.dataset.for===owner;
  if(k==null&&same&&!ghost.hidden&&!dragging&&ghost.style.getPropertyValue('--k')!==''&&!ghost.classList.contains('back')){
   line.hidden=true;ghost.classList.remove('drag');ghost.classList.add('back');ghost.style.setProperty('--k',String(leverK));
   // It ends with its fade (opacity, the last transition, also under Reduce Motion); no timers in the page (bundle test).
   const end=(e:TransitionEvent)=>{if(e.target!==ghost||e.propertyName!=='opacity')return;ghost.removeEventListener('transitionend',end);ghost.removeEventListener('transitioncancel',end);if(!ghost.classList.contains('back'))return;ghost.classList.remove('back');ghost.hidden=true;ghost.style.removeProperty('--k');delete ghost.dataset.for;};
   ghost.addEventListener('transitionend',end);ghost.addEventListener('transitioncancel',end);return;
  }
  if(k!=null||!same)ghost.classList.remove('back');else if(ghost.classList.contains('back'))return;
  if(k!=null)ghost.dataset.for=owner;else delete ghost.dataset.for;
  ghost.hidden=k==null;line.hidden=k==null||Math.abs(k-.5)<.001;ghost.classList.toggle('drag',dragging);
  if(k==null){ghost.style.removeProperty('--k');return;}ghost.style.setProperty('--k',String(k));line.style.setProperty('--k0','.5');line.style.setProperty('--k1',String(k));
 }
 // The travel position under the pointer: 0 = Max .. 1 = Low, on the same rows as the level labels (pad at both ends).
 function travelK(travel:HTMLElement,clientY:number){
  const r=travel.getBoundingClientRect(),zoom=r.height/Math.max(1,travel.offsetHeight),pad=(parseFloat(getComputedStyle(travel).getPropertyValue('--fd-pad'))||8)*zoom;
  return Math.max(0,Math.min(1,(clientY-r.top-pad)/Math.max(1,r.height-2*pad)));
 }
 const record=(v:unknown):Record<string,unknown>|null=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:null;
 const safeText=(v:unknown)=>typeof v==='string'?v.slice(0,200):'';
 const effort=(v:unknown):string|null=>{if(typeof v!=='string')return null;const aliases:Readonly<Record<string,string>>={low:'Low',med:'Med',medium:'Med',high:'High',xhigh:'XHigh',max:'Max'};return aliases[v.toLowerCase()]??null;};
 const number=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=1e12?v:null;
 // Only a supplied publication and observed live-session input can populate
 // channels; this adapter never creates models or fills unknown readings.
 function faderInput(){
  const input=record(details.publication);if(!input||!Array.isArray(input.faders)||!Array.isArray(input.accounts))return {accounts:[],faders:[]};
 // macrevb-1542-1: the fallback lamp is suppressed by an unlisted fader only while that fader is in the rendered deck (pin order, scope, limit).
 const candidates=input.faders.flatMap(v=>{const f=record(v);return f&&typeof f.id==='string'?[{id:f.id,accounts:Array.isArray(f.accounts)?f.accounts.filter((a):a is string=>typeof a==='string'):[]}]:[];});
 const pubAccounts:unknown[]=input.accounts,pubFaders:unknown[]=input.faders;
 const buildDeck=(workingLamps:Map<string,string[]>)=>{
  const accountIds=new Map<string,string>(),scopeBindings=new Map<string,string[]>();
  // b9-owner-80: the widget ring's verdict lights the lamp of the working account's latest model when no bound session does.
  // macrevb-1352-2: a verified recorded session of the last seven days (its own subscriptionRef, a shown member) keeps its
  // model in that subscription's scope after it leaves the live list; it adds scope membership only, never a lamp.
  const recordedBound=(id:string)=>{const now=renderedNow||Date.now();return (data?.details?.recentSessions??[]).flatMap(x=>{const at=Date.parse(x.lastObservedAt);return id&&x.model===id&&x.subscriptionRef&&accountIds.has(x.subscriptionRef)&&Number.isFinite(at)&&at<=now+60_000&&now-at<=7*86_400_000?[accountIds.get(x.subscriptionRef)!]:[];});};const accounts=pubAccounts.slice(0,100).flatMap((v,i)=>{const a=record(v);if(!a||typeof a.id!=='string')return [];const id='a'+i;accountIds.set(a.id,id);return [{id,colour:typeof a.colour==='string'&&/^#[a-f0-9]{6}$/i.test(a.colour)?a.colour:null}];});
  const faders=pubFaders.slice(0,100).flatMap((v,i)=>{const f=record(v),unlisted=f?.unlisted===true,noRec=!unlisted&&f?.noRec===true,rec=unlisted||noRec?'':effort(f?.rec),top=noRec?effort(f?.top):'';if(!f||(!rec&&!unlisted&&!noRec)||!Array.isArray(f.e))return [];const rows=f.e.slice(0,5).flatMap(v=>{if(!Array.isArray(v))return [];const label=effort(v[0]),ability=number(v[1]),cost=number(v[2]),aa=number(v[4]);return !label?[]:[aa!==null&&aa>0?[label,ability,cost,number(v[3]),aa]:[label,ability,cost,number(v[3])]];});if(!unlisted&&!noRec&&!rows.some(r=>r[0]===rec))return [];const topLevel=top&&rows.some(r=>r[0]===top)?top:'';
   const live=Array.isArray(details.liveSessions)?details.liveSessions.slice(0,500).flatMap(v=>{const x=record(v),ref=x&&(typeof x.sessionRef==='string'?x.sessionRef:typeof x.ref==='string'?x.ref:null);return x&&ref?[{ref,value:x}]:[]}):[];
   // One session's verified binding: the publication's subscription, confirmed by the observed live session.
   const binding=(v:unknown)=>{const x=record(v),match=x&&typeof x.ref==='string'?live.find(y=>y.ref===x.ref):null;if(!x||!match)return null;const observed=match.value,bound=typeof x.sub==='string'&&typeof observed.subscriptionRef==='string'&&x.sub===observed.subscriptionRef&&accountIds.has(x.sub);return {x,observed,bound};};
   // macrevb-930-1: scope membership reads every bound session, not only the six the fader displays.
   const boundAccounts=Array.isArray(f.sessions)?[...new Set(f.sessions.slice(0,500).flatMap(v=>{const b=binding(v);return b?.bound?[accountIds.get(b.x.sub as string)!]:[];}))]:[];
   // macrevb-1052-2: the session lamp reads every verified session (not the six the tooltip lists); a session is bound only when its subscription is confirmed.
   const lamps=Array.isArray(f.sessions)?f.sessions.slice(0,500).flatMap(v=>{const b=binding(v);return b?[{sub:b.bound?accountIds.get(b.x.sub as string)??'':'',active:b.observed.state==='running'}]:[];}):[];
   const sessions=Array.isArray(f.sessions)?f.sessions.slice(0,6).flatMap(v=>{const b=binding(v);if(!b)return [];const {x,observed,bound}=b;return [{sub:bound?accountIds.get(x.sub as string)??'':'',account:bound?safeText(x.account):'',tool:safeText(observed.tool||observed.source),project:safeText(observed.projectLabel||observed.project),effort:effort(observed.effort),fast:typeof observed.fast==='boolean'?observed.fast:null,lastObservedAt:typeof observed.lastObservedAt==='string'?observed.lastObservedAt:typeof observed.lastAt==='string'?observed.lastAt:null,running:false,active:observed.state==='running',startedMin:null,endedMin:null}];}):[];
   const observedEffort=(v:unknown)=>unlisted?effortName(safeText(v)):effort(v);
   // CKP-FAD-53: the current effort from every bound live session of the last 15 minutes (hysteresis held per model).
   const samples=Array.isArray(f.sessions)?f.sessions.slice(0,500).flatMap(v=>{const b=binding(v);if(!b)return [];const o=b.observed,at=Date.parse(safeText(o.lastObservedAt||o.lastAt));return [{effort:observedEffort(o.effort),at,weight:number(o.rate),fast:typeof o.fast==='boolean'?o.fast:null}];}):[];
   const sourceId=safeText(f.id),now=renderedNow||Date.now(),picked=samples.length?currentEffort(samples,now,heldCurrent.get(sourceId)??null):{current:null,notable:[] as string[]};if(picked.current)heldCurrent.set(sourceId,picked.current);
   // macrevb-1204-1: effort and Fast come from ONE session. A sample inside the 15-minute window decides live; otherwise the latest
   // reported configuration (live or recorded) of the last seven days does, with that session's own Fast (never another session's).
   const fresh=picked.current!==null&&samples.some(x=>x.effort&&Number.isFinite(x.at)&&x.at<=now+60_000&&now-x.at<=CURRENT_WINDOW_MS),recEffort=effort(f.recordedEffort)||null;
   const current=fresh||unlisted?picked.current:recEffort,fast=fresh?(samples.filter(x=>x.effort===current&&Number.isFinite(x.at)&&x.at<=now+60_000&&now-x.at<=CURRENT_WINDOW_MS).sort((x,y)=>y.at-x.at)[0]?.fast??null):(typeof f.recordedFast==='boolean'?f.recordedFast:null),tier=record(f.tier),speed=number(tier?.speed),cost=number(tier?.cost),harness=safeText(tier?.harness),otherEntries:Record<string,number>={};for(const x of sessions.slice(1))if(x.effort)otherEntries[x.effort]=(otherEntries[x.effort]??0)+1;
   const links=Array.isArray(f.accounts)?f.accounts.flatMap(v=>typeof v==='string'&&accountIds.has(v)?[accountIds.get(v)!]:[]):[];
   const verdictLamps=(workingLamps.get(safeText(f.id))??[]).flatMap(ref=>accountIds.has(ref)&&!lamps.some(l=>l.active&&l.sub===accountIds.get(ref))?[{sub:accountIds.get(ref)!,active:true}]:[]);
   scopeBindings.set('model'+i,[...new Set([...boundAccounts,...recordedBound(safeText(f.id))])]);
   return [{id:'model'+i,unlisted,noRec,top:topLevel,sourceId:safeText(f.id),...use7(safeText(f.id)),name:safeText(f.name)||safeText(f.short),short:safeText(f.name)?shortLabel(safeText(f.name)):safeText(f.short),rec:rec??'',e:rows,pinned:pins.includes(safeText(f.id))||(f.pinned===true&&!unpinned.has(safeText(f.id))),live:sessions.length>0,lamps:[...lamps,...verdictLamps],current,currentFast:fast===true,others:otherEntries,notable:picked.notable,...cardInput(sourceId,f.use),tier:speed!==null&&harness?{harness,speed,cost,...(tier?.taskTimeUnknown===true?{taskTimeUnknown:true as const}:{})}:null,accounts:links,sessions}];});
  // G3-110: a subscription scope keeps that subscription's faders (study core.js faders()/scopePools); before the D123 cap.
  const scopeMember=scope==='all'||!data?null:cockpitMembers(data).find(m=>m.key===scope)??null,scopeAccount=scopeMember?accountIds.get(scopeMember.key)??null:null;
  const members=new Set(scopedFaders(faders.map(f=>({id:f.id,accounts:f.accounts,sessions:(scopeBindings.get(f.id)??[]).map(sub=>({sub}))})),scopeAccount).map(f=>f.id));
  const shown=faders.filter(f=>members.has(f.id));
  const rank=new Map(pins.map((id,i)=>[id,i])),period=cardUsage(data?.history,rangeNow());/* b9-owner-103: pinned first, then the selected period's use, unused last */const ordered=orderForPeriod(shown,f=>({pin:rank.get(f.sourceId)??null,live:f.lamps.some(l=>l.active),tokens:period.get(f.sourceId)?.tokens??0,ability:starAbility(f.e,f.rec)}));return {lamps:workingLamps,accounts,faders:showAllModels?ordered:ordered.slice(0,FADER_SET_LIMIT)};
 };
 let built:ReturnType<typeof buildDeck>|null=null;
 const lamps=data?workingLampFadersForDeck(data,renderedNow||Date.now(),candidates,l=>{built=buildDeck(l);return built.faders.map(f=>f.sourceId);}):new Map<string,string[]>();
 return built&&(built as ReturnType<typeof buildDeck>).lamps===lamps?built:buildDeck(lamps);
 }
 // CKP-MFD-50: a model's own 7-day use for the effort page title: its tokens and its share of everything recorded in those
 // seven days (local history only). Absent when the history does not rank the model. ≈$ joins with estimated cost (WP-06).
 function use7(id:string):{u7?:{tokens:number;share:number;cost?:string}}{
  const u=cardUsage(data?.history,'7d').get(id);
  return u?{u7:{tokens:u.tokens,share:u.share,...(u.cost!==undefined?{cost:approxCost(u.cost)}:{})}}:{};
 }
 // WP-08 (V1-FINAL §7): what a model card shows beyond the publication, for the cockpit's time range. A test fixture may
 // carry its own `use` on a fader; the normal entry reads the local history ranking. `recorded` = a recorded session of
 // this model in the range (the 7-day ledger), so a model in use without token history reads "no usage record".
 function cardInput(id:string,fixtureUse:unknown):{use:CardUse|null;recorded:boolean}{
  // b8-owner-77/78: the share is of the window's whole tokens, the Models page's own denominator (windowTokens), not of the model rows' sum.
  // macrevc-1585-1: inside a subscription scope the card reads that subscription's own use and whole, as the Models page does (scopedCardUsage), never the device-wide use.
  const range=rangeNow(),scoped=scope==='all'||!data?null:cockpitMembers(data).find(m=>m.key===scope)?.account.subscriptionRef??null;
  const u=(scope!=='all'?(scoped?scopedCardUsage(data,scoped,range,renderedNow||Date.now()).get(id):undefined):cardUsageIn(data?.history,range,windowTokens(costView(data,renderedNow||Date.now()),range,null)).get(id))??null,fx=record(fixtureUse),tokens=number(fx?.tokens),share=number(fx?.share),cost=number(fx?.cost);
  const use=u??(tokens!==null&&share!==null&&share<=1?{tokens,share,...(cost!==null?{cost}:{})}:null);
  const span=rangeNow()==='today'?86_400_000:rangeNow()==='7d'?7*86_400_000:30*86_400_000,now=renderedNow||Date.now();
  const recorded=(data?.details?.recentSessions??[]).some(x=>x.model===id&&now-Date.parse(x.lastObservedAt)<=span);
  return {use,recorded};
 }
 type Channel={id:string;current:string|null;base:string;currentFast:boolean};
 function openCompare(c:Channel,trial?:string,fast?:boolean){
  onOpenCompare();
  for(const id of Object.keys(previews))if(id!==c.id)delete previews[id];
  compare={modelId:c.id,current:c.current??null,...(trial?{trial}:{}),...(fast!==undefined?{fast}:{}),currentFast:!!c.currentFast};
  if(trial&&trial!==c.base)previews[c.id]=trial;else delete previews[c.id];
  endScreen();selectedModel=c.id;alertsView=null;paint();
 }
 // CKP-FAD-54: closing the effort page deselects the model (the frame goes with it); the page underneath comes back.
 function closeCompare(){if(!compare)return false;delete previews[compare.modelId];compare=null;selectedModel=null;paint();return true;}
 // CKP-FAD-54 step 5 / §15: Esc first cancels a trial and stays on the effort page; the next Esc returns.
 function cancelTrial(){if(!compare||(previews[compare.modelId]===undefined&&(compare.fast===undefined||compare.fast===compare.currentFast)))return false;
  const {trial:_t,fast:_f,...rest}=compare;delete previews[compare.modelId];compare=rest;paint();return true;}
 // faders.js tryEffort / pressLevel / pressStrip. G3-87: the ghost (a trial) is kept only off the real cap (current, or ★
 // when current is unreported); pressing the LCD opens the comparison for the model without one.
 function tryEffort(c:Channel,level:string){openCompare(c,level,compare?.modelId===c.id?compare.fast:undefined);}
// CKP-FAD-54 step 3 (macrevb-1052-4): while the pointer is down the card shows the tentative effort ("Try XHigh / Now High")
 // and the ghost follows; the preview is the same one a release keeps. Only the card's own lines are repainted, never the
 // channel, so the captured pointer and the drag stay alive. Moving back onto the real cap shows the normal card.
 function dragCard(c:Channel&{label?:string},level:string){
  const ch=channels.querySelector<HTMLElement>(`.fd-ch[data-model="${c.id}"]`),strip=ch?.querySelector<HTMLElement>('.fd-strip');if(!ch||!strip)return;
  const preview={...previews};
  if(level===c.base)delete preview[c.id];else preview[c.id]=level;
  const model=faderModel(faderInput(),{bank:bankIndex,bankSize:BANK_SIZE,selModel:selectedModel,previews:preview,view:compare?{modelId:compare.modelId,trial:compare.modelId===c.id?level:compare.trial,fast:compare.fast??null,from:'fader',key:compare.modelId}:null,phase:'open',reduced:true}),next=model.all.find((x:{id:string})=>x.id===c.id);
  if(!next)return;strip.innerHTML=inertStyles(lcdView(next));strip.dataset.card=next.card.state;strip.setAttribute('aria-label',stripAria(next));ch.classList.toggle('trying',!!next.trial);
  const shareBar=strip.querySelector<HTMLElement>('.cd-bar');if(shareBar&&next.card.bar!=null){shareBar.style.setProperty('--s',(next.card.bar*100).toFixed(1)+'%');if(next.segments[0])shareBar.style.setProperty('--v',next.segments[0]);}
  for(const [j,el] of [...strip.querySelectorAll<HTMLElement>('.st-vend b')].entries())el.style.setProperty('--v',next.segments[j]);
 }
 function pressLevel(c:Channel,level:string){if(compare?.modelId===c.id&&level===(previews[c.id]??c.base)){if(!onOpenCompare())closeCompare();}else tryEffort(c,level);}
 function pressStrip(c:Channel){if(compare?.modelId===c.id){if(!onOpenCompare())closeCompare();}else openCompare(c,previews[c.id]??c.current??undefined);}
 function paintScale(){setLanguage(locale);scale.innerHTML=inertStyles(scaleView());for(const b of scale.querySelectorAll<HTMLButtonElement>('.sc-l')){b.disabled=true;b.classList.add('na');b.style.setProperty('--k',String(levelK(b.dataset.level??'')));}}
 // D405: the code-drawn slots follow the tilted face (fader-view slotSvg); they are redrawn when the travel's height changes.
 function paintSlots(){
  const panel=root.querySelector<HTMLElement>('.dk-fad');if(!panel)return;
  const css=getComputedStyle(panel),slotW=parseFloat(css.getPropertyValue('--slot-w'))||4,pitch=(parseFloat(css.getPropertyValue('--fd-ch'))||64)+(parseFloat(css.getPropertyValue('--fd-gap'))||12);
  for(const [i,ch] of [...channels.querySelectorAll<HTMLElement>('.fd-ch')].entries()){
   const travel=ch.querySelector<HTMLElement>('.fd-travel'),slot=ch.querySelector<HTMLElement>('.fd-slot');if(!travel||!slot)continue;
   // An empty bay draws no slot: with no model there is nothing to set, and the page keeps no drawing without data.
   if(ch.classList.contains('empty')){if(slot.dataset.drawn){slot.replaceChildren();delete slot.dataset.drawn;}continue;}
   const height=travel.offsetHeight,width=travel.offsetWidth;if(!height||!width)continue;
   const pad=parseFloat(getComputedStyle(travel).getPropertyValue('--fd-pad'))||8,key=[width,height,pad,slotW,pitch].join();
   // macrevb-1229-2: the slot's slope (x per y), from the same face geometry, for the skewed trial rod.
   ch.style.setProperty('--slot-slope',String((i-1)*pitch*(1-TIER_Q)/Math.max(1,height-2*pad)));
   if(slot.dataset.drawn===key)continue;slot.dataset.drawn=key;slot.innerHTML=slotSvg({width,height,pad,slotW,off:i-1,pitch});
  }
 }
 root.querySelector<HTMLElement>('.dk-fad')?.style.setProperty('--tq',String(TIER_Q));
 if(typeof ResizeObserver!=='undefined'){const watch=new ResizeObserver(()=>paintSlots());for(const t of channels.querySelectorAll<HTMLElement>('.fd-travel'))watch.observe(t);}
 // macrevb-1204-1: a native tick repaints the cards only when a model's current effort or Fast changed (a live session aged
 // out of the 15-minute window), so the card and the comparison never keep a configuration the data no longer supports.
 let faderSig='';
 const faderSignature=(d:{faders:readonly {id:string;current:string|null;currentFast:boolean}[]})=>d.faders.map(f=>`${f.id}:${f.current??''}:${f.currentFast}`).join('|');
 function paintFaders(){
  const data=faderInput();faderSig=faderSignature(data);const input=record(details.publication),requested=selectedModel??safeText(input?.selectedModel),target=data.faders.find(f=>f.id===requested||f.sourceId===requested)?.id??null,ui={bank:bankIndex,bankSize:BANK_SIZE,selModel:target,previews,view:compare?{modelId:compare.modelId,trial:compare.trial,fast:compare.fast??null,from:'fader',key:compare.modelId}:null,phase:'open',reduced:true},model=faderModel(data,ui);bankIndex=model.bank;
  const targetChannel=model.all.find((c:{id:string})=>c.id===model.target);
  // The one selected model, by published id, for the surfaces that light with it (session line, rocket ring: WP-04, WP-12).
  const selSource=compare?data.faders.find(f=>f.id===compare!.modelId)?.sourceId:null;if(selSource)root.dataset.selModel=selSource;else delete root.dataset.selModel;
  for(const b of scale.querySelectorAll<HTMLButtonElement>('.sc-l')){const level=b.dataset.level??'',allowed=!!targetChannel&&targetChannel.levels.includes(level);b.disabled=false;b.classList.toggle('na',!allowed);b.onclick=e=>{if(!e.isTrusted||!allowed)return;pressLevel(targetChannel,level);};}
  for(const [i,ch] of [...channels.querySelectorAll<HTMLElement>('.fd-ch')].entries()){
   const c=model.channels[i];
   const sourceId=c?data.faders.find(f=>f.id===c.id)?.sourceId:null;
   // A slot can be repainted by banking or by ordinary publication updates.
   if(drag?.slot===i&&drag.sourceId!==sourceId)drag=null;
   const strip=ch.querySelector<HTMLButtonElement>('.fd-strip')!,leds=ch.querySelector<HTMLElement>('.fd-leds')!,travel=ch.querySelector<HTMLElement>('.fd-travel')!,marks=ch.querySelector<HTMLElement>('.fd-marks')!,cap=ch.querySelector<HTMLElement>('.fd-cap')!;
   ch.className='fd-ch'+(c?'':' empty');ch.dataset.model=c?.id??'';if(c){ch.classList.toggle('sel',!!c.sel);ch.classList.toggle('trying',!!c.trial);ch.classList.toggle('src',c.src==='fader');}strip.disabled=!c;strip.tabIndex=c?0:-1;travel.tabIndex=c&&!c.noLever?0:-1;
   leds.innerHTML=c?indicatorView(c):'';if(c?.leds.length){const indicator=leds.querySelector<HTMLElement>('.fd-indicator'),times=c.leds.map((x:{lastObservedAt:string|null})=>x.lastObservedAt?Date.parse(x.lastObservedAt):NaN).filter(Number.isFinite),latest=times.length?Math.max(...times):null;indicator?.setAttribute('aria-label',faderLampLabel(k=>ht(locale,k),locale,indicator.getAttribute('title')??c.name,latest));}strip.innerHTML=c?inertStyles(lcdView(c)):'';if(c)strip.dataset.card=c.card.state;else delete strip.dataset.card;marks.innerHTML=c?inertStyles(marksView(c)):'';cap.hidden=!c||c.noLever;cap.classList.toggle('unused',!!c&&c.card.state==='unused');if(!c)placeGhost(ch,0,null,false);
   if(!c){strip.removeAttribute('aria-label');strip.removeAttribute('data-strip');travel.removeAttribute('data-travel');strip.onclick=null;strip.onpointerdown=null;strip.onpointerup=null;strip.onpointercancel=null;strip.onlostpointercapture=null;travel.onkeydown=null;travel.onpointerdown=null;travel.onpointermove=null;travel.onpointerup=null;travel.onpointercancel=null;travel.removeAttribute('aria-valuenow');travel.removeAttribute('aria-valuetext');continue;}strip.dataset.strip=c.id;travel.dataset.travel=c.id;const shown=c.tEff||c.base;if(c.noLever){/* no efforts, no lever: not a slider, not focusable, hidden from assistive tech (macrevb-1052-5) */travel.hidden=true;travel.setAttribute('aria-hidden','true');travel.removeAttribute('role');travel.removeAttribute('aria-label');travel.removeAttribute('aria-valuenow');travel.removeAttribute('aria-valuetext');travel.removeAttribute('aria-valuemin');travel.removeAttribute('aria-valuemax');}else{travel.hidden=false;travel.removeAttribute('aria-hidden');travel.setAttribute('role','slider');travel.setAttribute('aria-valuemin','0');travel.setAttribute('aria-valuemax','4');travel.setAttribute('aria-label',c.name);travel.setAttribute('aria-valuenow',String(ladder.indexOf(shown)));travel.setAttribute('aria-valuetext',shown);}const dragging=drag?.slot===i;placeGhost(ch,c.capK,dragging?drag!.k:c.ghostK,dragging);travel.dataset.lever=c.base;travel.dataset.trial=c.tEff??'';setLever(cap,c.capK);travel.onkeydown=e=>{if(!e.isTrusted||!['ArrowUp','ArrowDown'].includes(e.key))return;e.preventDefault();const at=ladder.indexOf(shown),step=e.key==='ArrowUp'?1:-1;for(let n=at+step;n>=0&&n<ladder.length;n+=step)if(c.levels.includes(ladder[n])){selectedModel=c.id;tryEffort(c,ladder[n]);break;}};const nearest=(k:number)=>{const levels=c.levels as string[];let best=levels[0],delta=Infinity;for(const level of levels){const d=Math.abs(levelK(level)-k);if(d<delta){delta=d;best=level;}}return best;};
   travel.onpointerdown=e=>{if(!e.isTrusted||e.button!==0||drag||!sourceId||!c.levels.length)return;e.preventDefault();drag={pointer:e.pointerId,slot:i,sourceId,k:travelK(travel,e.clientY)};try{travel.setPointerCapture(e.pointerId);}catch{}travel.focus({preventScroll:true});placeGhost(ch,c.capK,drag.k,true);dragCard(c,nearest(drag.k));};
   // CKP-FAD-14: hovering the travel shows the blue dashed what-if box at the nearest offered level (not a trial: nothing is chosen).
   const peek=ch.querySelector<HTMLElement>('.fd-peek')!,hidePeek=()=>peek.classList.remove('on');
   travel.onpointerleave=hidePeek;
   travel.onpointermove=e=>{if(drag){if(drag.pointer!==e.pointerId||drag.slot!==i)return;hidePeek();drag.k=travelK(travel,e.clientY);placeGhost(ch,c.capK,drag.k,true);dragCard(c,nearest(drag.k));return;}if(e.pointerType==='touch'||!c.levels.length){hidePeek();return;}const at=nearest(travelK(travel,e.clientY));peek.style.setProperty('--k',String(levelK(at)));peek.classList.toggle('on',at!==c.base);};
   travel.onpointerup=e=>{
    if(!drag||drag.pointer!==e.pointerId||drag.slot!==i)return;
    drag=null;
    selectedModel=c.id;
    tryEffort(c,nearest(travelK(travel,e.clientY)));
   };
   travel.onpointercancel=e=>{if(!drag||drag.pointer!==e.pointerId||drag.slot!==i)return;drag=null;paintFaders();};strip.onpointerdown=e=>{if(!e.isTrusted||!e.isPrimary||e.button!==0||!sourceId||press||c.noLever)return;suppressClick=false;press=beginFaderPress(press,{pointer:e.pointerId,started:e.timeStamp,sourceId,pinned:!!c.pinned});strip.setPointerCapture(e.pointerId);};const release=(e:PointerEvent)=>{if(!e.isTrusted)return;const result=endFaderPress(press,e.pointerId,e.timeStamp,'up');press=result.active;const held=result.commit;if(!held)return;if(held.pinned){pins=pins.filter(id=>id!==held.sourceId);unpinned.add(held.sourceId);}else{pins=[held.sourceId,...pins.filter(id=>id!==held.sourceId)];unpinned.delete(held.sourceId);}reportPins(pins.slice(0,64));suppressClick=true;bankIndex=0;paintFaders();};strip.onpointerup=release;strip.onpointercancel=e=>{if(!e.isTrusted)return;press=endFaderPress(press,e.pointerId,e.timeStamp,'cancel').active;};strip.onlostpointercapture=e=>{if(press?.pointer===e.pointerId)press=null;};strip.onclick=e=>{if(!e.isTrusted)return;if(suppressClick&&e.detail!==0){suppressClick=false;return;}suppressClick=false;if(c.noLever)return;selectedModel=c.id;pressStrip(c);};strip.setAttribute('aria-label',stripAria(c));cap.style.setProperty('--k',String(c.capK));
   for(const [j,el] of [...marks.querySelectorAll<HTMLElement>('.fd-tick')].entries())el.style.setProperty('--k',String(c.ticks[j]));const rec=marks.querySelector<HTMLElement>('.fd-rec');rec?.style.setProperty('--k',String(c.recK));for(const [j,el] of [...marks.querySelectorAll<HTMLElement>('.fd-dot')].entries())el.style.setProperty('--k',String(c.dots[j].k));
   // CSP (style-src 'self') drops inline styles: the share bar's length and colour and the lamp colour go through CSSOM.
   const shareBar=strip.querySelector<HTMLElement>('.cd-bar');if(shareBar&&c.card.bar!=null){shareBar.style.setProperty('--s',(c.card.bar*100).toFixed(1)+'%');if(c.segments[0])shareBar.style.setProperty('--v',c.segments[0]);}
   for(const [j,el] of [...strip.querySelectorAll<HTMLElement>('.st-vend b')].entries())el.style.setProperty('--v',c.segments[j]);
   if(drag?.slot===i)dragCard(c,nearest(drag.k));
  }
  paintSlots();
  bank.innerHTML=bankView(model);root.querySelector('.dk-fad')?.classList.toggle('paged',model.banks>1||!model.all.length);if(!model.all.length)bank.append(node('p','mp-empty sm',ht(locale,'host.dataUnavailable')));for(const b of bank.querySelectorAll<HTMLButtonElement>('[data-bank]'))b.onclick=e=>{if(!e.isTrusted)return;bankIndex+=b.dataset.bank==='1'?1:-1;paintFaders();};
 }

 const bar=node('div','mfd-pk'),screen=node('div','mfd-screen'),page=node('div','mfd-page pg-overview'),footer=node('div','mfd-ok');page.dataset.role='screen-page';page.dataset.pageId='overview';footer.hidden=true;bar.setAttribute('role','toolbar');screen.dataset.mat='well';page.dataset.fill='page';screen.append(page);
 // A change of the screen's size redraws the overview, whose alert budget follows it.
 if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{if(selected===0&&page.clientHeight>0&&page.clientHeight!==pageFill?.h)paint(true);}).observe(page);
 // G3-171: one source for the range. The app's (the header's) range is read at every paint; the copy below is only the
 // fallback of a deck mounted without an app (tests).
 const rangeNow=():CockpitRange=>appRange?.()??uiRangeLocal;const pages=cockpitPageRegistry,modules=pages.map(p=>p.module);let calFilter:string|null=null,calDay=0,fcFill:{w:number;h:number}|null=null,uiWhere='time',uiProject:string|null=null,uiRangeLocal:CockpitRange=INITIAL_RANGE,painted:CockpitRange|null=null,uiChart='bars',uiStack=true,uiModels:'list'|'chart'='list',listPick:string|null=null,uiSubTab='now',uiCycle:string|null=null,gridFill:{w:number;h:number}|null=null;
 const buttons=pages.map((item,i)=>{const b=node('button','pk'),caption=node('span'),led=node('i','pk-led');b.type='button';b.dataset.role='page-key';b.dataset.mfd='page:'+modules[i].id;b.dataset.mat='part';b.append(caption,led);b.onclick=e=>{if(!e.isTrusted)return;alertsView=null;if(compare){delete previews[compare.modelId];compare=null;}returnPage=null;tuneModel=null;selected=i;beforeRedraw();paint();};bar.append(b);return {b,caption};});
 // D387 / D413: while a plugin screen is open (Calendar, Resources; D400: a HUD click opens the Models page, which is
 // not a screen) the Overview slot itself becomes the switch "‹ Overview │ icon + short name": the same 86 px grid cell, never wider, in the pressed key body. The left half returns
 // (as Escape does); the right half is the current screen, lit, and does nothing. One Tab stop: the arrows move between
 // the halves, Enter and Space press. No animation (D397).
 const seg=node('div','pk-seg'),segBack=node('button','h back'),segCur=node('button','h cur'),sepEl=node('i','sep');
 seg.hidden=true;seg.setAttribute('role','tablist');seg.dataset.mat='part';sepEl.setAttribute('aria-hidden','true');
 segBack.type='button';segBack.dataset.mfd='seg:overview';segBack.setAttribute('role','tab');
 segCur.type='button';segCur.dataset.mfd='seg:screen';segCur.setAttribute('role','tab');
 seg.append(segBack,sepEl,segCur);bar.append(seg);
 const toOverview=()=>{if(screenView!==null){closeScreenHook?.();screenView=null;}alertsView=null;if(compare){delete previews[compare.modelId];compare=null;}returnPage=null;tuneModel=null;selected=0;beforeRedraw();paint();buttons[0]?.b.focus({preventScroll:true});};
 segBack.onclick=e=>{if(e.isTrusted)toOverview();};
 // Roving tab stop: the half that has focus is the switch's one Tab stop.
 for(const [a,b] of [[segBack,segCur],[segCur,segBack]] as const)a.onfocus=()=>{a.tabIndex=0;b.tabIndex=-1;};
 // The screen half is the current view: pressing it changes nothing.
 segCur.onclick=e=>{if(e.isTrusted)e.preventDefault();};
 seg.onkeydown=e=>{if(!e.isTrusted||(e.key!=='ArrowLeft'&&e.key!=='ArrowRight'))return;e.preventDefault();const to=e.key==='ArrowLeft'?segBack:segCur,other=to===segBack?segCur:segBack;to.tabIndex=0;other.tabIndex=-1;to.focus();};
 const svg=(markup:string)=>{const tpl=document.createElement('template');tpl.innerHTML=markup;return tpl.content.firstElementChild!;};
 function paintSwitch(){
  const open=screenView,first=buttons[0]!.b,was=first.hidden?seg.contains(document.activeElement):first===document.activeElement;
  first.hidden=open!==null;seg.hidden=open===null;if(open===null)return;
  const overview=t(modules[0].title),en=locale==='en';
  // English has no room for "Overview": the left half shows the overview mark; the word stays in the tooltip and name.
  segBack.replaceChildren(svg(SEG_CHEVRON),en?svg(SEG_OVERVIEW):node('span','',overview));
  segBack.title=`${overview} (Esc)`;segBack.setAttribute('aria-label',`${ht(locale,pages[0].key)} (Esc)`);segBack.setAttribute('aria-selected','false');
  const icon=svg(open.icon);icon.setAttribute('class','ic');icon.setAttribute('width','10');icon.setAttribute('height','10');icon.setAttribute('aria-hidden','true');
  // No short name (or one too long): the icon alone, never an ellipsis.
  segCur.replaceChildren(icon,...(open.short?[node('span','',open.short)]:[]),node('i','led'));
  segCur.dataset.short=open.short?'true':'false';segCur.title=open.name;segCur.setAttribute('aria-label',open.name);segCur.setAttribute('aria-selected','true');
  if(segBack.tabIndex!==0&&segCur.tabIndex!==0)segBack.tabIndex=0;if(segBack.tabIndex===0)segCur.tabIndex=-1;
  seg.dataset.screen=open.id;seg.setAttribute('aria-label',t('mfd.keysAria'));if(was&&!seg.contains(document.activeElement))(segBack.tabIndex===0?segBack:segCur).focus({preventScroll:true});
 }
 mfd.replaceChildren(bar,screen,footer);
 // D667: a bar with no option is not shown at all (set from the DOM; a :has() rule here made WebKit restyle the faders during unload).
 if(typeof MutationObserver!=='undefined')new MutationObserver(()=>{const empty=!footer.querySelector('button');if(footer.hidden!==empty)footer.hidden=empty;}).observe(footer,{childList:true});
 // D466: a subscription strip (or its hover card's "7 天日历 ›") opens the 日历 page for that subscription, in the 7-day view.
 const openCalendar=(e:Event)=>{const detail=(e as CustomEvent<{scope?:unknown;range?:unknown}>).detail??{},at=modules.findIndex(m=>m.id==='calendar');if(at<0)return;
  endScreen();alertsView=null;if(compare){delete previews[compare.modelId];compare=null;}returnPage=null;tuneModel=null;selected=at;calDay=0;
  calFilter=typeof detail.scope==='string'&&detail.scope?detail.scope:null;
  const range=isCockpitRange(detail.range)?detail.range:null;if(range&&range!==rangeNow()&&!onRange?.(range))uiRangeLocal=range;
  paint(true);buttons[at]?.b.focus({preventScroll:true});};
 root.addEventListener('cockpit-calendar',openCalendar);
 // D474 §7.2: a band cell (or its reserve row) opens 订阅 on the scoped subscription.
 root.addEventListener('cockpit-open-subscription',()=>{const at=modules.findIndex(m=>m.id==='sub');if(at>=0)openPage(at);});
 // The study's floating LCD tooltip (mfd.css .mfd-tip) for chart cells and buckets: hover shows a [data-tip]'s lines,
 // the first as its heading. Text only; it never takes pointer events.
 const tip=node('div','mfd-tip');tip.hidden=true;tip.setAttribute('role','tooltip');screen.append(tip);
 const hideTip=()=>{tip.hidden=true;tip.replaceChildren();};
 const showTip=(source:Element,clientX?:number)=>{
  const lines=(source.getAttribute('data-tip')??'').split('\n').filter(Boolean);if(!lines.length){hideTip();return;}
  tip.replaceChildren(...lines.map((line,i)=>node('span',i?'':'h',line)));tip.hidden=false;
  const box=screen.getBoundingClientRect(),r=source.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;
  let left=r.right-box.left+6+w<=box.width?r.right-box.left+6:Math.max(0,r.left-box.left-6-w),top=Math.min(Math.max(0,r.top-box.top),Math.max(0,box.height-h));
  // A row-wide source (the totals row's "On this Mac") has no room beside it, and beside it would cover its own headline:
  // the tip goes just below it (above it when nothing fits below), at the pointer's side.
  // Another row-wide source (an alert line above the totals row) must not land on that headline either: the candidates are
  // below the row, above it, then over the row itself; the first one that is clear of the headline and inside the screen wins.
  if(r.width>box.width*.6){left=Math.min(Math.max(0,(clientX??r.left)-box.left),Math.max(0,box.width-w));
   const head=source.matches('.ov-top')?null:page.querySelector('.ov-top')?.getBoundingClientRect(),clear=(y:number)=>!head||y+box.top+h<=head.top||y+box.top>=head.bottom;
   const spots=[r.bottom-box.top+4,r.top-box.top-4-h,r.top-box.top];
   top=spots.find(y=>y>=0&&y+h<=box.height&&clear(y))??spots.find(clear)??spots[0];top=Math.max(0,top);}
  tip.style.left=left+'px';tip.style.top=top+'px';};
 const focusedChip=()=>page.querySelector('.pill.rc[data-tip]:focus');
 const restoreTip=()=>{const source=focusedChip();if(source)showTip(source);else hideTip();};
 screen.onpointerover=e=>{
  const source=(e.target as Element).closest?.('[data-tip]');
  if(source&&page.contains(source))showTip(source,e.clientX);else restoreTip();
 };
 screen.onpointerleave=restoreTip;
 screen.addEventListener('focusin',restoreTip);
 screen.addEventListener('focusout',e=>{if((e.target as Element).matches('.pill.rc[data-tip]'))hideTip();});
 // Public projection only: v1.1 charts, rankings and full session lists are
 // absent, not populated with the prototype's fixture numbers.
 // 时间 list from the admitted last-seen sessions only (CKP-MFD-23, bounded v1 part). The producer reports
 // running or idle and the last observation; it is never an end time, and per-session tokens are not reported.
 function lastSeen(members:ReturnType<typeof cockpitMembers>,ids:Map<string,string>){
  const detail=data?.details;if(!detail||detail.sessionCoverage!=='local-last-seen')return [];
  return detail.sessions.slice(0,64).flatMap(x=>{const at=Date.parse(x.lastObservedAt);if(!Number.isFinite(at)||(x.state!=='running'&&x.state!=='idle'))return [];
   const member=sessionMember(members,x);
   return [{ref:x.sessionRef,sub:member?ids.get(member.key)??null:null,tool:x.source,model:x.model,effort:x.effort,fast:false,project:x.projectLabel??'--',running:x.state==='running',startedAt:null,endedAt:null,lastAt:at,tokens:null}];});
 }
 // D63: the 7-day time view adds the recorded sessions (cockpitSessionsV1) that are not live now. Each shows its last
 // sighting only: no end time, title or token count.
 function recentSeen(members:ReturnType<typeof cockpitMembers>,ids:Map<string,string>,live:ReadonlySet<string>){
  const detail=data?.details;if(!detail?.recentSessions||detail.sessionCoverage!=='local-last-seen')return [];
  return detail.recentSessions.slice(0,200).flatMap(x=>{const at=Date.parse(x.lastObservedAt);if(!Number.isFinite(at)||live.has(x.sessionRef))return [];
   const member=x.subscriptionRef?members.find(m=>m.key===x.subscriptionRef):undefined;
   return [{ref:x.sessionRef,sub:member?ids.get(member.key)??null:null,tool:x.source,model:x.model,effort:x.effort,fast:false,project:x.projectLabel??'--',running:false,startedAt:null,endedAt:null,lastAt:at,tokens:null}];});
 }
 // The balance text of a current reading with a balance and no usage percentage; null otherwise.
 function balanceOnly(account:WireAccount):string|null{
  const c=account.credits,value=c?.balance;
  if(account.valueState!=='current'||!c||typeof value!=='number'||!Number.isFinite(value)||account.windows.some(w=>w.remainingPercent!==null))return null;
  return moneyText(c,locale)??formatCredits(value,locale);
 }
 function publicData(now=renderedNow){
  const members=data?cockpitMembers(data):[],ids=new Map(members.map((m,i)=>[m.key,'member'+i]));
  // Owner build 13 / study fixtures: the Subscription page names the subscription ("ChatGPT Pro"), not the tool, and
  // shows its vendor mark; the reading age is whole minutes, "just now" under one.
  // The mark comes from the provider table by vendor key, else tool id (#2987); a name it does not declare has none.
  const product:Readonly<Record<string,string>>={openai:'ChatGPT',claude:'Claude'},planOf=(account:WireAccount)=>isAPIAccount(account)?apiPlanText(locale):account.plan.name?(locale==='en'?account.plan.name.en:account.plan.name.zh):'';
  const titleOf=(row:WireRow,account:WireAccount)=>{const brand=row.vendorKey?product[row.vendorKey]:undefined,plan=planOf(account);return brand?[brand,plan].filter(Boolean).join(' '):locale==='en'?row.name.en:row.name.zh;};
  const ageOf=(account:WireAccount)=>{const at=account.observedAt?Date.parse(account.observedAt):NaN;if(!Number.isFinite(at))return null;const m=Math.round(Math.max(0,now-at)/60000);return m<1?null:m;};
  const colours=memberColours(members);
  const accounts=members.map(({key,row,account})=>({id:ids.get(key)!,name:titleOf(row,account),short:locale==='en'?row.name.en:row.name.zh,plan:planOf(account),vendor:row.vendorKey&&Object.hasOwn(vendorPalette,row.vendorKey)?row.vendorKey:'unknown',colour:colours.get(key)!,logo:engineMarkFile(row.vendorKey||row.id)??'',source:'native',state:account.valueState==='current'?'ok':account.valueState==='retained'?'stale':'none',ageMin:ageOf(account),support:'quota-only',pool:null,windows:account.valueState==='none'?[]:account.windows.filter(w=>!scopedWindow(w)).map(w=>deckWindow(data,row.id,account,w,now,locale,w.role==='session'?'5h':w.role==='weekly'?'week':w.role==='monthly'?'month':w.role==='daily'?'day':'other')),extras:account.valueState==='none'?[]:account.windows.filter(scopedWindow).map(w=>deckWindow(data,row.id,account,w,now,locale,'other')),cards:[],credits:scope==='all'&&prototypeEngineSupplement(account,data??undefined).reserveCredits?.balance!=null&&['credits','points'].includes(prototypeEngineSupplement(account,data??undefined).reserveCredits?.unit??'')?{balance:prototypeEngineSupplement(account,data??undefined).reserveCredits!.balance,drawing:null}:null,todayTokens:prototypeEngineSupplement(account,data??undefined).todayTokens,forecast:forecastOf(account.windows.filter(w=>!scopedWindow(w)).map(w=>runOutFields(runOutMinutes(data,row.id,account,w,now)))),peak:null,resets:resetHistory(data,account.subscriptionRef,row.id,now),usageStats:usageStats(data,account.subscriptionRef)}));
  // Owner D38: urgency order, subscription and time left; resets and stale readings are list-only (blue).
  // The overview follows the selected scope; the full list (the global lamp's destination) never does.
  const allAlerts=data?cautionItems(data,now,redBelow(),yellowBelow()).map(x=>({member:x.member,level:x.level,stable:x.stable,text:locale==='en'?x.text.en:x.text.zh,detail:x.detail?locale==='en'?x.detail.en:x.detail.zh:null,tip:x.tip?locale==='en'?x.tip.en:x.tip.zh:null,settings:x.settings===true,kind:x.kind,dot:x.dot??null,news:x.news??null,topic:x.topic,who:x.who?locale==='en'?x.who.en:x.who.zh:null,failed:x.failure?locale==='en'?x.failure.name.en:x.failure.name.zh:null})):[];
  const alerts=allAlerts.filter(x=>(scope==='all'||x.member===scope)&&!longDated(x)/* #2704: listed by the full list only */).map(({level,text,kind,dot,news,settings,member,topic,failed})=>({level,text,kind,dot,news,settings,topic/* D667: the overview drops only the lamp's quota lines */,name:accounts.find(a=>a.id===ids.get(member))?.short??failed??''/* D943: a subscription with no column is still named */}));
  // Public model data for the frontier (owner D39/D-B): the shared selection for this scope, ten at most.
  const published=publishedFleet(data,scope,now);
  // macrevc-1058-4: the Models list also shows an eligible model the history ranks as used even when it falls outside the ten-model field.
  const listModels=listFleet(data,scope,now,Infinity),knownIds=(data?.details?.publishedModels??[]).map(m=>m.id),scoredIds=(data?.details?.publishedModels??[]).filter(m=>m.efforts.some(e=>typeof e.ability==='number')).map(m=>m.id);
  return {now,accounts,alerts,allAlerts,events:[],...historyView(data,ids,now,locale),recordStart:recordStart(),sessionRanking:(()=>{const live=lastSeen(members,ids);return [...live,...recentSeen(members,ids,new Set(live.map(x=>x.ref)))];})(),models:published,listModels,knownIds,scoredIds,lineup:[],selection:{scope:scope==='all'?null:ids.get(scope)??null,field:published},empty:accounts.length===0,ids,members};
 }
 // The first local day of the recorded history (cockpitHistoryV1 dailyFrom), as a local midnight.
 function recordStart(){const from=data?.history?.coverage==='local-history'?data.history.dailyFrom:null;if(!from||!/^\d{4}-\d{2}-\d{2}$/.test(from))return null;const [y,m,day]=from.split('-').map(Number),at=new Date(y!,m!-1,day!);if(at.getFullYear()!==y||at.getMonth()!==m!-1||at.getDate()!==day)return null;return at.getTime();}
 const dayStart=(now:number,back:number)=>{const at=new Date(now);return new Date(at.getFullYear(),at.getMonth(),at.getDate()-back).getTime();};
 // Beyond the engine's three (moreFaderModels): published models in use, live or recorded (D391: only sessions of
 // ticked subscriptions arrive here), then those of a developer one of the user's subscriptions runs, in publication
 // order. Banks of three page through them.
 function moreFaderModels(value:WireCockpitData,subscriptions:readonly FaderSubscription[],live:readonly {readonly model:string}[]=[],recorded:readonly {readonly model:string}[]=[]){
  const published=value.details?.publishedModels??[];
  // D123 "show all models": every published model, not only those of the user's own plans.
  if(showAllModels)return published;
  return moreModels(published,live,recorded,subscriptions,new Set(historyUsage(value.history).keys()));
 }
 function paint(keepFaders=false,now?:number){
  if(now!==undefined)renderedNow=now;
  painted=rangeNow();
  hideTip();if(!keepFaders){paintScale();paintFaders();}bar.setAttribute('aria-label',t('mfd.keysAria'));
  buttons.forEach(({b,caption},i)=>{caption.textContent=t(modules[i].title);b.setAttribute('aria-label',ht(locale,pages[i].key));const lit=screenView===null&&i===selected;b.classList.toggle('on',lit);b.setAttribute('aria-pressed',String(lit));});
  paintSwitch();
  // The page's own measured size (the screen is absolute, so it does not depend on the content): the overview's alert budget reads it (V1-FINAL §13).
 if(page.clientHeight>0)pageFill={w:page.clientWidth,h:page.clientHeight};
  const d=publicData(),selectedId=scope==='all'?null:d.ids.get(scope)??null,subId=selectedId??subjectOf(d,{scope:null})?.id??null,ui={page:modules[selected].id,view:null,days:rangeNow()==='today'?24:rangeNow()==='7d'?7:30,range:rangeNow(),stack:uiStack,chart:uiChart,where:uiWhere,project:uiWhere==='time'?uiProject:null,models:uiModels,time:rangeNow()==='today'?'today':'7d',subTab:uiSubTab,subDays:rangeNow()==='30d'?30:7,cycle:uiCycle,older:false,scope:selectedId,selModel:listPick??tuneModel,trials:{},now:d.now,lang:locale,fill:{...(selected===0&&uiChart==='grid'&&gridFill?{ov:gridFill}:{}),...(pageFill?{page:pageFill}:{})},redAt:redBelow(),pctMode:showUsed()?'used':'left',yellowAt:yellowBelow()};
  root.querySelector('[data-caution]')?.classList.toggle('mfd-src',alertsView?.from==='caution');
  bar.classList.remove('dark');footer.className='mfd-ok';footer.onclick=null;
  // D387: a plugin screen is the whole view; the page underneath and its option keys are not shown.
  page.hidden=screenView!==null;
  // G3-171: before the first reply there is nothing to show yet; say so (busy) on every view the page carries, so a restored alerts list does not keep a stale busy flag.
  if(data||completedEmpty)page.removeAttribute('aria-busy');else page.setAttribute('aria-busy','true');
  if(screenView!==null){
   // D413: the screen's own choice (Resources: 10 min | 1 h) on the centre key; the side keys are blank flat keycaps, so
   // the row does not jump when the screen closes.
   const dead=()=>{const e=node('span','ok soft off dead');e.dataset.mat='part';e.setAttribute('aria-hidden','true');return e;},toggle=screenView.toggle;
   let centre:HTMLElement=dead();
   if(toggle){const b=node('button','ok soft'),label=node('span','ok-l');b.type='button';b.dataset.mfd='opt:screen';b.dataset.opt='screen';b.dataset.mat='part';
    toggle.options.forEach((x,j)=>{if(j){const sep=node('i','ok-sep');sep.setAttribute('aria-hidden','true');label.append(sep);}const c=node('b',x.value===toggle.value?'on':'',x.text);c.dataset.choice=x.value;label.append(c);});
    b.setAttribute('aria-label',toggle.options.map(x=>x.text).join(' | ')+': '+(toggle.options.find(x=>x.value===toggle.value)?.text??''));b.append(label);
    b.onclick=e=>{if(!e.isTrusted)return;const v=(e.target as HTMLElement).closest<HTMLElement>('[data-choice]')?.dataset.choice??toggle.options.find(x=>x.value!==toggle.value)?.value;if(v&&v!==toggle.value)toggle.pick(v);};
    centre=b;}
   page.replaceChildren();footer.replaceChildren(dead(),centre,dead());return;}
  if(compare&&!alertsView&&paintCompare(d,ui))return;
  if(alertsView){
   // CKP-MFD-55/56 (WP-11): the list view (mfd-pages/alerts.js). A row selects its subscription and returns to the
   // page the list was opened from, now scoped; a grey (unreadable) row opens Settings › Subscriptions instead.
   const back=t(pages[selected].module.title),mark=alertsView.from==='caution'?alertsView.mark??null:null,flashRow=alertsView.flash===true;alertsView.flash=false;
   page.className='mfd-page pg-alerts is-view';page.dataset.pageId='alerts';
   page.innerHTML=alertsPage(d.allAlerts.map(x=>{const where=x.member&&pageNote?pageNote(x.member):null;return where?{...x,text:x.text+' · '+where}:x;}),{back:{label:t('mfd.back',{p:back}),aria:t('mfd.backAria',{p:back})},mark,flash:flashRow,ack:alertsView.from==='caution'});
   // D474 §6.2: a name that does not fit fades over its last 12 pt (only when it overflows); the time is never cut.
   for(const who of page.querySelectorAll<HTMLElement>('.al-who'))who.classList.toggle('over',who.scrollWidth>who.clientWidth);
   footer.replaceChildren(...Array.from({length:3},()=>{const e=node('span','ok soft off');e.dataset.mat='part';e.setAttribute('aria-hidden','true');return e;}));
   page.onclick=e=>{
    if(!e.isTrusted)return;const target=e.target as HTMLElement;
    if(target.closest('[data-mfd="back"]')){closeAlerts();return;}
    const row=target.closest<HTMLElement>('[data-al]'),x=row?d.allAlerts.find(a=>a.stable===row.dataset.alId):undefined;if(!x)return;
    if(x.settings){onSettings();return;}
    if(d.members.some(m=>m.key===x.member)&&onScope?.(x.member)){setScope(x.member);closeAlerts();}
   };
   return;
  }
  page.className='mfd-page pg-'+modules[selected].id;page.dataset.pageId=modules[selected].id;
  // G3-171: before the first reply there is nothing to show yet; say so (loading) instead of the empty-subscriptions text.
  page.innerHTML=!data&&!completedEmpty?`<p class="mp-empty mp-loading" role="status">${t('eng.loading')}</p>`:d.empty?(GUIDE_PAGES.has(modules[selected].id)?guidePageHTML(modules[selected].id as GuidePage,(k,v)=>ht(locale,k,v),detected,guideDetails):`<p class="mp-empty">${t('eng.empty')}</p>`):inertStyles(modules[selected].render(d,ui));
  // D466: the 日历 page follows the header range (今天 = 24 h agenda, 7天 = week, 30天 = dated list) and the strip's filter.
  if(modules[selected].id==='calendar'&&data&&!d.empty){
   const model=calendarModel(data,renderedNow||d.now),member=calFilter===null?undefined:model.subs.find(x=>x.key===calFilter);if(!member)calFilter=null;
   paintCalendarPage(page,filterModel(model,calFilter),{locale,range:rangeNow(),filter:calFilter,filterName:member?(locale==='en'?member.name.en:member.name.zh).split(' / ')[0]!:null,day:calDay,
    clearFilter(){calFilter=null;paint(true);},pickDay(day){calDay=day;paint(true);},wider(){if(!onRange?.('7d')){uiRangeLocal='7d';paint(true);}}});
  }else delete page.dataset.calPop; // D499: a day's popover belongs to the calendar page and is forgotten when another page shows
  // The study's measured chart area (mfd.js): the heatmap takes the largest cells its area allows, so it is drawn at the
  // measured size, again once if that size changed.
  if(!d.empty&&selected===0){const area=page.querySelector<HTMLElement>('[data-fill="ov"]'),size=area?{w:Math.floor(area.clientWidth),h:Math.floor(area.clientHeight)}:null;if(size&&size.w>0&&size.h>0&&(gridFill?.w!==size.w||gridFill?.h!==size.h)){gridFill=size;page.innerHTML=inertStyles(modules[selected].render(d,{...ui,fill:{...ui.fill,ov:size}}));}} /* b8-owner-22: the Models chart is drawn at its measured area (it was a fixed 260x180, so its scale row was cut off). */ if(!d.empty&&modules[selected].id==='tune'&&uiModels==='chart'){const area=page.querySelector<HTMLElement>('[data-fill="fc"]'),size=area?{w:Math.floor(area.clientWidth),h:Math.floor(area.clientHeight)}:null;if(area&&size&&size.w>0&&size.h>0&&(()=>{const svg=area.querySelector('svg.fc');return !svg||svg.getAttribute('width')!==String(size.w)||svg.getAttribute('height')!==String(size.h);})()){fcFill=size;/* the check is the drawn SVG itself, not this cache: a redraw (reopen, range change) starts from the default size again */const again=document.createElement('div');again.innerHTML=modules[selected].render(d,{...ui,fill:{fc:size}});const fresh=again.querySelector('[data-fill="fc"]');if(fresh)area.replaceWith(fresh);}}
  // The page CSP (style-src 'self') drops the study markup's inline style attributes. The heatmap's placement and its
  // vendor colour (--hv) live there, so they are applied again through CSSOM, which the policy allows.
  // The vendor mark (plans.js glyph): a monochrome mask in the vendor ink; an unknown vendor has no mark.
  for(const e of page.querySelectorAll<HTMLElement>('i.mg[data-study-style]')){const css=e.getAttribute('data-study-style')??'',ink=/--v:(#[0-9a-f]{6})/i.exec(css)?.[1],url=/url\('assets\/brands\/([a-z-]+\.(?:svg|png))'\)/.exec(css)?.[1];e.removeAttribute('data-study-style');if(!url){e.remove();continue;}if(ink)e.style.setProperty('--v',ink);e.style.setProperty('-webkit-mask-image',`url('assets/brands/${url}')`);e.style.setProperty('mask-image',`url('assets/brands/${url}')`);}
  for(const e of page.querySelectorAll<SVGElement|HTMLElement>('svg.ov-heat[data-study-style],.hm-since[data-study-style]')){const css=e.getAttribute('data-study-style')??'';e.removeAttribute('data-study-style');for(const decl of css.split(';')){const at=decl.indexOf(':');if(at<0)continue;const name=decl.slice(0,at).trim(),value=decl.slice(at+1).trim();if(/^(left|top|--hv)$/.test(name)&&/^(-?\d+(\.\d+)?px|#[0-9a-f]{3,8})$/i.test(value))e.style.setProperty(name,value);}}
  // Opened from the HUD: the same return rule as the alerts view.
  if(returnPage!==null){const back=node('button','mfd-back',t('mfd.back',{p:t(pages[returnPage]!.module.title)}));back.type='button';back.dataset.mfd='back';page.prepend(back);}
  // D376 (CKP-ENG-27/55): the update time and refresh are the overview's bottom line, in every overview state. 全部 shows the
  // oldest reading and rereads everything; a selected subscription shows its own and rereads only it. Reads that keep
  // failing turn the line amber ("12 分钟前 · 重试", the full sentence on hover). The existing note sits on the same line.
  if(selected===0&&!d.empty){
   const own=selectedId?d.members[Number(selectedId.slice('member'.length))]:undefined,shown=own?[own]:d.members,state=footerState(shown.map(m=>m.account));
   const foot=node('div','ov-foot'),note=page.querySelector('.ov-note');if(note)foot.append(note);
   const line=node('div','eng-upd'),copy=state.at!==null?updatedCopy(state.at,d.now):null;line.dataset.failing=String(state.failing);
   if(copy){const text=node('span','eng-upd-t',state.failing?ht(locale,agoKey(copy.key),{n:copy.n}):ht(locale,copy.key,{n:copy.n}));line.append(text);}
   if(copy||state.failing){line.append(node('i','eng-upd-sep',' · '));}
   const button=node('button','eng-upd-r',ht(locale,state.failing?'host.retry':'host.refresh'));button.type='button';button.disabled=isRefreshing();button.dataset.refresh=own?.key??'all';
   button.setAttribute('aria-label',own?ht(locale,'host.refreshOne',{name:accountLabel(locale==='en'?own.row.name.en:own.row.name.zh,own.account,locale)}):ht(locale,'host.refreshAll'));
   if(state.failing)line.dataset.tip=[copy?ht(locale,copy.key,{n:copy.n}):'',ht(locale,'host.noNewData'),ht(locale,'host.retryTip')].filter(Boolean).join(' · ');
   line.append(button);foot.append(line);page.append(foot);
  }
  // The study's measured chart area (mfd.js): the heatmap takes the largest cells its area allows, so it is drawn at the
  // measured size, again once if that size changed. Measured after the back button and the update line are in (D390), and
  // only the chart area is replaced so they stay.
  if(!d.empty&&selected===0){const area=page.querySelector<HTMLElement>('[data-fill="ov"]'),size=area?{w:Math.floor(area.clientWidth),h:Math.floor(area.clientHeight)}:null;if(area&&size&&size.w>0&&size.h>0&&(gridFill?.w!==size.w||gridFill?.h!==size.h)){gridFill=size;const again=document.createElement('div');again.innerHTML=modules[selected].render(d,{...ui,fill:{...ui.fill,ov:size}});const fresh=again.querySelector('[data-fill="ov"]');if(fresh)area.replaceWith(fresh);}} /* b8-owner-22: the Models chart is drawn at its measured area (it was a fixed 260x180, so its scale row was cut off). */ if(!d.empty&&modules[selected].id==='tune'&&uiModels==='chart'){const area=page.querySelector<HTMLElement>('[data-fill="fc"]'),size=area?{w:Math.floor(area.clientWidth),h:Math.floor(area.clientHeight)}:null;if(area&&size&&size.w>0&&size.h>0&&(()=>{const svg=area.querySelector('svg.fc');return !svg||svg.getAttribute('width')!==String(size.w)||svg.getAttribute('height')!==String(size.h);})()){fcFill=size;/* the check is the drawn SVG itself, not this cache: a redraw (reopen, range change) starts from the default size again */const again=document.createElement('div');again.innerHTML=modules[selected].render(d,{...ui,fill:{fc:size}});const fresh=again.querySelector('[data-fill="fc"]');if(fresh)area.replaceWith(fresh);}}
  for(const e of page.querySelectorAll<SVGElement|HTMLElement>('svg.ov-heat[style],.hm-since[style]')){const css=e.getAttribute('style')??'';e.removeAttribute('style');for(const decl of css.split(';')){const at=decl.indexOf(':');if(at<0)continue;const name=decl.slice(0,at).trim(),value=decl.slice(at+1).trim();if(/^(left|top|--hv)$/.test(name)&&/^(-?\d+(\.\d+)?px|#[0-9a-f]{3,8})$/i.test(value))e.style.setProperty(name,value);}}
  // The overview draws its own totals row, "since" label and empty state (WP-12); the deck adds nothing to them.
  // D-D: the totals are this device's records; the totals row carries that as its hover note (it has no room for a label).
  if(selected===0&&d.daily.length){const top=page.querySelector<HTMLElement>('.ov-top');if(top)top.dataset.tip=ht(locale,'host.onThisMac');}
  // D63: the subscription usage block says where a shorter local record starts.
  const since=recordStart();
  if(since!==null&&selected===1)for(const stats of page.querySelectorAll<HTMLElement>('.sp-stats[data-days]')){const days=Number(stats.dataset.days),head=stats.querySelector('.stat-h');if(head&&Number.isFinite(days)&&since>dayStart(d.now,days-1))head.textContent+=' · '+t('mfd.since',{d:md(since,{lang:locale})});}
  // G3-109: a subscription with a balance but no usage percentage (Grok Build on the X Subscription, D228) has no
  // chart; its Overview shows the balance and why there is no percentage instead of an empty "Quota only". Recorded
  // token history (macrev2-925-1) keeps its totals and chart: the balance then follows the totals instead of the empty state.
  if(selected===0&&selectedId){const entry=d.members[Number(selectedId.slice('member'.length))],balance=entry?balanceOnly(entry.account):null;
   if(entry&&balance!==null){const block=node('div','ov-bal'),note=node('p','ov-bal-note',isAPIAccount(entry.account)?[apiBasisText(entry.account,locale),apiBaselineSinceText(entry.account,locale)].filter(Boolean).join(' · '):t(entry.row.id==='grok'?'mfd.balanceOnlyX':'mfd.balanceOnly'));block.append(node('span','lbl',t('mfd.balance')),node('b','',balance));
    const empty=page.querySelector('.mp-empty'),anchor=page.querySelector('.ov-top')??page.querySelector('.mfd-alerts')??page.querySelector('.mfd-back');
    if(empty)empty.replaceWith(block,note);else if(anchor)anchor.after(block,note);else page.prepend(block,note);}}
  // Study list IDs are positional; attach the originating member identity for focus restoration.
  for(const el of page.querySelectorAll<HTMLElement>('[data-mfd^="scope:member"]')){const match=/^scope:member(\d+)$/.exec(el.dataset.mfd??'');const member=match?d.members[Number(match[1])]:null;if(member){el.dataset.focusMember=member.key;}}
  // 30-day history and the full session list are unavailable, not zero.
  if(selected===1&&uiSubTab==='hist')for(const e of page.querySelectorAll<HTMLElement>('.mp-empty.sm'))e.textContent=ht(locale,'host.dataUnavailable');
  if(selected===1&&!subId)for(const [i,e] of [...page.querySelectorAll<HTMLElement>('.sa-list .sa')].entries())if(d.members[i]?.account.valueState==='retained')e.append(node('span','mfd-stale',ht(locale,'host.lastKnownReading')));
  if(selected===2)for(const e of page.querySelectorAll<HTMLElement>('.mp-empty:not(.period)'))e.textContent=ht(locale,'host.dataUnavailable');
  // Projects are not reported yet; the 时间 list is empty for a period only when last-seen sessions are admitted.
  if(selected===3&&!(uiWhere==='time'&&!d.usage?data?.details?.sessionCoverage==='local-last-seen':data?.history?.coverage==='local-history'))for(const e of page.querySelectorAll<HTMLElement>('.mp-empty'))e.textContent=ht(locale,'host.dataUnavailable');
  // The subscription list's chip colour comes from the inert study markup; restore only a validated hex colour.
  for(const e of page.querySelectorAll<HTMLElement>('i.chip[data-study-style]')){const colour=/^--v:\s*(#[0-9a-f]{6})\s*;?$/i.exec(e.getAttribute('data-study-style')??'')?.[1];e.removeAttribute('data-study-style');if(colour)e.style.setProperty('--v',colour);}
  // WP-13: the Models and Breakdown rows' share bars and colour chips; the page CSP drops inline style attributes, so they are set through CSSOM.
  for(const e of page.querySelectorAll<HTMLElement>('[data-p]'))e.style.setProperty('--p',e.dataset.p+'%');for(const e of page.querySelectorAll<HTMLElement>('i.chip[data-v],i.wu-bar[data-v]'))e.style.setProperty('--v',e.dataset.v!);
  if(selected===3)for(const b of page.querySelectorAll<HTMLElement>('.ws[data-mfd^="session:"]')){const x=d.sessionRanking.find((s:{ref:string})=>'session:'+s.ref===b.dataset.mfd) as {sub:string|null}|undefined,a=x?.sub?d.accounts.find(a=>a.id===x.sub):null;b.querySelector<HTMLElement>('.chip')?.style.setProperty('--v',a?.colour??UI_TOKEN.ink2);}
  if(selected===1&&subId){const index=Number(subId.slice('member'.length)),entry=d.members[index];if(entry?.account.valueState!=='none'&&!entry?.account.observedAt){const source=page.querySelector<HTMLElement>('.sp-sub .src');if(source)source.textContent=ht(locale,'host.readingTimeUnknown');}}
  // The cycle chart's vendor colour (--cv) sits in an inline style the page CSP drops; apply it through CSSOM.
  for(const e of page.querySelectorAll<SVGElement>('svg.cy-chart[data-study-style]')){const m=/--cv:\s*(#[0-9a-f]{3,8})/i.exec(e.getAttribute('data-study-style')??'');e.removeAttribute('data-study-style');if(m)e.style.setProperty('--cv',m[1]!);}
  // The page CSP drops inline styles: the 订阅 page's accent and label column are set through CSSOM (b8-owner-45).
  for(const e of page.querySelectorAll<HTMLElement>('.sp-now[data-study-style],.sp-h[data-study-style]')){const css=e.getAttribute('data-study-style')??'';e.removeAttribute('data-study-style');const acc=/--acc:\s*(#[0-9a-f]{6})/i.exec(css)?.[1],lbl=/--sp-lbl:\s*(\d+px)/.exec(css)?.[1];if(acc)e.style.setProperty('--acc',acc);if(lbl)e.style.setProperty('--sp-lbl',lbl);}
  // The reserve row ("储备") holds chips for banked resets and the reported credits balance.
  const reserveChips=():HTMLElement|null=>{const now=page.querySelector<HTMLElement>('.sp-now');if(!now)return null;let chips=now.querySelector<HTMLElement>('.sp-rs .chips');if(!chips){const row=document.createElement('div');row.innerHTML=inertStyles(reserveRowHtml(''));const el=row.firstElementChild as HTMLElement;now.insertBefore(el,now.querySelector('.sp-stats')??null);chips=el.querySelector<HTMLElement>('.chips');}return chips;};
  if(selected===1&&subId&&uiSubTab==='now'){
   const entry=d.members[Number(subId.slice('member'.length))];
   const cards=entry?deckResetCards(entry.account,data??undefined):null;
   if(cards&&cards.state!=='unknown'){
    const items=(cards.items??[]).flatMap(item=>item.expiresAt&&Number.isFinite(Date.parse(item.expiresAt))?[Date.parse(item.expiresAt)]:[]);
    const html=bankedChip(cards.count,items,{now:d.now,lang:locale});
    if(html)reserveChips()?.insertAdjacentHTML('afterbegin',html);
   }
  }
  // The prototype's credits chart assumes 30-day history. Show only an actual reported balance instead of fabricating that history or a zero.
  if(selected===1&&subId&&uiSubTab==='now'){const index=Number(subId.slice('member'.length)),entry=d.members[index],credits=entry?prototypeEngineSupplement(entry.account,data??undefined).reserveCredits:null;if(credits?.balance!==null&&credits?.balance!==undefined&&['credits','points'].includes(credits.unit)){const ref=entry?.account.subscriptionRef,verified=ref!=null&&data?.subscriptions.some(s=>s.subscriptionRef===ref),matches=verified?data?.details?.subscriptions.filter(s=>s.subscriptionRef===ref)??[]:[],observed=matches.length===1?matches[0].credits?.observedAt:null,readAt=observed&&Number.isFinite(Date.parse(observed))?Date.parse(observed):null,since=entry?.account.observedAt&&Number.isFinite(Date.parse(entry.account.observedAt))?(d.now-Date.parse(entry.account.observedAt))/6e4:null,chips=reserveChips();if(chips&&!chips.querySelector('.pill.cr'))chips.insertAdjacentHTML('beforeend',creditsChipHtml(credits.balance,readAt,false,{now:d.now,lang:locale},since));}}
  // D667: the time range is only the strip's hardware keys (global), so a page's range key is not repeated here (nor the 模型
  // page's 列表 | 图, which its title line carries); the bar shows the page's other display options only, and CSS hides it (and
  // its blank caps) until the big screen is hovered or focused.
  footer.replaceChildren();const raw=d.empty?[]:(modules[selected].optionKeys?.(ui,d)??[]);for(let i=0;i<3;i++){const item=raw[i] as {id:string;items?:{value:string|number;text:string;on:boolean}[];a?:{value:string|number;text:string;on:boolean};b?:{value:string|number;text:string;on:boolean}}|null|undefined;if(!item||item.id==='range'||item.id==='models'){/* the 模型 page carries its own 列表 | 图 switch in its title line */const e=node('span','ok soft off');e.dataset.mat='part';e.setAttribute('aria-hidden','true');footer.append(e);continue;}const b=node('button','ok soft'),label=node('span','ok-l'),choices=item.items??[item.a!,item.b!];b.type='button';b.dataset.mfd='opt:'+item.id;b.dataset.opt=item.id;b.dataset.mat='part';if((item as {hint?:string}).hint)b.dataset.tip=(item as {hint?:string}).hint!;b.setAttribute('aria-label',choices.map(x=>x.text).join(' | ')+': '+(choices.find(x=>x.on)?.text??''));choices.forEach((x,j)=>{if(j){const sep=node('i','ok-sep');sep.setAttribute('aria-hidden','true');label.append(sep);}const choice=node('b',x.on?'on':'',x.text);choice.dataset.choice=String(x.value);label.append(choice);});b.append(label);b.onclick=e=>{if(!e.isTrusted)return;const v=(e.target as HTMLElement).closest<HTMLElement>('[data-choice]')?.dataset.choice;if(item.id==='where'){uiWhere=v??(uiWhere==='time'?'proj':'time');uiProject=null;}else if(item.id==='models')uiModels=v==='chart'?'chart':v==='list'?'list':uiModels==='chart'?'list':'chart';else if(item.id==='chart')uiChart=v==='grid'?'grid':v==='bars'?'bars':uiChart==='grid'?'bars':'grid';else if(item.id==='stack')uiStack=v?v==='stack':!uiStack;else if(item.id==='tab')uiSubTab=v??(uiSubTab==='hist'?'now':'hist');else if(item.id==='cycle'){const other=choices.find(x=>!x.on);uiCycle=v??(other?String(other.value):uiCycle);}paint();};footer.append(b);}
  page.onclick=e=>{const target=e.target as HTMLElement;if(target.closest('a')){e.preventDefault();return;}
   // b8-owner-55: the empty state's connect key and links, its details toggle and the doctor command's copy key.
   {const connect=target.closest<HTMLElement>('[data-connect]');if(connect){if(e.isTrusted&&connect.dataset.connect)onConnect(connect.dataset.connect);return;}
    if(target.closest('[data-fr-details]')){if(e.isTrusted){guideDetails=!guideDetails;paint(true);page.querySelector<HTMLElement>('[data-fr-details]')?.focus({preventScroll:true});}return;}
    const copy=target.closest<HTMLButtonElement>('[data-fr-copy]');if(copy){if(e.isTrusted)void navigator.clipboard?.writeText(DOCTOR_COMMAND).then(()=>{copy.textContent=ht(locale,'host.guideCopied');},()=>{const code=page.querySelector('.fr-code');if(code)getSelection()?.selectAllChildren(code);});return;}}
   {const refresh=target.closest<HTMLButtonElement>('button[data-refresh]');if(refresh){if(e.isTrusted)onRefresh(refresh.dataset.refresh||'all');return;}}if(e.isTrusted&&target.closest('[data-mfd="back"]')){closeTune();return;}if(e.isTrusted&&target.closest('[data-mfd="alerts"]')){alertsView={from:'mfd'};paint();return;}/* b7-owner-11j: an unreadable line on the Overview (and the merged "N not read" one) opens Settings › Subscriptions. */if(e.isTrusted&&target.closest('[data-settings]')){onSettings();return;}/* D470 §7.2: a 去向 project row shows its sessions; the header button returns to all of them. */const proj=target.closest<HTMLElement>('[data-mfd^="proj:"]');if(e.isTrusted&&proj){uiWhere='time';uiProject=(proj.dataset.mfd??'').slice(5)||null;paint();return;}if(e.isTrusted&&target.closest('[data-mfd="where:all"]')){uiProject=null;paint();return;}const seg=target.closest<HTMLElement>('[data-mfd^="mview:"]');if(e.isTrusted&&seg){uiModels=seg.dataset.mfd==='mview:chart'?'chart':'list';paint();return;}const row=target.closest<HTMLElement>('[data-mfd^="model:"]');if(e.isTrusted&&row?.dataset.model){listPick=row.dataset.model;selectedModel=listPick;paint();return;}const b=target.closest<HTMLElement>('[data-mfd^="scope:"]');if(!e.isTrusted||!b)return;const index=Number((b.dataset.mfd??'').slice('scope:member'.length));const m=d.members[index];if(m&&onScope?.(m.key)){setScope(m.key);paint();}};
 }
 // The comparison card on the screen and its own bottom keys (mfd.js screen/renderMfd with VIEWS.compare).
 function paintCompare(d:ReturnType<typeof publicData>,ui:Record<string,unknown>){
  const f=faderInput().faders.find(x=>x.id===compare!.modelId);if(!f){compare=null;return false;}
  // Audit F 2/5: current and Fast are the session's as reported in this delivery (only the trial is the user's), and the
  // website link names the published model, not the fader's position.
  compare=refreshComparison(compare!,f);
  const fast=compareSpeedTiers(f,f.tier),{model,args:input}=comparisonInput(f,compare,fast.pool),view={models:[model],speedTiers:fast.speedTiers,sessionRanking:[],accounts:[],now:d.now};
  const args:CompareArgs=input;
  const back=t(pages[selected]!.module.title),draw=()=>{const kept=page.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.hover??null:null;page.classList.remove('viewing');page.innerHTML=inertStyles(comparison(view,{...ui,scope:null,trialNote:true,fill:cmpFill?{cmp:cmpFill}:{}},args));/* a click or Enter redraws the page: the keyboard stays on the same effort key */if(kept!==null)[...page.querySelectorAll<HTMLElement>('.lad[data-hover]')].find(k=>k.dataset.hover===kept)?.focus({preventScroll:true});};
  bar.classList.add('dark');for(const {b} of buttons){b.classList.remove('on');b.setAttribute('aria-pressed','false');}
  // CSP (style-src 'self') drops the key block's inline geometry (the ladder and the numbers under it inherit it); apply it through CSSOM after every draw.
  const ladder=()=>{for(const e of page.querySelectorAll<HTMLElement>('.cmp-keys[data-study-style]')){const css=e.getAttribute('data-study-style')??'';e.removeAttribute('data-study-style');for(const m of css.matchAll(/(--c[lr]):(\d+(?:\.\d+)?px)/g))e.style.setProperty(m[1]!,m[2]!);}};
  page.className='mfd-page pg-compare is-view own-title';page.dataset.pageId='compare';draw();
  // The chart is drawn at its measured size (mfd.js renderMfd), again once if that size changed.
  const measure=()=>{const area=page.querySelector<HTMLElement>('[data-fill="cmp"]');return area?{w:Math.floor(area.clientWidth),h:Math.floor(area.clientHeight)}:null;};
  let size=measure();
  if(size&&size.w>0&&size.h>0&&(cmpFill?.w!==size.w||cmpFill?.h!==size.h)){cmpFill=size;draw();}
  ladder();
  // Build 14c: a fill measured at zero (the screen not laid out yet, e.g. the first paint after a fader trial) left the
  // chart out for good. Watch the page's size (no timers: bundle rule) and draw the chart once the fill has a size, if
  // the same comparison is still shown.
  cmpWatch?.disconnect();cmpWatch=null;
  if((!size||!size.w||!size.h)&&typeof ResizeObserver!=='undefined'){const shown=compare,watch=new ResizeObserver(()=>{
    if(compare!==shown||!page.classList.contains('pg-compare')){watch.disconnect();if(cmpWatch===watch)cmpWatch=null;return;}
    const next=measure();if(!next||!next.w||!next.h)return;watch.disconnect();if(cmpWatch===watch)cmpWatch=null;
    if(cmpFill?.w!==next.w||cmpFill?.h!==next.h){cmpFill=next;draw();ladder();}});
   cmpWatch=watch;watch.observe(page);}
  const keys=document.createElement('template');keys.innerHTML=compareKeys(view,ui,args,{back});
  footer.className='mfd-ok mfd-vk';footer.replaceChildren(...(keys.content.firstElementChild?.childNodes??[]));
  footer.onclick=e=>{if(!e.isTrusted)return;const key=(e.target as Element).closest<HTMLElement>('[data-mfd]');if(!key)return;
   if(key.dataset.mfd==='back'){closeCompare();return;}
   const next=compareView.onClick('fast','',ui,view,args);if(next&&compare){compare={...compare,fast:next.trial.fast!};paint();}};
  // The effort keys, the chart columns and the reading line are linked: the pointer on an effort (data-hover), or keyboard focus on its key, only
  // shows that effort's reading and its neutral dashed marks (a temporary view). Nothing is tried and the page is not redrawn; the selected
  // configuration (title, blue column, fader, deltas) stays. Leaving, blurring or Esc puts the selected reading back; a click or Enter tries it.
  const hover=(effort:string|null)=>{/* the selected effort is already what the screen reads: looking at it is no temporary view */if(effort!==null&&effort===page.querySelector<HTMLElement>('.er-r.base')?.dataset.hv)effort=null;for(const el of page.querySelectorAll<HTMLElement>('[data-hv]'))el.classList.toggle('hot',effort!==null&&el.dataset.hv===effort);page.classList.toggle('viewing',effort!==null);};
  clearView=()=>{const was=page.classList.contains('viewing');hover(null);return was;};
  page.onpointerover=e=>{if(e.pointerType==='touch')return;hover((e.target as Element).closest<HTMLElement>('[data-hover]')?.dataset.hover??null);};
  page.onpointerleave=e=>{if(e.pointerType!=='touch')hover(null);};
  if(viewFocus){page.removeEventListener('focusin',viewFocus.on);page.removeEventListener('focusout',viewFocus.off);}
  viewFocus={on:(e:FocusEvent)=>{const key=(e.target as Element).closest<HTMLElement>('[data-hover]');if(key)hover(key.dataset.hover??null);},off:(e:FocusEvent)=>{const next=(e.relatedTarget as Element|null)?.closest?.('[data-hover]');if(!next)hover(null);}};
  page.addEventListener('focusin',viewFocus.on);page.addEventListener('focusout',viewFocus.off);
  page.onclick=e=>{const target=e.target as HTMLElement;if(target.closest('a')){e.preventDefault();return;}const key=target.closest<HTMLElement>('[data-mfd^="try:"]');if(!e.isTrusted||!key||!compare)return;
   const level=(key.dataset.mfd??'').slice(4),c={id:compare.modelId,current:compare.current,base:compare.current??(f.rec||f.top),currentFast:compare.currentFast};tryEffort(c,level);};
  return true;
 }
 /** Open page `i` as its tab does (⌘1–⌘5, a band cell). */
 function openPage(i:number){if(!Number.isInteger(i)||i<0||i>=modules.length)return;endScreen();alertsView=null;if(compare){delete previews[compare.modelId];compare=null;}returnPage=null;tuneModel=null;selected=i;paint(true);buttons[i]?.b.focus({preventScroll:true});}
 function closeTune(){if(returnPage===null)return false;selected=0;returnPage=null;tuneModel=null;paint();return true;}
 function closeAlerts(){if(!alertsView)return false;const focus=mfd.contains(document.activeElement);alertsView=null;paint();if(focus)buttons[selected]?.b.focus({preventScroll:true});return true;}
 const escape=(e:KeyboardEvent)=>{if(e.isTrusted&&e.key==='Escape'&&!e.altKey&&(alertsView?closeAlerts():compare?clearView?.()||cancelTrial()||closeCompare():closeTune()))e.preventDefault();};window.addEventListener('keydown',escape);
 // CKP-FAD-15: ⇧[ and ⇧] page the fader banks, as the ◀ ▶ keys do (D667: the bare [ and ] step the time range).
 const bankKeys=(e:KeyboardEvent)=>{if(!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey||e.repeat||!e.shiftKey||(e.code!=='BracketLeft'&&e.code!=='BracketRight'))return;const target=e.target;if(target instanceof Element&&target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))return;if(!bank.querySelector('[data-bank]'))return;e.preventDefault();bankIndex+=e.code==='BracketRight'?1:-1;paintFaders();};window.addEventListener('keydown',bankKeys);
 // D667: V switches the overview chart between bars and the day-by-hour grid (the hidden display bar's first key).
 const chartKey=(e:KeyboardEvent)=>{if(!e.isTrusted||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.repeat||e.key.toLowerCase()!=='v')return;const target=e.target;if(target instanceof Element&&target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))return;if(selected!==0||screenView!==null||alertsView||compare||!data||publicData().empty)return;e.preventDefault();uiChart=uiChart==='grid'?'bars':'grid';paint();};window.addEventListener('keydown',chartKey);
 // Audit F 1: fader ids are positions in the adapter's order, which a delivery can change (models in use lead). The
 // selection, the open comparison and the trial's ghost follow the published model they named, or end with it.
 // macrevb-1062-3 r2/r3: an explicit selection from the enlarged field shows the selected fader's bank, because the
 // renderer resolves the shared effort controls on the visible bank only. Only that event moves the bank: data refreshes,
 // local trials, record lines and manual paging never do (CKP-FAD-09). A clear, or a model without a fader here, keeps it.
 function showSelectedBank(){const at=selectedModel===null?-1:faderInput().faders.findIndex(f=>f.id===selectedModel);if(at>=0)bankIndex=Math.floor(at/BANK_SIZE);}
 function publishedOrder(){const input=record(details.publication);return Array.isArray(input?.faders)?input.faders.slice(0,100).map(v=>safeText(record(v)?.id)):[];}
 function carryOver(before:readonly string[]){
  const move=positionalRemap(before,publishedOrder()),moved:Record<string,string>={};
  for(const [id,level] of Object.entries(previews)){const to=move(id);if(to)moved[to]=level;}previews=moved;
  if(selectedModel!==null)selectedModel=move(selectedModel);
  if(compare){const to=move(compare.modelId);compare=to?{...compare,modelId:to}:null;}
 }
 // G3-110 / study cockpit.js setScope: a new scope starts at bank 1 and ends a comparison whose fader left the scope.
 function setScope(value:string){if(value===scope)return;scope=value;bankIndex=0;if(compare&&!faderInput().faders.some(f=>f.id===compare!.modelId)){delete previews[compare.modelId];compare=null;}}
 // CKP-STRIP-15: a record line names a session; the publication says which fader carries it.
 function sessionModel(ref:string){const input=record(details.publication);if(!input||!Array.isArray(input.faders))return null;const i=input.faders.slice(0,100).findIndex(v=>{const sessions=record(v)?.sessions;return Array.isArray(sessions)&&sessions.some(x=>record(x)?.ref===ref);});if(i<0)return null;const id='model'+i;/* D123 cap: a model dropped from the row has no fader to select */return faderInput().faders.some(f=>f.id===id)?id:null;}
 paint();return {
  /** Recovery contract: the deck's own render state, restored with the view after a refused render (glm-990-1). */
  checkpoint(){const held=new Map(heldCurrent),saved={details,publicationKey,scope,data,renderedNow,completedEmpty,compare,bankIndex,selectedModel,selected,alertsView,returnPage,tuneModel,previews:{...previews},press};return ()=>{({details,publicationKey,scope,data,renderedNow,completedEmpty,compare,bankIndex,selectedModel,selected,alertsView,returnPage,tuneModel,press}=saved);previews={...saved.previews};heldCurrent.clear();for(const [k,v] of held)heldCurrent.set(k,v);};},
  /** D387: the plugin host's one open screen (null = none); the deck follows it and calls `close` to end it. */
  bindScreen(close:()=>void){closeScreenHook=close;},screen(next:DeckScreen|null){if(next===null){if(screenView===null)return;screenView=null;selected=0;paint(true);return;}if(screenView?.id===next.id){const focus=footer.contains(document.activeElement);screenView=next;paint(true);if(focus)footer.querySelector<HTMLElement>('[data-opt="screen"]')?.focus({preventScroll:true});return;}if(compare){delete previews[compare.modelId];compare=null;selectedModel=null;}alertsView=null;returnPage=null;tuneModel=null;screenView=next;paint(true);},
  /** D474 §7.3 ⌘1–⌘5: open page `i` as its tab does (总览 · 订阅 · 模型 · 去向 · 日历). */
  openPage,
  /** b8-owner-55: where a connect key or link goes (the view posts `openSettingsRow`). */
  bindConnect(fn:(key:string)=>boolean){onConnect=fn;},
  /** b8-owner-55: the host's detection list; an empty page repaints with the tool it names. */
  detection(tools:readonly DetectedTool[]){detected=tools;if(completedEmpty||(data&&publicData().empty))paint(true);},
  /** D612: how the engine says where a subscription sits when it is on another page of the strip; the alert list appends it. */pageNotes(fn:((member:string)=>string|null)|null){pageNote=fn;},restorePins(ids:readonly string[]){pins=[...new Set(ids)].slice(0,64);unpinned.clear();if(data)this.render(data,renderedNow);},showAllModels(value:boolean){if(showAllModels===value)return;showAllModels=value;if(data)this.render(data,renderedNow);},/** WP-22 (macrevb-1062-3): the enlarged field's selection, by public model id; a model without a fader here, or null, selects none. */selectModel(id:string|null){selectedModel=id===null?null:faderInput().faders.find(f=>f.sourceId===id)?.id??null;showSelectedBank();paint();},showTune(id:string){/* D400: the same page as the 模型 key, in the user's last list/chart view, with this model selected. */const tune=modules.findIndex(m=>m.id==='tune');if(tune<0)return;endScreen();if(compare){delete previews[compare.modelId];compare=null;}alertsView=null;returnPage=null;selected=tune;tuneModel=id;listPick=null;paint();},knowsSession(ref:string){return sessionModel(ref)!==null;},highlightSession(ref:string|null){const id=ref?sessionModel(ref):null;for(const ch of channels.querySelectorAll<HTMLElement>('.fd-ch'))ch.classList.toggle('xhl',!!id&&ch.dataset.model===id);},/** D644: the porthole's unscored line opens the 模型 page as its key does, keeping the selected model. */showModels(){const tune=modules.findIndex(m=>m.id==='tune');if(tune<0)return;endScreen();if(compare){delete previews[compare.modelId];compare=null;}alertsView=null;returnPage=null;selected=tune;listPick=null;paint();},showWhere(){const at=modules.findIndex(m=>m.id==='where');if(at<0)return;if(compare){delete previews[compare.modelId];compare=null;}/* D667: the strip's "另 N 个 ›" opens the sessions view */uiWhere='time';uiProject=null;selected=at;alertsView=null;paint();},sessionSelected(ref:string){const id=sessionModel(ref);return id!==null&&selectedModel===id;},clearSession(){selectedModel=null;if(compare){delete previews[compare.modelId];compare=null;}paint();},selectSession(ref:string){uiProject=null;const id=sessionModel(ref);if(compare){delete previews[compare.modelId];compare=null;}if(id)selectedModel=id;const at=modules.findIndex(m=>m.id==='where');if(at>=0){selected=at;uiWhere='time';}alertsView=null;paint();},alertsOpen:()=>alertsView?.from==='caution',showAlerts(mark?:string|null){if(alertsView?.from==='caution'){closeAlerts();return false;}alertsView={from:'caution',mark:mark??null,flash:mark!=null};paint();return true;},refresh(now?:number){if(now!==undefined)renderedNow=now;paint(!drag&&faderSignature(faderInput())!==faderSig?false:true,now);},locale(value:Locale,now?:number){locale=value;paint(false,now);},render(value:WireCockpitData,now:number){press=null;completedEmpty=false;
 // D391 (owner 11-22): a subscription unticked in Settings has no card, so its sessions add no models to any view
 // (faders, cards, All) — the D123/D135 live-use inclusion is gone. The unfiltered sessions still feed the record strip.
 const visibleMembers=cockpitMembers(value),allMembers=cockpitMembers(value,true),admitted=(x:{readonly source:string;readonly subscriptionRef:string|null})=>sessionAdmittedBy(visibleMembers,x,allMembers),binding=sessionMembers(value),bound=(value.details?.sessions??[]).filter(admitted).map(x=>({...x,confirmedSubscriptionRef:x.subscriptionRef&&value.subscriptions.some(s=>s.subscriptionRef===x.subscriptionRef)&&binding.get(x.sessionRef)===x.subscriptionRef?x.subscriptionRef:null,subscriptionRef:binding.get(x.sessionRef)??null})),recorded=(value.details?.recentSessions??[]).filter(admitted);renderedNow=now;data=value;const publication=value.details?.publication;const nextKey=publication?JSON.stringify([publication.publicationId,publication.models.map(m=>m.id)]):null,before=publishedOrder();if(!fixturePublication&&nextKey!==publicationKey){previews={};selectedModel=null;bankIndex=0;compare=null;}publicationKey=nextKey;details={...details,publication:fixturePublication?details.publication:publication==null?null:(subscriptions=>!subscriptions.length&&!showAllModels&&hasHiddenMembers(value)?{accounts:[],faders:[]}:publicationFaders(publication,bound,moreFaderModels(value,subscriptions,bound,recorded),subscriptions,{now,ownPlansOnly:!showAllModels,recorded,usage:historyUsage(value.history)}))((members=>{const palette=memberColours(members);return members.map(m=>({key:m.key,developer:toolDevelopers[m.row.id]??null,colour:palette.get(m.key)!,models:memberModelList(value,m.row.id,m.account.plan.id,m.account.subscriptionRef)}));})(visibleMembers)),liveSessions:value.details?bound:null,resetEvents:value.details?.resetEvents??null};carryOver(before);root.dataset.detailsAvailable=String(value.details!=null);paint();},scope(value:string){setScope(value);paint();},range(value:CockpitRange){uiRangeLocal=value;if(painted===rangeNow()&&painted===value)return;paint();},cancelPress(){press=null;suppressClick=false;},clear(complete=false){completedEmpty=complete;hideTip();listPick=null;uiProject=null;publicationKey=null;press=null;drag=null;unpinned.clear();suppressClick=false;data=null;root.dataset.detailsAvailable='false';details=unavailablePrototypeDetailsFixture();bankIndex=0;selectedModel=null;previews={};scope='all';selected=0;alertsView=null;returnPage=null;tuneModel=null;compare=null;paint();},dispose(){root.removeEventListener('cockpit-calendar',openCalendar);publicationKey=null;press=null;drag=null;pins=[];unpinned.clear();suppressClick=false;window.removeEventListener('keydown',escape);window.removeEventListener('keydown',bankKeys);window.removeEventListener('keydown',chartKey);alertsView=null;compare=null;returnPage=null;tuneModel=null;data=null;root.dataset.detailsAvailable='false';details=unavailablePrototypeDetailsFixture();bankIndex=0;selectedModel=null;previews={};scope='all';selected=0;paint();for(const {b} of buttons)b.onclick=null;page.onclick=null;screen.onpointerover=null;screen.onpointerleave=null;hideTip();}};
}
