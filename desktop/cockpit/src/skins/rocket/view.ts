// SPDX-License-Identifier: MIT

import {ht} from '../../host-text.js';
import {mountHeaderRange} from './header-range.js';
import type { WireCockpitData } from '../../../generated/wire.js';
import {websiteAction} from '../../website-link.js';
import type { Appearance,CockpitView,LiveAppearance,ShellState,PageAction } from '../../bridge.js';
import {effectiveRedBelow,effectiveYellowBelow} from '../../threshold.js';
import { mountPrototypeHelp } from './prototype-help.js';
import { prototypeFrame } from './prototype-frame.js';
import { cockpitLayout } from './prototype-layout.js';
import { renderPrototypeEngine, forgetRestores } from './prototype-engine.js';
import { mountPrototypeDeck } from './prototype-deck.js';
import { paintHud,wireHud } from './prototype-hud.js';
import { mountPrototypeTape, tapeLinesFor } from './prototype-tape.js';
import { cockpitMembers,setMemberOrder,setHiddenMembers,setSeenSubscriptions,forgetSeenSubscriptions } from '../../members.js';
import { thrustState } from '../../thrust.js';
import { mountPrototypeBase } from './prototype-base.js';
import { cautionItems,counted,lights,readWindows,type CautionItem } from '../../caution.js';
import { createCautionMemory } from '../../caution-ack.js';
import {currentWindow,withoutProjectNames} from '../../prototype-data-adapter.js';
import {COCKPIT_RANGES,INITIAL_RANGE,nextCockpitRange,type CockpitRange} from '../../range.js';
import {mountPluginHost,pluginHostOf,type PluginReports} from '../../plugin-host.js';
import {newsClock,drawnNews,newsMark,renderedMarks} from '../../news-clock.js';
import {forgetReserveReadings,noteReserveReadings} from '../../reset-evidence.js';
import {mountHoverCards} from '../../hover-card.js';
import {expireSessionActivity,nextSessionActivityDeadline,workingSignature} from '../../session-activity.js';
import {connectTarget,engineEmptyLines,foundTools,type DetectedTool} from '../../first-run-guide.js';

/** Rocket keeps its original delivery contract until retirement. */
export function rocketModel(received:WireCockpitData,now:number) {
 return {received,now,data:expireSessionActivity(received,now)};
}
type DeckModel=ReturnType<typeof rocketModel>;

