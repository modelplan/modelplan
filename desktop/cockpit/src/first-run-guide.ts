// SPDX-License-Identifier: MIT
// b8-owner-55 (D549, D516): what the cockpit says before any subscription is read. The host sends the tools this Mac has
// (`detected`, from the engine's consent facts, so it arrives even when no subscription exists yet). One primary key on
// the Overview, one sentence and a text link on every other page, the doctor command only under the Overview's details.
import type {DetectedTool} from './first-run-detection.js';
export {validDetection,type DetectedTool} from './first-run-detection.js';
/** Page text for one locale (the page passes ht bound to its locale; the tests pass the same tables). */
export type Tr=(key:string,vars?:Readonly<Record<string,string|number>>)=>string;

/** Where a connect press goes: one detected tool's row, the "detected, not added" section, or the supported list. */
export interface ConnectTarget {readonly key:string;readonly label:string}
export type GuidePage='overview'|'sub'|'tune'|'where'|'calendar';
export const DOCTOR_COMMAND='modelplan doctor';
/** Absent tools listed by name under the Overview's details before they fold into "N other tools". */
const LISTED_ABSENT=2;

const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
export const foundTools=(tools:readonly DetectedTool[])=>tools.filter(x=>x.detected);

/** The one place a connect press goes, named by what the host found (a tool's name when there is exactly one). */
export function connectTarget(tr:Tr,tools:readonly DetectedTool[]):ConnectTarget{
 const found=foundTools(tools);
 if(found.length===1)return {key:found[0]!.id,label:tr('host.guideSetUp',{name:found[0]!.name})};
 if(found.length>1)return {key:'detected',label:tr('host.guideConnectFound',{n:found.length})};
 return {key:'supported',label:tr('host.guideConnectFirst')};
}
export function guideTitle(tr:Tr,tools:readonly DetectedTool[]):string{
 const found=foundTools(tools);
 return found.length===1?tr('host.guideOneTitle',{name:found[0]!.name}):found.length>1?tr('host.guideManyTitle',{n:found.length}):tr('host.guideNoneTitle');
}
/** The quota table's two lines (D516 §4.15 sentence when nothing is detected). */
export function engineEmptyLines(tr:Tr,tools:readonly DetectedTool[]):{title:string;text:string}{
 const found=foundTools(tools);
 if(found.length===1)return {title:guideTitle(tr,tools),text:tr('host.engineOneText',{name:found[0]!.name})};
 if(found.length>1)return {title:guideTitle(tr,tools),text:tr('host.engineManyText')};
 return {title:tr('host.engineNoneTitle'),text:tr('host.engineNoneText')};
}
const PAGE_KEY:Record<Exclude<GuidePage,'overview'>,string>={sub:'Sub',tune:'Tune',where:'Where',calendar:'Calendar'};
function connectButton(target:ConnectTarget,cls:string):string{
 return `<button type="button" class="${cls}" data-connect="${esc(target.key)}">${esc(target.label)}</button>`;
}
function details(tr:Tr,tools:readonly DetectedTool[]):string{
 const found=foundTools(tools),absent=tools.filter(x=>!x.detected),listed=absent.slice(0,LISTED_ABSENT),rest=absent.length-listed.length;
 const row=(name:string,state:string,on:boolean)=>`<li class="fr-tool${on?' on':''}"><span class="fr-tool-n">${esc(name)}</span><span class="fr-tool-s">${esc(state)}</span></li>`;
 const rows=[...found.map(x=>row(x.name,tr('host.guideStateFound'),true)),...listed.map(x=>row(x.name,tr('host.guideStateAbsent'),false)),
  ...(rest>0?[row(tr('host.guideOthers',{n:rest}),tr('host.guideStateAbsent'),false)]:[])];
 return `<div class="fr-details"><p class="fr-h">${esc(tr('host.guideDetailsTitle'))}</p>${rows.length?`<ul class="fr-tools">${rows.join('')}</ul>`:''}`+
  `<p class="fr-text">${esc(tr('host.guideDoctorLine'))}</p><div class="fr-cmd"><code class="fr-code">${DOCTOR_COMMAND}</code>`+
  `<button type="button" class="fr-copy" data-fr-copy="">${esc(tr('host.guideCopy'))}</button></div></div>`;
}
/** One MFD page's empty state. The Overview keeps D536's fixed alert slot ("No alerts") and its bottom line. */
export function guidePageHTML(page:GuidePage,tr:Tr,tools:readonly DetectedTool[],detailsOpen=false):string{
 const target=connectTarget(tr,tools),found=foundTools(tools),one=found.length===1?found[0]!:null;
 if(page!=='overview'){
  const text=one?tr('host.guide'+PAGE_KEY[page]+'One',{name:one.name}):tr('host.guide'+PAGE_KEY[page]+'None');
  return `<div class="fr-guide fr-page" data-first-run="${page}"><p class="fr-title">${esc(guideTitle(tr,tools))}</p><p class="fr-text">${esc(text)}</p>${connectButton(target,'fr-link')}</div>`;
 }
 const body=detailsOpen?details(tr,tools):
  `<div class="fr-body"><p class="fr-title">${esc(guideTitle(tr,tools))}</p><p class="fr-text">${esc(one?tr('host.guideOneText',{name:one.name}):tr('host.guideNoneText'))}</p>`+
  `<div class="fr-acts">${connectButton(target,'fr-primary')}${found.length?connectButton({key:'supported',label:tr('host.guideConnectOther')},'fr-link'):''}</div>`+
  (found.length?'':`<p class="fr-support">${esc(tr('host.guideSupported'))}</p>`)+'</div>';
 const toggle=`<button type="button" class="fr-more" data-fr-details="" aria-expanded="${detailsOpen}">${esc(tr(detailsOpen?'host.guideDetailsOpen':'host.guideDetails'))}</button>`;
 return `<div class="fr-guide fr-ov" data-first-run="overview"><p class="fr-alerts">${esc(tr('host.guideNoAlerts'))}</p>${body}<div class="fr-foot">${toggle}</div></div>`;
}
