// SPDX-License-Identifier: MIT
// The record strip shows producer-reported running and last-seen (CLI state "idle") sessions.
// Last-seen evidence does not establish an end time or a complete history.
// Owner decision D277 (2026-11-16, CKP-STRIP-09/16/17): chip · tool · project · model + effort · elapsed · tokens · right
// end, where the right end is "● 58 t/s" with the cursor while running and "6m ago" when idle. The strip is "now": it
// follows the render clock and the minute ticks, never the global time range.
// D667 (owner 2026-12-09, restraint pass): with nothing running the strip is one line, "没有会话在跑 · 最近：…" (the last
// session seen); while sessions run it shows them, one to three rows; beyond three, three rows and "另 N 个 ›", which opens
// the 去向 page's sessions view. The strip reports its line count so the freed height goes to the big screen.
import {modelName as displayModelName} from '../../model-name.js';
import {ht} from '../../host-text.js';
import {TAPE_ROWS,tapeLineCount} from './prototype-layout.js';
import {tapeLabel} from '../../a11y-labels.js';
import type {WireCockpitData} from '../../../generated/wire.js';
import {cockpitMembers} from '../../members.js';
import {sessionMember,memberColours,NEUTRAL} from '../../session-binding.js';
import {shortLabel} from '../../../study/rocket-r1/short-label.js';
import {sessionLine} from '../../../study/rocket-r1/session-line.js';
import {approxCost} from '../../../study/rocket-r1/mfd-pages/fmt.js';
// The producer's label for a project that has a reference but no name the tool stores (cockpit_details.go).
const UNNAMED='Unnamed project';
type Locale='en'|'zh-CN';
const esc=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
type TapeSession=NonNullable<WireCockpitData['details']>['sessions'][number];
// CKP-STRIP-15: the frame owns what a line links to; the tape only reports which line.
export interface TapeLink {knows(ref:string):boolean;hover(session:TapeSession|null):void;select(session:TapeSession):void;more():void;clear():void;}
/** D667: the strip's line count for a reading, before anything paints (the view sizes the console row from it first). */
export function tapeLinesFor(data:WireCockpitData|null):number {const d=data?.details;return tapeLineCount(d?.sessionCoverage==='local-last-seen'?(d.sessions??[]).filter(s=>s.state==='running').length:0);}
export function mountPrototypeTape(root:HTMLElement,link?:TapeLink,onLines?:(lines:number)=>void){
 const host=root.querySelector<HTMLElement>('.ck-tape')!;let locale:Locale='en',lines=0,data:WireCockpitData|null=null,named=true,now=0;
 function paint(){
  const detail=data?.details,coverage=detail?.sessionCoverage??'unavailable';
  host.dataset.sessionsAvailable=String(!!detail&&coverage==='local-last-seen');
  const sessions=coverage==='local-last-seen'?(detail?.sessions??[]).filter(s=>s.state==='running'||s.state==='idle').slice().sort((a,b)=>Number(b.state==='running')-Number(a.state==='running')):[];
  host.setAttribute('aria-label',tapeLabel(k=>ht(locale,k),coverage,sessions.length));
  // D667: running sessions only, at most TAPE_ROWS rows; with none running one quiet line names the last session seen.
  const running=sessions.filter(s=>s.state==='running'),seenAt=(s:TapeSession)=>Date.parse(s.lastObservedAt??'')||0,recent=sessions.filter(s=>s.state!=='running').sort((a,b)=>seenAt(b)-seenAt(a))[0]??null;
  const shown=running.slice(0,TAPE_ROWS),members=data?cockpitMembers(data):[];
  // The chip is the session's subscription colour (study tape.js); an unbound session stays neutral.
  // A published model reads by its short name, as on the faders and the HUD; anything else as reported.
  const names=new Map([...(detail?.publishedModels??[]),...(detail?.publication?.models??[])].map(m=>[m.id,shortLabel(m.name)])),modelName=(id:string)=>names.get(id)??id;
  const naming=(session:TapeSession)=>{
   // Older replies carried display names directly and omitted the publication catalogue.
   const legacy=detail?.publishedModels===undefined&&!detail?.publication&&!session.modelDisplay?
    displayModelName(undefined,session.model,locale):undefined;
   return displayModelName(names.get(session.model)??(legacy?.unlisted?legacy.name:undefined),session.modelDisplay,locale);
  };
  const palette=memberColours(members),colours=shown.map(s=>{const m=sessionMember(members,s);return m?palette.get(m.key)??NEUTRAL:NEUTRAL;});
  // D470 tape (board, master spec §2.3): chip · tool · project · title · model effort · elapsed · tokens ≈$ · rate / ago. The
  // title is the tool's own, shown only while project names are on; ≈$ is the session's estimate so far, small, from the
  // recorded session (absent while unknown, never $0).
  const costs=new Map((detail?.recentSessions??[]).map(r=>[r.sessionRef,approxCost(r.costUsd??NaN)]));
  // G3-100: no project in the tool's own definition reads "No project"; with names turned off the label stays hidden ("--").
  // glm-909-1: the producer's state decides, so a name hidden by `project-labels off` never reads "No project".
  const projectOf=(s:TapeSession)=>{const state=s.projectState??(s.projectLabel===UNNAMED?'unnamed':s.projectLabel===null?'none':'named');
   return !named||state==='hidden'?'--':state==='unnamed'?(ht(locale,'host.projectUnnamed')):state==='none'?(ht(locale,'host.projectNone')):s.projectLabel??'--';};
  const linkedTo=(s:TapeSession)=>!!link&&(!!s.subscriptionRef||link.knows(s.sessionRef));
  const rows:string[]=shown.map(s=>{
   const line=sessionLine(s,now,locale,modelName),name=naming(s);
   const running=line.running?(ht(locale,'host.running')):(ht(locale,'host.lastSeen')),rateLabel=line.rate===null?'':(ht(locale,'host.sessionRate'))+Math.round(line.rate)+' t/s';
   const project=projectOf(s);
   const sessionTitle=named&&s.title?s.title:'',cost=costs.get(s.sessionRef)??'';
   const linked=linkedTo(s);
   // CKP-STRIP-16: an unknown elapsed time or token count leaves its cell empty (the grid keeps its columns), never "--".
   const model=name.unknown?ht(locale,'host.unknownModel'):name.name,badge=ht(locale,'host.unlistedModel'),elapsed=line.elapsed===null?'':ht(locale,'host.sessionElapsed',{d:line.elapsed}),tokens=line.tokens===null?'':ht(locale,'host.sessionTokens',{n:line.tokens});
   const right=line.running?`●${line.rate===null?'':` ${esc(Math.round(line.rate))}<em class="t-unit"> t/s</em>`}<i class="t-cur" aria-hidden="true"></i>`:esc(line.ago??'');
   return `<button class="tl t-observed" data-role="session-row" type="button"${linked?'':' aria-disabled="true" tabindex="-1"'} data-session="${esc(s.sessionRef)}" data-state="${line.running?'running':'idle'}" aria-label="${esc([line.tool,project,sessionTitle,[model,name.unlisted?badge:'',line.effort].filter(Boolean).join(' '),elapsed,tokens,cost,running,line.running?rateLabel:line.ago].filter(Boolean).join(' · '))}">
   <i class="chip"></i><span class="t-tool" title="${esc(s.source)}">${esc(line.tool)}</span><span class="t-proj">${esc(project)}</span><span class="t-title"${sessionTitle?` title="${esc(sessionTitle)}"`:''}>${esc(sessionTitle)}</span>
   <span class="t-me"><span class="t-model${name.unknown?' t-unknown':name.unlisted?' t-unlisted':''}" title="${esc(model)}">${esc(model)}</span>${name.unlisted?` <span class="t-badge">${esc(badge)}</span>`:''}${line.effort?` <span class="t-eff">${esc(line.effort)}</span>`:''}</span>
   <span class="t-elapsed">${esc(line.elapsed??'')}</span><span class="t-tok">${esc(line.tokens??'')}</span><span class="t-cost">${esc(cost)}</span><span class="t-live">${right}</span></button>`;
  });
  // CKP-STRIP-50 / D667: past three running sessions a short last line opens the where page's sessions ("另 2 个 ›").
  if(running.length>shown.length)rows.push(`<button class="tl t-overflow" type="button" data-more="1">${esc(ht(locale,'host.moreSessionsShort',{n:running.length-shown.length}))}</button>`);
  // D667: nothing running is one quiet line; the last session seen follows it and links like a row does.
  else if(!shown.length){
   const quiet=coverage==='local-last-seen'?`<span class="t-none">${esc(ht(locale,'host.tapeQuiet'))}</span>`:'';
   let last='';
   if(quiet&&recent){const line=sessionLine(recent,now,locale,modelName),name=naming(recent),model=name.unknown?ht(locale,'host.unknownModel'):name.label;
    const words=[line.tool,projectOf(recent),[model,line.effort].filter(Boolean).join(' '),line.ago??''].filter(Boolean).join('  ');
    last=`<i class="t-sep" aria-hidden="true"> · </i><button class="t-recent" type="button"${linkedTo(recent)?'':' aria-disabled="true" tabindex="-1"'} data-session="${esc(recent.sessionRef)}" data-state="idle">${esc(ht(locale,'host.tapeRecent'))}${esc(words)}</button>`;}
   rows.push(`<div class="tl t-quiet">${quiet}${last}</div>`);
  }
  const want=tapeLineCount(running.length);
  // macrev2-1024-3: a repaint keeps the keyboard focus on the same still-listed session (or the overflow button).
  const had=host.contains(document.activeElement)?document.activeElement as HTMLElement:null,keep=had?.dataset.session??(had?.dataset.more?'':null);
  host.classList.toggle('t-has-title',named&&shown.some(s=>!!s.title));host.classList.toggle('t-has-cost',shown.some(s=>!!costs.get(s.sessionRef)));
  host.innerHTML=`<div class="t-lines">${rows.join('')}</div>`;
  if(want!==lines){lines=want;host.style.setProperty('--tape-lines',String(lines));onLines?.(lines);}
  if(keep!==null&&had)(keep===''?host.querySelector<HTMLElement>('[data-more]'):[...host.querySelectorAll<HTMLElement>('[data-session]')].find(e=>e.dataset.session===keep))?.focus({preventScroll:true});
  for(const [i,chip] of [...host.querySelectorAll<HTMLElement>('.t-observed .chip')].entries())chip.style.setProperty('--v',colours[i]??NEUTRAL);
 }
 const sessionAt=(target:EventTarget|null)=>{const row=target instanceof Element?target.closest<HTMLElement>('[data-session]'):null;if(!row||row.getAttribute('aria-disabled')==='true')return null;return data?.details?.sessions.find(s=>s.sessionRef===row.dataset.session)??null;};
 if(link){
  host.addEventListener('pointerover',e=>link.hover(sessionAt(e.target)));host.addEventListener('pointerleave',()=>link.hover(null));
  host.addEventListener('focusin',e=>link.hover(sessionAt(e.target)));host.addEventListener('focusout',()=>link.hover(null));
  host.addEventListener('click',e=>{if(!e.isTrusted)return;const target=e.target instanceof Element?e.target:null;if(target?.closest('.t-overflow')){link.more();return;}const session=sessionAt(e.target);if(session)link.select(session);else if(!target?.closest('[data-session]'))link.clear();});
 }
 paint();return {
  /** Recovery contract: the tape's own render state, restored with the view after a refused render (glm-990-1). */
  checkpoint(){const saved={data,named,now};return ()=>{({data,named,now}=saved);};},
  locale(value:Locale){locale=value;paint();},
  /** D667: the strip's current line count (the view sizes the strip and the big screen from it). */
  lines(){return lines;},render(value:WireCockpitData,namesShown=true,at=Date.now()){data=value;named=namesShown;now=at;paint();},
  /** A minute tick: elapsed time and age move with the clock, not only with a new reading. */
  refresh(at:number){now=at;paint();},clear(){data=null;paint();}};
}