const element=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,className?:string):HTMLElementTagNameMap[K]=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;if(className)e.className=className;return e;};
/** Controls focusable through their own tabindex that a pointer presses (B1): buttons, radios and sliders. */
export const POINTER_UNFOCUSED='button,a[href],input,select,textarea,[tabindex],[role="button"],[role="radio"],[role="slider"]';
/** B1: how long a page keeps its last local history across replies whose history read was unavailable. */
export const HISTORY_HOLD_MS=10*60*1000;
export function mountCockpit(root:HTMLElement,action:(kind:PageAction,tool?:string)=>void,reportAcked:(ids:string[])=>void=()=>{},reportPins:(ids:string[])=>void=()=>{},reportPlugins:PluginReports={state:()=>{},running:()=>{}}):Omit<CockpitView,'render'> & {render(model:DeckModel):void} {
 let locale:Appearance['locale']='en',disposed=false,active=false,reduceMotion=false;
 let nativeShell:ShellState|null=null;
 // D459 (owner, 2026-11-26): the engine flames are the cockpit's own thrust, not subscription output (the bells'
 // subscription glow is a separate layer). While the host ignites (the launch burn after a key detach or a drag
 // tear-off, a put-back flight, the approach in the catch zone) = full; docked = ember. D468 (owner, 2026-11-26): detached and
 // parked = out (the flame fades away after the burn and stays out; thrust.ts), replacing D459's short flame.
 // The host owns every timing (the page runs no timers); under Reduce Motion it never ignites.
 let ignited=false;
 // data-fade marks an `out` that follows full thrust (the page was showing the burn): only that one fades; a page that opens detached is out at once.
function syncThrust(){const prev=root.dataset.thrust,next=thrustState(ignited,nativeShell?.attached??true);root.dataset.fade=String(next==='out'&&(prev==='full'||root.dataset.fade==='true')&&document.documentElement.dataset.reduceMotion!=='true'&&!matchMedia('(prefers-reduced-motion: reduce)').matches);root.dataset.thrust=next;}
 syncThrust();
 // The fade runs once per full->out transition, and only if motion is allowed at that moment (syncThrust). animationend ends the latch; any change of
 // either motion setting ends it too, so it never outlives a suppressed animation (window shown again, motion restored, a shell re-sync).
 const clearFade=()=>{root.dataset.fade='false';};
 root.addEventListener('animationend',e=>{if((e as AnimationEvent).animationName==='cockpit-flame-out')clearFade();});
 try{const osReduced=window.matchMedia('(prefers-reduced-motion: reduce)');if(osReduced.matches)clearFade();osReduced.addEventListener('change',clearFade);}catch{}
 // CKP-SHELL-50 / MENU-52: the range is the app's. A key or T asks for it and mirrors it at once, as a scope key does; the
 // host's shell echo is the same value, so nothing repaints twice.
 const requestRange=(range:CockpitRange):boolean=>{if(!active||disposed||!nativeShell)return false;action('rangeSelect',range);nativeShell={...nativeShell,range};engineRange?.();return true;};
 let detachEngineHover:(()=>void)|null=null,pageEngine:((step:number)=>boolean)|null=null,memberAt:((n:number)=>string|null)|null=null,engineRange:(()=>void)|null=null,applyScope:((scope:string)=>void)|null=null,refreshEngine:((now?:number)=>void)|null=null,localiseEngine:((value:Appearance['locale'],now:number)=>void)|null=null,quotaFocusIdentity:((element:HTMLElement)=>string|null)|null=null,lastData:WireCockpitData|null=null;
 let heldHistory:{history:NonNullable<WireCockpitData['history']>;at:number}|null=null;
 // Review 11-24 #11: the payload as the host sent it, apart from the drawn one (which may carry held history), and whether
 // the drawn one does. A redraw starts from the received payload so the hold keeps its original time; the hold's end is a
 // page deadline, and passing it repaints the received payload.
 let lastReceived:WireCockpitData|null=null,showingHeld=false,workingSig='';
 const holdEnds=()=>showingHeld&&heldHistory?heldHistory.at+HISTORY_HOLD_MS:null;
 // Any entry that carries a new time (a tick, an appearance update, the page becoming active) ends an expired hold at once, so held history is
 // never redrawn past its end (macrevc-1216-2).
 const expireHold=(now?:number):boolean=>{const hold=holdEnds();if(now===undefined||hold===null||now<hold||!lastReceived)return false;renderData(lastReceived,now);return true;};
  // macrev2-1289-1 (C6, §3.3): a look is the user's: the cockpit coming into view with the item on its page (the first paint
 // while visible), or their own input (paging, the alert list, a hover's click or key). A routine refresh or tick that
 // delivers news while the page is already open is never a look.
 let openLook=true;
 let lastRenderedAt=0,present=false;const minDeadline=(a:number|null,b:number|null)=>a===null?b:b===null?a:Math.min(a,b);const retiredUnstableScopes=new Set<string>();
 let hudSelected:string|null=null;const hudOptions=()=>({scope:nativeShell?.scope??'all',now:lastRenderedAt,selected:hudSelected,closed:nativeShell?.profile==='closed'});
 let selectedRedBelow=effectiveRedBelow(undefined);const redBelow=()=>selectedRedBelow;let selectedYellowBelow=effectiveYellowBelow(undefined,selectedRedBelow);const yellowBelow=()=>selectedYellowBelow;let showUsedPercent=false;const showUsed=()=>showUsedPercent;
 let stripSelected:string|null=null;
 // D667: the session strip is as tall as its lines; the console row (the big screen and the faders) takes the rest of the
 // fixed body, so the hull's plates and gutters keep their places. Called by the strip when its line count changes and on
 // every shell update.
 let laidOut='';
 function applyLayout(lines:number){if(!nativeShell||disposed)return;/* nothing moves before the first shell or while the page is torn down (a style change during pagehide would start loads the CSP refuses) */const layout=cockpitLayout(890,lines||1),key=layout.console+'/'+layout.tapeH;if(key===laidOut)return;laidOut=key;root.style.setProperty('--console-h',layout.console+'px');root.style.setProperty('--console-x',(layout.console-cockpitLayout(890).console)+'px');root.style.setProperty('--tape-h',layout.tapeH+'px');root.style.setProperty('--eng-h',layout.eng+'px');}
 const frame=prototypeFrame(root);const help=mountPrototypeHelp(root,()=>locale,()=>active,()=>nativeShell?.attached??true);const deck=mountPrototypeDeck(root,key=>{if(!active)return false;retiredUnstableScopes.delete(key);action('scopeSelect',key);if(nativeShell)nativeShell={...nativeShell,scope:key};updateScopeHud();applyScope?.(key);return true;},undefined,redBelow,reportPins,()=>{if(!active)return false;action('openSettingsSubscriptions');return true;},range=>{const ok=requestRange(range);if(ok)headerRange.set(range);return ok;},key=>{if(!active)return false;action('refreshMember',key);return true;},()=>nativeShell?.range??INITIAL_RANGE,()=>nativeShell?.refreshing===true,()=>plugins.dismissScreen(),()=>{expireHold(Date.now());},showUsed,yellowBelow);const tape=mountPrototypeTape(root,{knows:ref=>deck.knowsSession(ref),hover(session){deck.highlightSession(session?.sessionRef??null);const key=session?.subscriptionRef??null;for(const el of root.querySelectorAll<HTMLElement>('[data-col]'))el.classList.toggle('xhl',!!key&&el.dataset.col===key);},select(session){if(!active)return;if(stripSelected===session.sessionRef&&deck.sessionSelected(session.sessionRef)){stripSelected=null;deck.clearSession();return;}stripSelected=session.sessionRef;const key=session.subscriptionRef;if(key&&[...root.querySelectorAll<HTMLElement>('.ek[data-sub]')].some(el=>el.dataset.sub===key)){retiredUnstableScopes.delete(key);action('scopeSelect',key);if(nativeShell)nativeShell={...nativeShell,scope:key};updateScopeHud();applyScope?.(key);deck.scope(key);}deck.selectSession(session.sessionRef);},more(){if(active)deck.showWhere();},clear(){if(!active||stripSelected===null)return;const ref=stripSelected;stripSelected=null;if(deck.sessionSelected(ref))deck.clearSession();}},lines=>applyLayout(lines));
 // G3-47: base bells under the engine columns; repainted from the drawn engine table.
 const base=mountPrototypeBase(root,()=>lastData,z=>{
  if(z.state==='plugin')return ht(locale,'plugin.nozzle',{name:z.name??''});
  const member=lastData?cockpitMembers(lastData).find(m=>m.key===z.key):undefined,name=member?(locale==='en'?member.row.name.en:member.row.name.zh):'';
  const what=z.state==='work'?(ht(locale,'host.workingNow'))+(z.rate===null?'':` · ${Math.round(z.rate)} t/s`):z.state==='stale'?(ht(locale,'host.readingIsNotCurrent')):(ht(locale,'host.idle'));
  return name?`${name} · ${what}`:what;});
 const hudCards=mountHoverCards(frame.hud,{owner:'hud',container:()=>root.querySelector<HTMLElement>('#cockpit')??root});
 function updateScopeHud(){if(lastData)paintHud(frame.hud,lastData,locale,hudOptions());}
 // D667 (owner 2026-12-09): the bare digits 1–5 open the big screen's five views (总览 · 订阅 · 模型 · 去向 · 日历), as ⌘1–⌘5
 // do. The subscription keys lost their corner numbers, so D612's digit shortcut moves to ⌥: ⌥1–⌥9 pick a subscription (on
 // another strip page too; the page turns to it) and ⌥0 picks 全部. Text fields keep their keys.
 const scopeShortcut=(event:KeyboardEvent)=>{if(!event.isTrusted||!active||disposed||!nativeShell||nativeShell.forcedClosed||event.ctrlKey||event.metaKey||event.shiftKey||event.repeat)return;const target=event.target;if(target instanceof Element&&(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')))return;
  if(!event.altKey){if(!/^[1-5]$/.test(event.key))return;event.preventDefault();plugins.openScreen(null);deck.openPage(Number(event.key)-1);return;}
  const digit=/^Digit([0-9])$/.exec(event.code)?.[1];if(digit===undefined||nativeShell.profile!=='open')return;const key=digit==='0'?'':memberAt?.(Number(digit));if(key==null||!applyScope)return;const scope=key||'all';event.preventDefault();retiredUnstableScopes.delete(scope);action('scopeSelect',scope);nativeShell={...nativeShell,scope};plugins.openScreen(null);deck.scope(scope);applyScope(scope);updateScopeHud();};
 window.addEventListener('keydown',scopeShortcut);
 // D474 §7.3: ⌘1–⌘5 open the five pages (总览 · 订阅 · 模型 · 去向 · 日历); ⌥← / ⌥→ page the band (the D376 pager). Both ignore
 // text fields; neither fires with Shift or Ctrl, and a key held down does not repeat.
 const pageKeys=(event:KeyboardEvent)=>{if(!event.isTrusted||!active||disposed||!nativeShell||nativeShell.forcedClosed||event.ctrlKey||event.repeat)return;const target=event.target;if(target instanceof Element&&target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))return;
  // D612: ⌘⇧] / ⌘⇧[ turn the strip's page (like Safari's tabs); no wrap.
  if(event.metaKey&&event.shiftKey&&!event.altKey&&(event.code==='BracketRight'||event.code==='BracketLeft')){if(pageEngine?.(event.code==='BracketRight'?1:-1))event.preventDefault();return;}
  if(event.shiftKey)return;
  if(event.metaKey&&!event.altKey&&/^[1-5]$/.test(event.key)){event.preventDefault();deck.openPage(Number(event.key)-1);return;}
  if(event.altKey&&!event.metaKey&&(event.key==='ArrowLeft'||event.key==='ArrowRight')&&pageEngine?.(event.key==='ArrowRight'?1:-1))event.preventDefault();};
 window.addEventListener('keydown',pageKeys);
 // T cycles the time range; D667: [ and ] step it down and up (今天 · 7天 · 30天, no wrap). The strip's keys show it at once.
 const rangeShortcut=(event:KeyboardEvent)=>{if(!event.isTrusted||!active||disposed||!nativeShell||event.altKey||event.ctrlKey||event.metaKey||event.repeat)return;const key=event.key.toLowerCase(),step=event.shiftKey?0:key==='['?-1:key===']'?1:0;if(key!=='t'&&!step)return;if(key==='t'&&event.shiftKey)return;const target=event.target;if(target instanceof Element&&(target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')))return;const now=nativeShell.range??INITIAL_RANGE,at=COCKPIT_RANGES.indexOf(now),next=step?COCKPIT_RANGES[Math.max(0,Math.min(COCKPIT_RANGES.length-1,at+step))]!:nextCockpitRange(now);event.preventDefault();if(next===now)return;if(requestRange(next)){deck.range(next);headerRange.set(next);}};
 window.addEventListener('keydown',rangeShortcut);
 const caution=root.querySelector<HTMLButtonElement>('[data-caution]')!;const cautions=createCautionMemory(reportAcked);const motionQuery=matchMedia('(prefers-reduced-motion: reduce)');const finishCaution=(e:AnimationEvent)=>{if(e.animationName==='cockpit-caution-blink')caution.classList.remove('flash');};const syncReduced=()=>document.body.classList.toggle('reduced',reduceMotion||motionQuery.matches);/* body.reduced is the carried prototype CSS's Reduce Motion switch: app setting or OS preference. */const motionChanged=()=>{syncReduced();if(motionQuery.matches){caution.classList.remove('flash');stop();}};caution.addEventListener('animationend',finishCaution);motionQuery.addEventListener('change',motionChanged);
 function syncCaution(data:WireCockpitData,now:number){const items=cautionItems(data,now,redBelow(),yellowBelow());lampTip(items);const fresh=cautions.update(items,readWindows(data,now),active&&nativeShell?.profile==='open'&&!reduceMotion&&!motionQuery.matches);paintLamp();if(!items.some(lights))caution.classList.remove('flash');else if(fresh&&active&&nativeShell?.profile==='open'&&!reduceMotion&&!motionQuery.matches){caution.classList.remove('flash');void caution.offsetWidth;caution.classList.add('flash');}}
 // D667 (owner 2026-12-09): the ALERT lamp is dark unless there are unread alerts; then it is the amber lamp art with the
 // count. It is never red. Pressing it opens the list on the big screen; pressing it again closes the list and reads them,
 // and the lamp stays dark until a new caution arrives.
 function paintLamp(){const n=cautions.unread();caution.classList.toggle('lit',n>0);caution.classList.toggle('amber',n>0);caution.classList.remove('red');let count=caution.querySelector<HTMLElement>('.lamp-n');
  if(n>0){if(!count){count=document.createElement('b');count.className='lamp-n';count.setAttribute('aria-hidden','true');caution.append(count);}count.textContent=n>9?'9+':String(n);}else count?.remove();
  caution.setAttribute('aria-label',n>0?ht(locale,'host.alertUnread',{n}):ht(locale,'host.alertInactive'));}
 // D474 §7.1: the lamp's tooltip is the worst quota condition's long sentence, then how to open the list and its count
 // (amber and red, the reserve included); no count in the first line. Unlit: no tooltip.
 function lampTip(items:readonly CautionItem[]){const worst=items.find(lights),n=items.filter(counted).length;
  if(!worst){caution.removeAttribute('title');return;}caution.title=`${locale==='en'?worst.text.en:worst.text.zh}\n${ht(locale,'host.lampHint',{n})}`;}
 caution.onclick=e=>{if(!e.isTrusted||!active)return;caution.classList.remove('flash');if(e.detail>0)caution.blur();/* b8-owner-35: a pointer press leaves no focus (and no gold ring) on the lamp; Enter/Space (detail 0) keeps it */const uncovered=plugins.dismissScreen();if(uncovered&&deck.alertsOpen())return;if(deck.alertsOpen()){cautions.acknowledge();deck.showAlerts();paintLamp();}else deck.showAlerts(cautions.peek());};
 const head=root.querySelector<HTMLElement>('.ck-head')!;head.style.pointerEvents='auto';
 const shutter=root.querySelector<HTMLButtonElement>('[data-shutter]')!;
 const requestShutter=(closed:boolean)=>{if(active&&nativeShell&&!nativeShell.forcedClosed&&(nativeShell.profile==='closed')!==closed)action('shutterToggle');};
 // WP-10: a click toggles. A press that travels past 4 px at any moment is a drag and never toggles, even when it ends
// back on the switch; a cancelled press is a drag too. The latch is set from window-level moves so travel outside the switch counts.
let shutterGesture:{x:number;y:number;dragged:boolean}|null=null,shutterLatched=false;
const shutterMove=(e:PointerEvent)=>{if(shutterGesture&&Math.hypot(e.clientX-shutterGesture.x,e.clientY-shutterGesture.y)>4)shutterGesture.dragged=true;};
const shutterEnd=(e:PointerEvent)=>{shutterMove(e);if(shutterGesture){shutterLatched=shutterGesture.dragged||e.type==='pointercancel';shutterGesture=null;}window.removeEventListener('pointermove',shutterMove);window.removeEventListener('pointerup',shutterEnd);window.removeEventListener('pointercancel',shutterEnd);};
shutter.onpointerdown=e=>{shutterLatched=false;shutterGesture={x:e.clientX,y:e.clientY,dragged:false};window.addEventListener('pointermove',shutterMove);window.addEventListener('pointerup',shutterEnd);window.addEventListener('pointercancel',shutterEnd);};
shutter.onclick=e=>{const latched=e.detail>0&&shutterLatched;shutterLatched=false;if(!e.isTrusted||latched)return;requestShutter(nativeShell?.profile!=='closed');};
shutter.onkeydown=e=>{const target=e.key==='ArrowRight'||e.key==='End'?true:e.key==='ArrowLeft'||e.key==='Home'?false:null;if(target!==null&&e.isTrusted){e.preventDefault();requestShutter(target);}};
 // WP-10: the header date keys. Until the app-owned range (WP-09) lands the keys only show the request locally.
 const headerRange=mountHeaderRange(root,range=>{if(requestRange(range))deck.range(range);else headerRange.set(nativeShell?.range??INITIAL_RANGE);},INITIAL_RANGE);
 const attach=root.querySelector<HTMLButtonElement>('[data-detach]')!,close=root.querySelector<HTMLButtonElement>('[data-close]')!;
 const noMenu=(e:Event)=>e.preventDefault();document.addEventListener('contextmenu',noMenu);
 // Owner badcase 11-21 (B1): a pressed control (the date keys' roving radio, the fader scale and travel, the record
 // lines, and any native button such as the session tape's linked lines and its "more sessions" key, ghglm-1135-1)
 // takes macOS WebKit focus from a mouse press, and the next key press (Esc, Space, T) then
 // matches :focus-visible and drew the keyboard ring around a control the user only clicked. A pointer press marks the
 // control (data-pointer-focus) and its ring stays off while it keeps that focus; it still takes focus, so the arrow
 // keys work after a click, and the first keyboard move to another control (Tab, an arrow) shows that one's ring.
 // Only a control that takes focus from that press is marked: WebKit does not focus a plain button on a click, and a
 // mark left on it would hide the ring of a later Tab to it.
 let pressed:HTMLElement|null=null;
 const pointerKeepsFocus=(e:MouseEvent)=>{pressed=null;if(!e.isTrusted||!(e.target instanceof Element))return;const c=e.target.closest(POINTER_UNFOCUSED);if(c instanceof HTMLElement&&root.contains(c)){pressed=c;if(document.activeElement===c)c.dataset.pointerFocus='';}};
 const pointerFocusStarts=(e:FocusEvent)=>{if(pressed&&e.target===pressed)pressed.dataset.pointerFocus='';};
 const pointerPressEnds=()=>{pressed=null;};
 // G3-153: a blur because the whole window stopped being key (the page is no longer the focused document) is not the user
 // leaving the control: macOS refocuses it on reactivation and WebKit treats that as keyboard focus, so the mark stays.
 const pointerFocusEnds=(e:FocusEvent)=>{if(!(e.target instanceof HTMLElement))return;if(e.relatedTarget===null&&!document.hasFocus())return;delete e.target.dataset.pointerFocus;};
 // G3-165 (owner test build 3): the gold ring on the "7d" key showed on the first and later opens although nothing was
 // pressed: the window reactivation or open refocuses the page's tab stop programmatically and WebKit matches
 // :focus-visible for a focus that follows no pointer press. So the ring follows input modality, not WebKit's guess:
 // root[data-kbd-nav] is set by a trusted navigation key (Tab, arrows, Home/End, Space, Enter) and cleared by any pointer
 // press and by window or page activation, so a programmatic focus never draws a ring. CSS draws rings only under it.
 const NAV_KEYS=new Set(['Tab','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End',' ','Enter']);
 const kbdNavOn=(e:KeyboardEvent)=>{if(e.isTrusted&&NAV_KEYS.has(e.key)&&!e.metaKey&&!e.ctrlKey&&!e.altKey)root.setAttribute('data-kbd-nav','');};
 const kbdNavOff=()=>root.removeAttribute('data-kbd-nav');
 root.addEventListener('keydown',kbdNavOn,true);root.addEventListener('pointerdown',kbdNavOff,true);root.addEventListener('mousedown',kbdNavOff,true);
 window.addEventListener('focus',kbdNavOff);window.addEventListener('blur',kbdNavOff);document.addEventListener('visibilitychange',kbdNavOff);
 root.addEventListener('mousedown',pointerKeepsFocus,true);root.addEventListener('focusin',pointerFocusStarts,true);
 window.addEventListener('mouseup',pointerPressEnds,true);root.addEventListener('focusout',pointerFocusEnds,true);
 frame.settings.classList.add('s6-strip-key');attach.classList.add('s6-strip-key');close.classList.add('s6-strip-key');
 const cap=element('section',undefined,'s6-closed-cap');cap.hidden=true;
 cap.style.pointerEvents='auto';cap.style.gridRow='1';cap.style.gridColumn='1';cap.style.alignSelf='end';cap.style.padding='12px';cap.style.background='var(--port-bg)';cap.style.borderRadius='8px';
 const reason=element('span');reason.id='s6-closed-reason';reason.setAttribute('role','status');cap.append(reason);root.append(cap);
 attach.onclick=e=>{if(e.isTrusted&&nativeShell)action(nativeShell.attached?'detach':'putBack');};
 close.onclick=e=>{if(e.isTrusted)action('close');};
 // WP-22 (macrevb-1062-3): the porthole marks the selected model's rocket by its published name (the still's one key).
 const markPorthole=(id:string|null)=>{const name=id===null?null:lastData?.details?.publishedModels?.find(m=>m.id===id)?.name??null;root.dispatchEvent(new CustomEvent('model-select',{detail:name}));};
 root.addEventListener('porthole-models',()=>{if(!active)return;plugins.openScreen(null);deck.showModels();});
 const unwireHud=wireHud(frame.hud,id=>{plugins.openScreen(null);hudSelected=id;markPorthole(id);deck.showTune(id);if(lastData)paintHud(frame.hud,lastData,locale,hudOptions());});
 let showProjectNames=true;
 // D667: the strip's line count sizes the console row before the big screen measures and draws (no second, size-driven
 // redraw that would replace what the pointer is on); the strip still paints after the deck, whose sessions it links to.
 const paintRecords=(data:WireCockpitData,at:number)=>{const shown=showProjectNames?data:withoutProjectNames(data);applyLayout(tapeLinesFor(shown));deck.render(shown,at);tape.render(shown,showProjectNames,at);};
 function shellControls(){
  // D532 option B: a small blue lamp on the gear while an app update waits; the ALERT lamp keeps meaning alerts only.
  const update=nativeShell?.updateAvailable===true;frame.settings.toggleAttribute('data-update',update);frame.settings.setAttribute('aria-label',ht(locale,update?'host.settingsUpdateAria':'host.settingsAria'));
  const zh=locale==='zh-CN', closed=nativeShell?.profile==='closed', forced=!!nativeShell?.forcedClosed;
  const alert=root.querySelector<HTMLElement>('.s6-alert')!;alert.setAttribute('aria-label',alert.classList.contains('lit')?ht(locale,'host.alertUnread',{n:cautions.unread()}):(ht(locale,'host.alertInactive')));
  attach.setAttribute('aria-pressed',String(!nativeShell?.attached));attach.setAttribute('aria-label',nativeShell?.attached?(ht(locale,'host.detachAria')):(ht(locale,'host.attach')));close.setAttribute('aria-label',ht(locale,'host.closeAria'));
  reason.textContent=forced?(ht(locale,'host.forcedClosedReason')):'';
  shutter.setAttribute('aria-label',ht(locale,'host.shutterAria'));shutter.setAttribute('aria-pressed',String(closed));shutter.setAttribute('aria-describedby',reason.id);shutter.title=reason.textContent||ht(locale,closed?'host.portholeOpen':'host.portholeClose');shutter.disabled=!active||!nativeShell||forced;
  attach.hidden=!nativeShell;close.hidden=!nativeShell;
  attach.disabled=!active||!nativeShell;close.disabled=!active||!nativeShell;
  shutterLayout(closed);
  if(closed){stop();caution.classList.remove('flash');}
 }
 function drawShell(closed:boolean){
  cap.hidden=!closed;cap.style.display=closed?'block':'none';
  root.querySelector<HTMLElement>('.ck-portrow')!.style.visibility=closed?'hidden':'';
  root.dataset.shell=closed?'closed':'open';root.style.setProperty('--body-h',(closed?691:905)+'px');
 }
 // G3-108 (owner, build 14e): the porthole itself closes and opens; the body never moves on the page (the closed root
 // stands on the open root's floor, cockpit.css), so the native window's own motion is the only one the body makes.
 // Closing, the glass slides down into the hull top (cockpit.css `cockpit-shutter`, 250 ms) and then
 // the slab is drawn; opening, the open shell is drawn at once and the glass rises out of the hull top. The native side uses the same 250 ms. Reduce Motion, a
 // hidden page and the first shell draw at once (CKP-MOT-03). The page keeps no timers (bundle.test.mjs): the motion
 // ends on the animation's own finish. That is its `finished` promise, settled with the animation itself, not the
 // animationend event, which waits for a later rendering update (macrev2-923-1: a loaded runner left it undelivered).
 // A cancelled run (the class removed, a newer motion) settles too, unless a newer motion has started since.
 const portrow=root.querySelector<HTMLElement>('.ck-portrow')!;
 let shutterRun:Animation|null=null;
 const shutterEnded=(run:Animation)=>{if(run===shutterRun){shutterRun=null;finishShutter();}};
 function shutterLayout(closed:boolean){
  const want=closed?'closed':'open',motion=root.dataset.shell!==undefined&&active&&!reduceMotion&&!motionQuery.matches;
  if(closed&&root.dataset.shutterMotion==='closing')return;
  // The opening twin (macrev2-923-1): a shell refresh in the 250 ms must not drop the motion and snap the glass open.
  if(!closed&&root.dataset.shutterMotion==='opening')return;
  delete root.dataset.shutterMotion;
  if(root.dataset.shell===want||!motion){drawShell(closed);return;}
  root.dataset.shutterMotion=closed?'closing':'opening';
  // Closing, the page shows the open layout under data-shell="closing", so every open-only motion (porthole flicker,
  // caution blink, cursors, mouth shimmer: [data-shell="open"]) stops at once, as for a closed page.
  if(closed)root.dataset.shell='closing';else drawShell(false);
  // No motion drawn (the stylesheet's own Reduce Motion rule): settle at once.
  const run=portrow.getAnimations().find(a=>(a as CSSAnimation).animationName==='cockpit-shutter');
  shutterRun=run??null;
  if(!run){finishShutter();return;}
  run.finished.then(()=>shutterEnded(run),()=>shutterEnded(run));
 }
 // The motion's end, or a hidden page cutting it short (MOT-2.3-08: a hidden page runs no animation).
 function finishShutter(){
  shutterRun=null;
  if(root.dataset.shutterMotion===undefined)return;
  delete root.dataset.shutterMotion;drawShell(nativeShell?.profile==='closed');
 }
 function localise(now?:number){
  document.documentElement.lang=locale;deck.locale(locale,now);tape.locale(locale);
  for(const e of root.querySelectorAll<HTMLElement>('[data-en][data-zh]')){e.textContent=locale==='en'?e.dataset.en!:e.dataset.zh!;if(e.tagName==='BUTTON')e.setAttribute('aria-label',e.textContent);else if(e.classList.contains('ek-name'))e.parentElement?.setAttribute('aria-label',e.textContent);}
  shellControls();help.refresh();
 }
 const bilingual=(e:HTMLElement,en:string,zh:string)=>{e.dataset.en=en;e.dataset.zh=zh;return e;};
 // b8-owner-55: the host's detection list (`detected`); the empty quota table and the MFD guide name what it found.
 let detection:readonly DetectedTool[]=[],detectionIdle=false;
 // The same destination as the Overview's key, as a text link. With accounts read but none shown here (every subscription
 // unticked for the widget), the link opens Settings › Subscriptions as before (CKP-SHELL-39).
 const emptyLines=()=>{const en=engineEmptyLines((k,v)=>ht('en',k,v),detection),zh=engineEmptyLines((k,v)=>ht('zh-CN',k,v),detection),now=locale==='en'?en:zh;
  const accounts=!!lastData?.projection.rows.some(r=>r.accounts.length>0),target=(l:string)=>connectTarget((k,v)=>ht(l,k,v),detection);
  const link=accounts?bilingual(element('button',ht(locale,'host.emptyOpen'),'ec-empty-link'),ht('en','host.emptyOpen'),ht('zh-CN','host.emptyOpen')):bilingual(element('button',target(locale).label,'ec-empty-link'),target('en').label,target('zh-CN').label);
  (link as HTMLButtonElement).type='button';link.onclick=e=>{if(!e.isTrusted)return;if(accounts)action('openSettingsSubscriptions');else action('openSettingsRow',connectTarget((k,v)=>ht(locale,k,v),detection).key);};
  return [bilingual(element('p',now.title,'ec-empty ec-empty-title'),en.title,zh.title),bilingual(element('p',now.text,'ec-empty-sub'),en.text,zh.text),link];};
 frame.settings.onclick=e=>{if(e.isTrusted)action(nativeShell?.updateAvailable===true?'openSettingsUpdate':'openSettings');};
 // A website link never navigates the page: native opens the typed page it names, on a real press only.
 root.addEventListener('click',e=>{const link=(e.target as Element).closest?.<HTMLAnchorElement>('a.website-link');if(!link)return;e.preventDefault();const target=websiteAction(link.href);if(e.isTrusted&&target)action('openWebsite',target);});
 const stop=()=>frame.lamp.classList.remove('state-pulse');
 const displayedState=()=>{
  // The engine's hover facts and their mirrored accessible label include relative reading ages.
  // A change in that description alone should leave the lamp idle.
  const engine=frame.engine.innerHTML.replace(/ data-hc-facts="[^"]*" data-hc-basis="[^"]*" aria-label="[^"]*"/g,'');
  return [engine,frame.hud.innerHTML,frame.mfd.innerHTML].join('\0');
 };
 const pulse=()=>{stop();if(!active||nativeShell?.profile==='closed'||reduceMotion||matchMedia('(prefers-reduced-motion: reduce)').matches)return;void frame.lamp.offsetWidth;frame.lamp.classList.add('state-pulse');};
 // Plugin columns (D121/D124, D293): one host per page; the engine table lays its columns out through it.
 const plugins=mountPluginHost(root,reportPlugins);
 // D387: the plugin screen and the deck's pages are views of one panel; each tells the other when it takes the panel.
 deck.bindScreen(()=>{plugins.openScreen(null);});plugins.onScreen(screen=>deck.screen(screen));
 // S18 (sampling 11-21, ADR 0005): the engine's floating tooltip is appended outside the table (the document body when
 // the page root is #cockpit itself); it goes with the table, synchronously, so no private text outlives a clear or a re-render.
 // A clear, a consent change or an empty delivery takes every floating card away: the quota hint, the shared hover cards and the strip card carry subscription names (privacy contract).
 const dropEngineTips=()=>{for(const tip of root.ownerDocument.querySelectorAll('.eng-hint'))tip.remove();};
 // G3-201 (macrevb-1205-1, -4): the grace for the waiting/cleared line counts from the moment the page is actually shown. The page
 // owns no timers (bundle audit), so the grace is a CSS animation delay that this attribute restarts: it is removed while hidden
 // and set again, after a style flush, on every show and every new waiting/cleared line.
 let pageShown=false;
 const stopWait=()=>{delete root.dataset.waitShown;};
 // The grace restarts on every show and every new waiting/cleared line (so a clear then a quick display paints no line); the cleared
 // line reports readings the user was looking at ('now'), so it goes straight to the line, no animation.
 const armWait=(now=false)=>{stopWait();if(pageShown&&root.dataset.engineWait){void root.offsetWidth;root.dataset.waitShown=now?'now':'true';}};
 // b8-owner-63 (D516 notice level): while the engine is slow to answer (the host's shell `busy`), the waiting line says so
 // calmly instead of an alert; the host retries on its own. Only the waiting line changes; a cleared or empty screen keeps its words.
 const waitLineKey=(key:'waiting'|'cleared'|'empty'):string=>key==='waiting'&&nativeShell?.busy===true?'waitingBusy':key;
 const syncWaitLine=()=>{if(root.dataset.engineWait!=='waiting')return;const line=frame.engine.querySelector<HTMLElement>('.ec-empty');if(!line)return;const k=waitLineKey('waiting');line.textContent=ht(locale,'host.'+k);bilingual(line,ht('en','host.'+k),ht('zh-CN','host.'+k));};
 const dropFloatingCards=()=>{dropEngineTips();for(const tip of root.ownerDocument.querySelectorAll('.hc-card,.ec-next'))tip.remove();};
 const waitLine=(key:'waiting'|'cleared'|'empty')=>{const k=waitLineKey(key);return bilingual(element('p',ht(locale,'host.'+k),'ec-empty'),ht('en','host.'+k),ht('zh-CN','host.'+k));};
 const setEmpty=(key:'waiting'|'cleared'|'empty',keepDeck=false)=>{detachEngineHover?.();detachEngineHover=null;dropFloatingCards();caution.removeAttribute('title');/* the lamp's tooltip names a subscription, its quota and reset */root.dataset.engineEmpty=String(key==='empty');root.dataset.engineWait=key==='empty'?'':key;armWait(key==='cleared');headerRange.dim(key==='empty');plugins.bindEngine(null);plugins.clearPlacement();plugins.display(null,lastRenderedAt);base.clear();frame.hud.replaceChildren();frame.hud.hidden=true;hudSelected=null;markPorthole(null);caution.classList.remove('flash');refreshEngine=null;localiseEngine=null;quotaFocusIdentity=null;const alert=root.querySelector<HTMLElement>('.s6-alert')!;alert.classList.remove('lit','red','amber');alert.querySelector('.lamp-n')?.remove();alert.setAttribute('aria-label',ht(locale,'host.alertInactive'));applyScope=null;engineRange=null;const lineKey=waitLineKey(key);const line=bilingual(element('p',ht(locale,'host.'+lineKey),'ec-empty'),ht('en','host.'+lineKey),ht('zh-CN','host.'+lineKey));
  // CKP-SHELL-39, b8-owner-55 (D549): with no subscription read yet the quota table says so in two lines, naming a detected
  // tool when the host found one. The one way in is the Overview's key (and a text link on the other pages), not a button here.
  if(key==='empty'){const box=element('div',undefined,'ec-empty-box');box.dataset.detected=String(foundTools(detection).length);box.append(...emptyLines());frame.engine.replaceChildren(box);}
  else frame.engine.replaceChildren(line);frame.hud.replaceChildren();if(!keepDeck){deck.clear(key==='empty');tape.clear();}};
 function nextDeadline(data:WireCockpitData,now:number):number|null {
  let next=nextSessionActivityDeadline(data,now);
  for(const row of data.projection.rows)for(const account of row.accounts)if(account.valueState==='current')for(const w of account.windows){
   if(!w.current||w.remainingPercent===null||w.validUntil===null)continue;
   const at=Date.parse(w.validUntil);if(Number.isFinite(at)&&at>now)next=Math.min(next,at);
  }
  for(const event of data.details?.resetEvents??[]){const at=Date.parse(event.expiresAt);if(Number.isFinite(at)&&at>now)next=Math.min(next,at);}
  // A run-out stops being a forecast when it passes; the amber lamp, row and cell must clear then, with no new reading.
  for(const forecast of data.details?.forecasts??[]){const at=forecast.runsOutAt?Date.parse(forecast.runsOutAt):NaN;if(Number.isFinite(at)&&at>now)next=Math.min(next,at);}
  // D277 (CKP-STRIP-16): the session strip's elapsed time and "6m ago" are "now"; while it lists a session, the next
  // whole minute is a deadline so they move without a new reading.
  const details=data.details;if(details?.sessionCoverage==='local-last-seen'&&details.sessions.some(s=>s.state==='running'||s.state==='idle'))next=Math.min(next,(Math.floor(now/60000)+1)*60000);
  return Number.isFinite(next)?next:null;
 }
 function preserveFocus(update:()=>void,replacing=false){
  const focused=document.activeElement instanceof HTMLElement?document.activeElement:null;
  const pointerFocused=focused?.hasAttribute('data-pointer-focus')===true;
  const restore=(target:HTMLElement)=>{if(pointerFocused)target.dataset.pointerFocus='';target.focus({preventScroll:true});if(document.activeElement!==target)delete target.dataset.pointerFocus;};
  const area=focused&&(frame.engine.contains(focused)?frame.engine:frame.mfd.contains(focused)?frame.mfd:null);
  const quota=focused?.classList.contains('qcell')?focused:null;const quotaColumn=quota?.closest<HTMLElement>('.ec[data-col]');
  const memberKey=quotaColumn?.dataset.col??focused?.dataset.focusMember??(focused?.dataset.scope||undefined);
  const previousMember=memberKey&&lastData?cockpitMembers(lastData).find(m=>m.key===memberKey):undefined;
  const verified=(m:typeof previousMember,d:WireCockpitData|null)=>!!m?.account.subscriptionRef&&m.account.subscriptionRef===m.key&&!!d?.subscriptions.some(s=>s.subscriptionRef===m.key);
  const quotaIdentity=quota?quotaFocusIdentity?.(quota)??null:null;const previousData=lastData;
  let path:number[]|null=null;const keys=['data-al-id','data-focus-member','data-scope','data-page','data-mfd','data-opt','data-row','data-col','data-bpage','data-add-subscription','aria-label'];
  const key=focused&&area?keys.find(k=>focused.hasAttribute(k)):undefined;
  const keyValue=key&&focused?focused.getAttribute(key):null;
  const priorPage=key==='data-add-subscription'?frame.engine.querySelector('[data-page][aria-current="true"]')?.getAttribute('data-page')??null:null;
  if(focused&&area){path=[];for(let n:Element|null=focused;n&&n!==area;n=n.parentElement)path.unshift(Array.prototype.indexOf.call(n.parentElement?.children,n));}
  update();
  if(!focused||!area||focused.isConnected||!active||document.hidden)return;
  const current=document.activeElement;if(current&&current!==document.body&&current!==document.documentElement&&current!==focused)return;
  if(key==='data-add-subscription'&&priorPage!==(frame.engine.querySelector('[data-page][aria-current="true"]')?.getAttribute('data-page')??null))return;
  // CKP-MFD-56: an alert row names its subscription; a fallback identity (row#route#position) can be reassigned by a new
  // snapshot, so across a replacement the focus is kept only for a verified subscription present in both snapshots.
  if(key==='data-al-id'&&replacing){const alertMember=focused.dataset.alMember??'',has=(d:WireCockpitData|null)=>!!d?.subscriptions.some(s=>s.subscriptionRef===alertMember);if(!alertMember||!has(previousData)||!has(lastData))return;}
  if(memberKey&&!previousMember)return;
  if(memberKey&&previousMember){
   const member=lastData?cockpitMembers(lastData).find(m=>m.key===memberKey):undefined;
   if(!member||member.row.id!==previousMember.row.id||replacing&&(!verified(previousMember,previousData)||!verified(member,lastData)))return;
   if(quota){
    if(!quotaIdentity)return;
    const columns=[...frame.engine.querySelectorAll<HTMLElement>('.ec[data-col]')].filter(e=>e.dataset.col===memberKey);
    const cells=columns.flatMap(e=>[...e.querySelectorAll<HTMLElement>('.qcell[data-row]')]).filter(e=>e.dataset.row===quota.dataset.row&&quotaFocusIdentity?.(e)===quotaIdentity);
    if(cells.length===1)restore(cells[0]!);return;
   }
  }
  let target:HTMLElement|null=null;
  if(key&&key!=='data-add-subscription'&&keyValue!==null){const matches=[...area.querySelectorAll<HTMLElement>(focused.tagName)].filter(e=>e.getAttribute(key)===keyValue);if(matches.length===1)target=matches[0];}
  // CKP-MFD-56: an alert row is found by its identity only; a refresh that re-sorts the list must never hand its focus to another subscription's row.
  if(!target&&path&&key!=='data-al-id'){let e:Element|null=area;for(const i of path)e=e?.children.item(i)??null;if(e instanceof HTMLElement&&e.tagName===focused.tagName&&(key?e.getAttribute(key)===keyValue:e.className===focused.className))target=e;}
  if(target)restore(target);
 }
 // D466 (macrevb-1290-1): the news clock records a look only for news whose mark is rendered on screen in this paint (a key
 // dot on the shown page, a reserve +1, an alert line inside the overview budget or the open alert list). Called after
 // every render and tick, and after the user's own clicks and keys (paging, the alert list), which repaint in place.
 function noteNews(now:number,looked:boolean):boolean{
  if(!lastData||disposed)return false;const marks=renderedMarks(root);
  const recorded=newsClock.observe(drawnNews(lastData,now).filter(e=>marks.has(newsMark(e))),now,present,looked&&present);
  if(present)openLook=false;
  return recorded;
 }
 const noteAfterInput=()=>{if(noteNews(Math.max(lastRenderedAt,Date.now()),true))root.dispatchEvent(new CustomEvent('cockpit-deadline'));};
 root.addEventListener('click',noteAfterInput);window.addEventListener('keyup',noteAfterInput);
 function refreshDeadlines(now:number){
  if(!lastData||disposed)return;
  if(expireSessionActivity(lastData,now)!==lastData||workingSignature(lastData,now)!==workingSig){renderData(lastReceived??lastData,now);return;}
  lastRenderedAt=now;preserveFocus(()=>{refreshEngine?.(now);deck.refresh(now);tape.refresh(now);syncCaution(lastData!,now);plugins.tick(now);});noteNews(now,openLook);}
 // Recovery contract: a render is transactional. If it throws, the last rendered data is painted again (or the page
 // returns to its waiting state when there was none) and the error goes back to the bridge, which refuses the display
 // and keeps the page. Whether that repaint succeeds or fails, the whole cockpit view is
 // put back as it was before the render: every element under the root gets its own child nodes, attributes, handler
 // properties and form values back, so the engine, HUD, MFD, records and lamp keep their committed nodes and controls;
 // the view's own state (engine closures, shell scope, last data) is restored with them. Nothing is repainted afterwards, so
 // a failure that persists cannot erase the view again. lastData never points at data that did not render.
 let restoring=false;
 const HANDLERS=['onclick','onchange','oninput','onkeydown','onlostpointercapture','onpointercancel','onpointerdown','onpointerleave','onpointermove','onpointerover','onpointerup'] as const;
 type Handlers=Partial<Record<typeof HANDLERS[number],unknown>>;
 function snapshot(){
  const elements=[root,...root.querySelectorAll<HTMLElement>('*')].map(element=>{
   const handlers:Handlers={};for(const key of HANDLERS){const value=(element as unknown as Record<string,unknown>)[key];if(value)handlers[key]=value;}
   const form=element instanceof HTMLInputElement?{value:element.value,checked:element.checked}:null;
   return {element,children:[...element.childNodes],attributes:[...element.attributes].map(a=>[a.name,a.value] as const),handlers,form};
  });
  const saved={applyScope,refreshEngine,localiseEngine,quotaFocusIdentity,nativeShell,lastData,lastRenderedAt};
  // The deck, tape and lamp keep render state of their own (glm-990-1): it is put back with the view.
  const modules=[deck.checkpoint(),tape.checkpoint(),cautions.checkpoint()];
  return ()=>{
   for(const {element,children,attributes,handlers,form} of elements){
    element.replaceChildren(...children);
    for(const name of element.getAttributeNames())if(!attributes.some(([kept])=>kept===name))element.removeAttribute(name);
    for(const [name,value] of attributes)if(element.getAttribute(name)!==value)element.setAttribute(name,value);
    for(const key of HANDLERS)(element as unknown as Record<string,unknown>)[key]=handlers[key]??null;
    if(form&&element instanceof HTMLInputElement){element.value=form.value;element.checked=form.checked;}
   }
   ({applyScope,refreshEngine,localiseEngine,quotaFocusIdentity,nativeShell,lastData,lastRenderedAt}=saved);
   for(const restore of modules)restore();
  };
 }
 function renderData(data:WireCockpitData,now:number){renderModel(rocketModel(data,now));}
 function renderModel({data,received,now}:DeckModel){
  // Owner badcase 11-21 (B1): within one page context (a consent or store change arrives as `clear` first and drops
  // lastData), a reply whose history the engine could not read this time ("unavailable" right after "local-history") is
  // a loading state, not "no usage record yet". The last local history stays for up to HISTORY_HOLD_MS; "recording-off"
  // and a newer local history always replace it.
  const held=heldHistory&&received.history?.coverage==='unavailable'&&now-heldHistory.at>=0&&now-heldHistory.at<HISTORY_HOLD_MS?heldHistory:null;
  const nextHeld=received.history?.coverage==='local-history'?{history:received.history,at:now}:held;
  if(held)data={...data,history:held.history};
  const previous=lastData,previousAt=lastRenderedAt,restore=snapshot(),restoreDeck=deck.checkpoint();
  try{renderInto(data,now);workingSig=workingSignature(data,now);heldHistory=nextHeld;lastReceived=received;showingHeld=!!held;}
  catch(error){
   if(!restoring&&!disposed){
    restoring=true;
    try{restoreDeck(); /* the refused data was already the deck's (and its held efforts'): put the committed deck back before repainting the previous data (macrevb-1052-3) */if(previous)renderInto(previous,previousAt);else{lastData=null;frame.engine.replaceChildren();setEmpty('waiting');}}
    catch{/* The committed snapshot also covers a failed repaint. */}
    finally{restore();restoring=false;}
   }
   throw error;
  }
 }
 function renderInto(data:WireCockpitData,now:number){
  preserveFocus(()=>{
   const previousData=lastData;lastData=data;lastRenderedAt=now;noteReserveReadings(data,now);
   if(disposed)throw Error('closed');const before=displayedState();const priorPage=Number(frame.engine.querySelector('[data-page][aria-current="true"]')?.getAttribute('data-page')??NaN);const priorButton=frame.engine.querySelector<HTMLButtonElement>('.ek[aria-pressed="true"]');const selectedScope=nativeShell?.scope??priorButton?.dataset.scope??'all';const unstable=(previousData?cockpitMembers(previousData):[]).some(m=>m.key===selectedScope&&m.unstable)||cockpitMembers(data).some(m=>m.key===selectedScope&&m.unstable);const priorScope=unstable?'':selectedScope==='all'?'':selectedScope;if(unstable){retiredUnstableScopes.add(selectedScope);if(nativeShell)nativeShell={...nativeShell,scope:'all'};}detachEngineHover?.();detachEngineHover=null;applyScope=null;engineRange=null;pluginHostOf(root)?.hold();dropEngineTips();frame.engine.replaceChildren();
   const engine=renderPrototypeEngine(data,locale,root,priorScope,key=>{if(!active)return false;retiredUnstableScopes.delete(key);action('scopeSelect',key);if(nativeShell)nativeShell={...nativeShell,scope:key};updateScopeHud();deck.scope(key);return true;},()=>{if(!active)return false;action('openSettingsSubscriptions');return true;},priorPage,lastRenderedAt,redBelow,showUsed,key=>{if(!active)return false;action('refreshMember',key);return true;},()=>nativeShell?.range??INITIAL_RANGE,yellowBelow);
   // No widget subscription yet (every row still lacks a dock surface): the engine says so, but admitted sessions and
   // the publication's faders stay visible (post-merge sample 11-11, #847 finding 1).
   if(!engine){
    // A routine refresh must not reset an open alert list: when the deck still has something to show (details, or list-only
    // alerts) it is kept and repainted from the new data; only a projection with nothing left clears it.
    const keep=!!data.details||cautionItems(data,now,redBelow(),yellowBelow()).length>0;
    setEmpty('empty',keep);if(keep){deck.scope('all');paintRecords(data,lastRenderedAt);}return;}root.dataset.engineEmpty='false';root.dataset.engineWait='';stopWait();headerRange.dim(false);frame.engine.append(engine.table);engine.fit();plugins.display(data,now);applyScope=engine.applyScope;pageEngine=engine.pageBy;memberAt=engine.memberAt;deck.pageNotes(engine.pageNote);detachEngineHover=engine.detachHover;engineRange=engine.setRange;refreshEngine=engine.refresh;localiseEngine=engine.setLocale;quotaFocusIdentity=engine.focusIdentity;deck.scope(nativeShell?.scope??'all');paintRecords(data,lastRenderedAt);paintHud(frame.hud,data,locale,hudOptions());syncCaution(data,now);help.refresh();
   if(before!==displayedState())pulse();
  },true);
  // D466: every surface has read the clock; now record what this paint put on screen. Only the first paint after the
  // cockpit came into view is a look (macrev2-1289-1); later refreshes count present time only.
  noteNews(now,openLook);
 }
 setEmpty('waiting');
 // b8-owner-55 (D549): the empty state's connect key and links open Settings › Subscriptions at the row the host named.
 deck.bindConnect(key=>{if(!active)return false;action('openSettingsRow',key);return true;});
 return {
  restoreAcked(ids){cautions.restore(ids);if(lastData)paintLamp();},
  restorePins(ids){deck.restorePins(ids);},
  forgetAcked(){cautions.forget();forgetRestores();},
  /** D604: the night colourway; hull/skin.css keys its overrides on `html[data-skin="grey"]`, graphite is the default. */
  skin(value){document.documentElement.dataset.skin=value;},
  configure(value,threshold,used=false,allModels=false,order=[],hidden=[],warningThreshold?:number){setMemberOrder(order);setHiddenMembers(hidden);selectedRedBelow=threshold;selectedYellowBelow=effectiveYellowBelow(warningThreshold,threshold);showUsedPercent=used;deck.showAllModels(allModels);locale=value.locale;headerRange.locale(locale);showProjectNames=value.showProjectNames;if(reduceMotion!==value.reduceMotion)clearFade();reduceMotion=value.reduceMotion;syncReduced();document.documentElement.lang=locale;document.documentElement.dataset.theme=value.theme;document.documentElement.dataset.reduceMotion=String(value.reduceMotion);document.documentElement.dataset.reduceTransparency=String(value.reduceTransparency);frame.hud.classList.toggle('solid',value.reduceTransparency);deck.locale(locale);tape.locale(locale);frame.settings.setAttribute('aria-label',ht(locale,'host.settingsAria'));setEmpty('waiting');},
  updateAppearance(value:LiveAppearance,now:number,threshold,used=false,allModels=false,order=[],hidden=[],warningThreshold?:number){const orderChanged=setMemberOrder(order),hiddenChanged=setHiddenMembers(hidden);if(hiddenChanged&&nativeShell&&hidden.includes(nativeShell.scope))nativeShell={...nativeShell,scope:'all'};showUsedPercent=used;deck.showAllModels(allModels);const namesChanged=showProjectNames!==value.showProjectNames;showProjectNames=value.showProjectNames;selectedRedBelow=threshold;selectedYellowBelow=effectiveYellowBelow(warningThreshold,threshold);locale=value.locale;headerRange.locale(locale);if(reduceMotion!==value.reduceMotion)clearFade();reduceMotion=value.reduceMotion;syncReduced();document.documentElement.dataset.theme=value.theme;document.documentElement.dataset.reduceMotion=String(value.reduceMotion);document.documentElement.dataset.reduceTransparency=String(value.reduceTransparency);frame.hud.classList.toggle('solid',value.reduceTransparency);if(reduceMotion){stop();caution.classList.remove('flash');}if(lastData){lastRenderedAt=now;preserveFocus(()=>{localise(lastRenderedAt);localiseEngine?.(locale,lastRenderedAt);paintHud(frame.hud,lastData!,locale,hudOptions());if(namesChanged)paintRecords(lastData!,lastRenderedAt);syncCaution(lastData!,lastRenderedAt);});if(orderChanged||hiddenChanged)renderData(lastReceived??lastData,now);else expireHold(now);}else localise();},
  shell(value:ShellState){if(lastData&&value.scope!=='all'&&!cockpitMembers(lastData).some(m=>m.key===value.scope))value={...value,scope:'all'};if(retiredUnstableScopes.has(value.scope))value={...value,scope:'all'};const changed=(nativeShell?.scope??'all')!==value.scope,refreshChanged=(nativeShell?.refreshing??false)!==(value.refreshing??false),busyChanged=(nativeShell?.busy??false)!==(value.busy??false);nativeShell=value;if(busyChanged)syncWaitLine();syncThrust();preserveFocus(()=>{document.documentElement.dataset.profile='full';root.dataset.layout='890';applyLayout(tape.lines());shellControls();headerRange.set(value.range??INITIAL_RANGE);deck.range(value.range??INITIAL_RANGE);engineRange?.();if(lastData)paintHud(frame.hud,lastData,locale,hudOptions());if(changed){applyScope?.(value.scope);deck.scope(value.scope);}else if(refreshChanged)deck.refresh();});},
  ignite(on){ignited=on;if(on)root.dataset.ignite='true';else delete root.dataset.ignite;syncThrust();},
  // WP-22 (macrevb-1062-3): a rocket chosen or cleared in the enlarged field selects the same model on the HUD, the
  // faders and the porthole. Selection only: the MFD page does not change and no tried effort arrives with it.
  fieldClosed(){root.dispatchEvent(new CustomEvent('field-closed'));},
  selectModel(id){hudSelected=id;markPorthole(id);deck.selectModel(id);if(lastData)preserveFocus(()=>paintHud(frame.hud,lastData!,locale,hudOptions()));},
  render:renderModel,
  nextDeadline(){if(!lastData)return null;const own=minDeadline(minDeadline(nextDeadline(lastData,lastRenderedAt),newsClock.nextChange(drawnNews(lastData,lastRenderedAt),lastRenderedAt)),holdEnds()),plugin=plugins.nextDeadline();return own===null?plugin:plugin===null?own:Math.min(own,plugin);},
  expire(now){expireHold(now);},
  tick(now){if(expireHold(now))return;refreshDeadlines(now);},
  clear(){const seen=pageShown&&root.dataset.engineWait!=='waiting';forgetSeenSubscriptions();forgetRestores();forgetReserveReadings();retiredUnstableScopes.clear();caution.classList.remove('flash');lastData=null;heldHistory=null;lastReceived=null;showingHeld=false;stop();/* b9-owner-82: 'cleared' only when the clear happens under the user's eyes; a hidden page, or one still waiting (open after a close or an engine start), is just waiting. A page that was only covered or minimized keeps its readings, so the mark, not the visibility history, says what there is to withdraw (#1557) */setEmpty(seen?'cleared':'waiting');if(detectionIdle)setEmpty('empty');if(nativeShell)nativeShell={...nativeShell,scope:'all'};delete root.dataset.scope;},
  active(value,now){const was=active;active=value;plugins.setInteractive(value);root.dataset.active=String(value);if(!value)finishShutter();frame.settings.disabled=!value;shellControls();if(!value){deck.cancelPress();stop();caution.classList.remove('flash');help.hide();}else if(!was&&lastData){if(now!==undefined)lastRenderedAt=now;syncCaution(lastData,lastRenderedAt);expireHold(now);}},
  news(items){newsClock.host(items);if(lastData)refreshDeadlines(lastRenderedAt);},
  seen(ids){if(setSeenSubscriptions(ids)&&lastData)renderData(lastData,lastRenderedAt);},
  detected(tools,idle=false){detection=tools;detectionIdle=idle;/* macrevb-1463-1: nothing is allowed to be read, so no display will come: with none shown, the guide replaces "Reading" */if(idle&&!lastData&&root.dataset.engineEmpty!=='true')setEmpty('empty');else if(!idle&&!lastData&&root.dataset.engineEmpty==='true')setEmpty('waiting');deck.detection(tools);const box=root.dataset.engineEmpty==='true'?frame.engine.querySelector<HTMLElement>('.ec-empty-box'):null;if(box){box.dataset.detected=String(foundTools(tools).length);box.replaceChildren(...emptyLines());}},
  visible(value){root.dataset.visible=String(value);plugins.setVisible(value);if(value!==pageShown){pageShown=value;/* macrevc-1486-1: 'cleared' reports a withdrawal the user saw; once the page is hidden or shown again it is past, and the page just waits. Native's close sends the clear and the hidden state in either order, so the line is relabelled here, whichever came first */if(root.dataset.engineWait==='cleared'){root.dataset.engineWait='waiting';frame.engine.replaceChildren(waitLine('waiting'));}armWait();}if(present!==value)newsClock.present(value,lastRenderedAt);if(value&&!present)openLook=true;present=value;},
  plugins(raw){return plugins.applyHostState(raw);},
  pluginData(id,data){return plugins.deliver(id,data);},
  pluginScreens:plugins.registry.list().map(plugin=>plugin.id),
  openPluginScreen(id){return plugins.openScreen(id,true);},
  dispose(){if(disposed)return;disposed=true;stopWait();hudCards.dispose();detachEngineHover?.();caution.removeAttribute('title');forgetSeenSubscriptions();forgetReserveReadings();root.removeEventListener('click',noteAfterInput);window.removeEventListener('keyup',noteAfterInput);shutterRun=null;plugins.dispose();base.dispose();unwireHud();document.removeEventListener('contextmenu',noMenu);root.removeEventListener('keydown',kbdNavOn,true);root.removeEventListener('pointerdown',kbdNavOff,true);root.removeEventListener('mousedown',kbdNavOff,true);window.removeEventListener('focus',kbdNavOff);window.removeEventListener('blur',kbdNavOff);document.removeEventListener('visibilitychange',kbdNavOff);root.removeEventListener('mousedown',pointerKeepsFocus,true);root.removeEventListener('focusin',pointerFocusStarts,true);window.removeEventListener('mouseup',pointerPressEnds,true);root.removeEventListener('focusout',pointerFocusEnds,true);pressed=null;window.removeEventListener('keydown',scopeShortcut);window.removeEventListener('keydown',rangeShortcut);caution.onclick=null;caution.removeEventListener('animationend',finishCaution);motionQuery.removeEventListener('change',motionChanged);applyScope=null;engineRange=null;refreshEngine=null;localiseEngine=null;quotaFocusIdentity=null;lastData=null;lastReceived=null;heldHistory=null;showingHeld=false;nativeShell=null;deck.dispose();help.dispose();stop();frame.settings.onclick=null;attach.onclick=null;shutter.onclick=null;shutter.onpointerdown=null;shutter.onpointermove=null;shutter.onpointerup=null;shutter.onpointercancel=null;shutter.onlostpointercapture=null;shutter.onkeydown=null;close.onclick=null;root.replaceChildren();root.removeAttribute('data-active');delete root.dataset.scope;},
 };
}
