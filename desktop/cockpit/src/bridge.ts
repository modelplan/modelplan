// SPDX-License-Identifier: MIT
import {withinIdBound} from './caution-ack.js';
import { definitions, type WireCockpitData } from '../generated/wire.js';
import { definitions as hardwareDefinitions, type HardwareFrame, type HardwareInput } from '../generated/hardware.js';
import {websiteFields} from './website-link.js';
import { conforms, exact, parseMessage, record } from './schema.js';
import { cockpitMembers } from './members.js';
import {effectiveRedBelow,effectiveYellowBelow,type RedBelow} from './threshold.js';
import {isCockpitRange,type CockpitRange} from './range.js';
import {parsePluginState,pluginStateFault,type PluginState} from './plugin-state.js';
import {PLUGIN_ID} from './plugin-registry.js';
import {validDetection,type DetectedTool} from './first-run-detection.js';
export const MAX_MESSAGE_BYTES = 1024 * 1024;
export interface Context { readonly sessionId:string; readonly storeEpoch:string; readonly generation:string; readonly viewRevision:string }
export interface BridgeSource { readonly origin:string; readonly isMainFrame:boolean }
export interface Appearance { readonly theme:'day'|'night'; readonly locale:'en'|'zh-CN'; readonly reduceMotion:boolean; readonly reduceTransparency:boolean; readonly showProjectNames:boolean; readonly teContrast?:boolean; readonly teKeySounds?:boolean; readonly teSelfTest?:boolean; readonly teMotionOff?:boolean; readonly teTour?:boolean; readonly teCanUpdate?:boolean; readonly teSteadyLamp?:boolean; readonly teUpdateReminder?:string; readonly teUpdateRead?:boolean; readonly teUpdateVersion?:string; readonly teUpdateSummary?:string }
export type LiveAppearance = Appearance;
/** D604: deep graphite (default) or the original side-frame grey. */
export type Skin = 'graphite'|'grey';
const validSkin=(value:unknown):boolean=>value===undefined||value==='graphite'||value==='grey';
/** CKP-SHELL-50: `range` is the app's time range, sent with every shell (absent only from an older host: 7d). */
export interface ShellState { readonly profile:'open'|'closed'; readonly attached:boolean; readonly forcedClosed:boolean; readonly tier:'tall'; readonly scope:string; readonly scopeRevision?:number; readonly glanceOffset?:number; readonly range?:CockpitRange; readonly refreshing?:boolean; readonly busy?:boolean; readonly updateAvailable?:boolean; readonly readersOff?:boolean }
export type PageAction = 'chooseSetup'|'openSettings'|'openSettingsSubscriptions'|'openSettingsRow'|'openSettingsUpdate'|'openHistory'|'close'|'detach'|'putBack'|'shutterToggle'|'scopeSelect'|'rangeSelect'|'openWebsite'|'retryReadings'|'refreshMember'|'deckConsent'|'historyConsent'|'deckDetent'|'deckTape'|'teTourDone'|'teCheckUpdates'|'teAcknowledgeUpdate'|'openReaderPermissions';
export interface Header extends Context { readonly version:2; readonly pageId:string; readonly requestId:string; readonly sequence:string }
export type HostMessage = Header & (
  {readonly type:'load'; readonly appearance:Appearance; readonly shell:ShellState; readonly skin?:Skin; readonly redBelow?:unknown; readonly yellowBelow?:unknown; readonly showUsedPercent?:boolean; readonly showAllModels?:boolean; readonly ackedCautions?:unknown; readonly pinnedModels?:unknown; readonly memberOrder?:readonly string[]; readonly hiddenMembers?:readonly string[]} |
  ({readonly type:'appearance'; readonly skin?:Skin; readonly redBelow?:unknown; readonly yellowBelow?:unknown; readonly showUsedPercent?:boolean; readonly showAllModels?:boolean; readonly memberOrder?:readonly string[]; readonly hiddenMembers?:readonly string[]} & LiveAppearance) |
  ({readonly type:'shell'} & ShellState) |
  {readonly type:'ignition'; readonly on:boolean} |
  {readonly type:'endFailedPreview'; readonly atUnixMs:string} |
  /** #1756 (TE Deck): open the consent disclosure of this detected tool (a surface outside the Deck handed it over). No receipt. */
  {readonly type:'consentReview'; readonly tool:string} |
  {readonly type:'display'; readonly data:WireCockpitData} |
  {readonly type:'visibility'; readonly visible:boolean; readonly occluded:boolean; readonly key:boolean} |
  /** P2-22 (TE native mode): one te-hardware v1 input, with the window state it was made in. No receipt of its own: every later
   *  `hardwareFrame` names in `through` the last input the page took. */
  {readonly type:'hardware'; readonly visible:boolean; readonly occluded:boolean; readonly key:boolean; readonly input:HardwareInput} |
  {readonly type:'tick'; readonly nowUnixMs:string; readonly reason:'deadline'|'show'|'wake'|'unlock'|'clockChange'} |
  {readonly type:'clear'; readonly dismissed?:true} | {readonly type:'unload'} |
  /** Plugin columns (D293): the host's saved plugin choices (CockpitPluginPreferences). */
  {readonly type:'plugins'; readonly plugins:PluginState} |
  /** Plugin columns: a reading the host sampled for a running plugin. */
  {readonly type:'pluginData'; readonly id:string; readonly data:unknown} |
  /** Plugin columns: open this plugin's big screen (a native action such as the widget card's "Cockpit screen ›"). */
  {readonly type:'pluginScreen'; readonly id:string} |
  /** D466 (#1289): the app's shared news clock, `newsUntil` per announcement (null = no longer news). */
  {readonly type:'news'; readonly items:readonly NewsItem[]} |
  /** D474 decision 3 (#1289): the subscription keys that have had a good reading on this Mac (seen-subscriptions.json). */
  {readonly type:'seen'; readonly ids:readonly string[]} |
  /** b8-owner-55 (D549): the tools this Mac has, from the engine's consent facts; sent even before any subscription exists. */
  {readonly type:'detected'; readonly tools:readonly DetectedTool[]; readonly idle?:boolean});
/** D466: one announcement's news clock as the host keeps it (`DockNewsClock`, key eventID#status). */
export interface NewsItem {readonly id:string;readonly status:'announced'|'confirmed';readonly untilUnixMs:string|null}
export interface CockpitView {
  /** G3-56: caution identities the host remembered as acknowledged; sent before `configure`. */
  restoreAcked?(ids:string[]):void;
  /** D136: the favourite (pinned) model ids the host remembered; sent before `configure`. */
  restorePins?(ids:string[]):void;
  forgetAcked?():void;
  /** memberOrder (D244): the saved subscription order; absent or empty is the engine's default order. */
  configure(appearance:Appearance,redBelow:RedBelow,showUsedPercent?:boolean,showAllModels?:boolean,memberOrder?:readonly string[],hiddenMembers?:readonly string[],yellowBelow?:number):void;
  updateAppearance(appearance:LiveAppearance,now:number,redBelow:RedBelow,showUsedPercent?:boolean,showAllModels?:boolean,memberOrder?:readonly string[],hiddenMembers?:readonly string[],yellowBelow?:number):void;
  shell(state:ShellState):void;
  /** D604: the night colourway (Settings > Appearance); absent on the wire means graphite. Optional so older pages keep working. */
  skin?(value:Skin):void;
  /** CKP-SHELL-33 (D178/D186): the host lights every base bell with the amber nozzle glow during a rack put-back or key detach. */
  ignite?(on:boolean):void;
  endFailedPreview?(at:number):void;
  /** P2-22: present only while the native shell draws the machine (te-hardware v1, skins/te/hardware.ts). */
  readonly hardware?:{view(context:string,viewRevision:number):void;receive(input:HardwareInput):boolean}|undefined;
  /** #1756 (TE Deck): show the consent disclosure of this tool, replacing the current page or subscription. */
  consentReview?(tool:string):void;
  render(data:WireCockpitData,now:number):void;
  clear(dismissed?:boolean):void;
  nextDeadline():number|null;
  tick(now:number, reason?: Extract<HostMessage, {type:'tick'}>['reason']):void;
  /** Review 11-24 #11: ends an expired history hold at once; every accepted host message calls it first, so no redraw or reveal shows held history past its end. */
  expire?(now:number):void;
  active(active:boolean,now?:number):void;
  /** The host shows a window it had closed or hidden. A covered or unfocused one is not opened again. */
  reopened?():void;
  /** Open = visible and not occluded (key or not); plugins sample only while this is true (D124). */
  visible?(visible:boolean):void;
  /** Host plugin state; false when it does not fit this page's registry rules. Absent on a page without plugin columns
   *  (the TE Deck), which takes the message and does nothing with it. */
  plugins?(state:PluginState):boolean;
  pluginData?(id:string,data:unknown):boolean;
  /** D466: the host's shared news clock answers. */
  news?(items:readonly {readonly id:string;readonly status:'announced'|'confirmed';readonly until:number|null}[]):void;
  /** D474 decision 3: the host's seen subscriptions; columns appear only for these or a good reading now. */
  seen?(ids:readonly string[]):void;
  /** b8-owner-55: the host's detection list; the empty state names a detected tool and opens its Settings row. */
  /** `idle`: the host knows no reading path is allowed, so the engine will not answer; the page shows the connect guide, not "Reading". */
  /** `reading`: a delivered list that is not idle means a tool reads. The host writes `idle` only when it is true. */
  detected?(tools:readonly DetectedTool[],idle?:boolean,reading?:boolean):void;
  /** Only bundled presentations implemented by the active skin. Absent means none. */
  readonly pluginScreens?:readonly string[];
  /** Opens an enabled plugin's big screen (CKP-PLG-53); false when it is not enabled or the page cannot show it. */
  openPluginScreen?(id:string):boolean;
  dispose():void;
}
const header=['version','pageId','requestId','sequence','sessionId','storeEpoch','generation','viewRevision'];
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
const identity=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\u0000-\u001f\u007f]/.test(v);
const validAcked=(v:unknown):v is string[]=>Array.isArray(v)&&v.length<=64&&v.every(x=>typeof x==='string'&&x.length>0&&withinIdBound(x)&&!/[\u0000-\u001f\u007f]/.test(x));
const uint=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v)&&BigInt(v)<=18446744073709551615n;
const timestamp=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d*)$/.test(v)&&v.length<=16&&BigInt(v)<=8640000000000000n;
const same=(a:Context,b:Context)=>a.sessionId===b.sessionId&&a.storeEpoch===b.storeEpoch&&a.generation===b.generation&&a.viewRevision===b.viewRevision;
let why='none';
// A newer engine may name a summary outside this catalog. Check the envelope and
// arguments before omitting that optional hint, then validate the entire display.
function compatibleDisplay(value:unknown):unknown {
  if(!record(value)||!record(value.summaryMessage)) return value;
  const {summaryMessage,...display}=value;
  const {key}=summaryMessage,schema=definitions.DisplayMessage!;
  if(typeof key!=='string'||!key||schema.properties!.key!.enum!.includes(key)) return value;
  const newer={...schema,properties:{...schema.properties,key:{type:'string'}}};
  return conforms(summaryMessage,newer,definitions) ? display : value;
}
// A newer engine may name a reason for an unassigned record that this page has no sentence for. The page keeps its
// general sentence for it, so the rest of the reading still shows.
const binding=definitions.CockpitUsageBinding!;
const readDefinitions={...definitions,CockpitUsageBinding:{...binding,properties:{...binding.properties,reason:{type:'string'}}}};
function validData(value:unknown):value is WireCockpitData {
  const bad=(code:string):false=>{why=code;return false;};
  if(!conforms(value,{$ref:'#/$defs/CockpitData'},readDefinitions)) return bad('data.schema');
  const data=value as WireCockpitData;
  if(data.projection.rowsVersion!==1) return bad('data.rowsVersion');
  if(new Set(data.projection.rows.map(row=>row.id)).size!==data.projection.rows.length) return bad('data.rowDuplicate');
  const ref=(v:string|null)=>v===null||/^[a-f0-9]{16}$/.test(v);
  for(const row of data.projection.rows) {
    if(!identity(row.id)) return bad('data.rowId');
    if((['denied','unset'].includes(row.consent)||row.reason.code==='cleanup_pending')&&row.accounts.length>0) return bad('data.rowAccounts');
    if(row.accounts.some(a=>!ref(a.subscriptionRef)||!ref(a.accountLocator))) return bad('data.accountRef');
  }
  if(new Set(data.subscriptions.map(s=>s.subscriptionRef)).size!==data.subscriptions.length) return bad('data.subDuplicate');
  if(!data.subscriptions.every(s=>s.accounts.every(a=>identity(a.tool)&&ref(a.account.subscriptionRef)&&ref(a.account.accountLocator)))) return bad('data.subAccount');
  return true;
}
// Code path of the last rejected host message (a fixed constant, never message content).
const no=(code:string):null=>{why=code;return null;};
/** Recovery contract: a short fingerprint of a display's data (FNV-1a over its JSON, plus length). A display the page
 *  refused (schema or render) is quarantined by it, so the identical revision sent again is refused at once instead of
 *  being validated and rendered again. Never message content in any report. */
export function dataFingerprint(data:unknown):string {
  const text=JSON.stringify(data)??'';let hash=0x811c9dc5;
  for(let i=0;i<text.length;i++){hash^=text.charCodeAt(i);hash=Math.imul(hash,0x01000193)>>>0;}
  return text.length.toString(36)+':'+hash.toString(36);
}
const teAppearanceKeys=['teContrast','teKeySounds','teSelfTest','teMotionOff','teTour','teCanUpdate','teSteadyLamp'] as const;
const tePresentationKeys=[...teAppearanceKeys,'teUpdateReminder','teUpdateRead','teUpdateVersion','teUpdateSummary'] as const;
function message(raw:string,quarantined?:(data:unknown)=>boolean,refused?:(data:unknown)=>void):HostMessage|null {
  if(typeof raw!=='string'||raw.length>MAX_MESSAGE_BYTES||new TextEncoder().encode(raw).length>MAX_MESSAGE_BYTES) return no('msg.size');
  let m:unknown; try {m=parseMessage(raw);} catch {return no('msg.parse');}
  if(!record(m)||m.version!==2||!uuid(m.pageId)||!uuid(m.requestId)||!uint(m.sequence)||!uuid(m.sessionId)||!identity(m.storeEpoch)||['unavailable','legacy'].includes(m.storeEpoch)||!uint(m.generation)||!uint(m.viewRevision)) return no('msg.header');
  const keys=(extra:string[]=[],optional:string[]=[])=>exact(m,[...header,'type',...extra,...optional.filter(key=>Object.hasOwn(m,key))]);
  const validTEAppearance=(v:Record<string,unknown>)=>teAppearanceKeys.every(key=>v[key]===undefined||typeof v[key]==='boolean') &&
    (v.teUpdateReminder===undefined || uuid(v.teUpdateReminder)) && (v.teUpdateRead===undefined || typeof v.teUpdateRead==='boolean') &&
    ['teUpdateVersion','teUpdateSummary'].every(key=>v[key]===undefined ||
      (typeof v[key]==='string' && v[key].length<=240 && !/[\r\n]/.test(v[key])));
  const validAppearance=(v:unknown):boolean=>record(v)&&exact(v,['theme','locale','reduceMotion','reduceTransparency','showProjectNames',...tePresentationKeys.filter(key=>Object.hasOwn(v,key))])&&validTEAppearance(v)&&typeof v.showProjectNames==='boolean'&&['day','night'].includes(v.theme as string)&&['en','zh-CN'].includes(v.locale as string)&&typeof v.reduceMotion==='boolean'&&typeof v.reduceTransparency==='boolean';
  const validScope=(v:unknown):boolean=>{if(typeof v!=='string')return false;if(v==='all'||/^[a-f0-9]{16}$/.test(v))return true;const parts=v.split('#');let last=parts.pop()??'';if(/^\d+$/.test(last)){if(!/^[1-9]\d*$/.test(last)||Number(last)>1024)return false;last=parts.pop()??'';}return identity(parts.join('#'))&&['saved_login_api','runtime_rpc','local_log','api_key_api','local_sqlite','status_line','browser_session','manual','unknown'].includes(last);};
  // D244: the saved member order is member keys only, at most 256, no repeats.
  const validOrder=(v:unknown):boolean=>Array.isArray(v)&&v.length>0&&v.length<=256&&v.every(k=>k!=='all'&&validScope(k))&&new Set(v).size===v.length;
  // The hidden list also names a tool by its id: Hide in Settings for an entry with no member key.
  const validHidden=(v:unknown):boolean=>Array.isArray(v)&&v.length>0&&v.length<=256&&v.every(k=>k!=='all'&&(validScope(k)||typeof k==='string'&&/^[a-z0-9][a-z0-9_.-]{0,127}$/.test(k)))&&new Set(v).size===v.length;
  const shellFields = ['profile','attached','forcedClosed','tier','scope'];
  const optionalShellFields = ['range','refreshing','busy','updateAvailable','scopeRevision','glanceOffset','readersOff'];
  const validShell = (v:unknown):boolean => record(v) && exact(v, [...shellFields, ...optionalShellFields.filter(key => Object.hasOwn(v,key))]) &&
    (v.range===undefined || isCockpitRange(v.range)) &&
    (v.refreshing===undefined || typeof v.refreshing==='boolean') &&
    (v.busy===undefined || typeof v.busy==='boolean') &&
    (v.readersOff===undefined || typeof v.readersOff==='boolean') &&
    (v.updateAvailable===undefined || typeof v.updateAvailable==='boolean') &&
    (v.scopeRevision===undefined || (typeof v.scopeRevision==='number' && Number.isSafeInteger(v.scopeRevision) && v.scopeRevision>0)) &&
    (v.glanceOffset===undefined || (v.scope==='all' && v.scopeRevision!==undefined && typeof v.glanceOffset==='number' &&
      Number.isSafeInteger(v.glanceOffset) && v.glanceOffset>=0)) &&
    (v.profile==='open' || v.profile==='closed') && typeof v.attached==='boolean' &&
    typeof v.forcedClosed==='boolean' && v.tier==='tall' && validScope(v.scope);
  switch(m.type) {
    case 'load': if(!validSkin(m.skin)||!keys(['appearance','shell'],['skin','redBelow','yellowBelow','showUsedPercent','showAllModels','ackedCautions','pinnedModels','memberOrder','hiddenMembers'])||(m.hiddenMembers!==undefined&&!validHidden(m.hiddenMembers))||(m.memberOrder!==undefined&&!validOrder(m.memberOrder))||(m.showUsedPercent!==undefined&&typeof m.showUsedPercent!=='boolean')||(m.showAllModels!==undefined&&typeof m.showAllModels!=='boolean')||!validAppearance(m.appearance)||!validShell(m.shell)||(m.ackedCautions!==undefined&&!validAcked(m.ackedCautions))||(m.pinnedModels!==undefined&&!validAcked(m.pinnedModels))) return no('load.keys'); break;
    case 'appearance': if(!validSkin(m.skin)||!keys(['theme','locale','reduceMotion','reduceTransparency','showProjectNames'],['skin','redBelow','yellowBelow','showUsedPercent','showAllModels','memberOrder','hiddenMembers',...tePresentationKeys])||!validTEAppearance(m)||(m.hiddenMembers!==undefined&&!validHidden(m.hiddenMembers))||(m.memberOrder!==undefined&&!validOrder(m.memberOrder))||(m.showUsedPercent!==undefined&&typeof m.showUsedPercent!=='boolean')||(m.showAllModels!==undefined&&typeof m.showAllModels!=='boolean')||typeof m.showProjectNames!=='boolean'||!['day','night'].includes(m.theme as string)||!['en','zh-CN'].includes(m.locale as string)||typeof m.reduceMotion!=='boolean'||typeof m.reduceTransparency!=='boolean') return no('appearance.fields'); break;
    case 'shell': if(!keys(shellFields,optionalShellFields)||!validShell(Object.fromEntries([...shellFields,...optionalShellFields].filter(key=>Object.hasOwn(m,key)).map(key=>[key,m[key]])))) return no('shell.fields'); break;
    case 'ignition': if(!keys(['on'])||typeof m.on!=='boolean') return no('ignition.fields'); break;
    case 'endFailedPreview': if(!keys(['atUnixMs'])||!timestamp(m.atUnixMs)) return no('endFailedPreview.fields'); break;
    case 'consentReview': if(!keys(['tool'])||!identity(m.tool)) return no('consentReview.fields'); break;
    case 'display': {
      if(!keys(['data']))return no('display.keys');
      if(quarantined?.(m.data))return no('display.quarantined');
      const data=compatibleDisplay(m.data);
      if(!validData(data)){refused?.(m.data);return null;}
      m.data=data;
      break;
    }
    case 'visibility': if(!keys(['visible','occluded','key'])||[m.visible,m.occluded,m.key].some(v=>typeof v!=='boolean')) return no('visibility.fields'); break;
    case 'hardware': if(!keys(['visible','occluded','key','input'])||[m.visible,m.occluded,m.key].some(v=>typeof v!=='boolean')||!conforms(m.input,{$ref:'#/$defs/HardwareInput'},hardwareDefinitions)) return no('hardware.fields'); break;
    case 'tick': if(!keys(['nowUnixMs','reason'])||!timestamp(m.nowUnixMs)||!['deadline','show','wake','unlock','clockChange'].includes(m.reason as string)) return no('tick.fields'); break;
    case 'clear': if(!keys([],['dismissed']) || (m.dismissed!==undefined && m.dismissed!==true)) return no('clear.keys'); break;
    case 'unload': if(!keys()) return no('clear.keys'); break;
    case 'plugins': {
      if(!keys(['plugins'])) return no('plugins.fields.keys');
      const fault=pluginStateFault(m.plugins);if(fault) return no('plugins.fields.'+fault);
    } break;
    case 'pluginData': if(!keys(['id','data'])||typeof m.id!=='string'||!PLUGIN_ID.test(m.id)) return no('pluginData.fields'); break;
    case 'pluginScreen': if(!keys(['id'])||typeof m.id!=='string'||!PLUGIN_ID.test(m.id)) return no('pluginScreen.fields'); break;
    case 'news': if(!keys(['items'])||!Array.isArray(m.items)||m.items.length>64||!m.items.every(x=>exact(x,['id','status','untilUnixMs'])&&identity(x.id)&&(x.status==='announced'||x.status==='confirmed')&&(x.untilUnixMs===null||timestamp(x.untilUnixMs)))) return no('news.fields'); break;
    // D474 decision 3: at most 64 member keys, no repeats (tests/shared/seen-subscriptions.json pins the contract).
    case 'seen': if(!keys(['ids'])||!Array.isArray(m.ids)||m.ids.length>64||!m.ids.every(k=>k!=='all'&&validScope(k))||new Set(m.ids).size!==m.ids.length) return no('seen.fields'); break;
    // b8-owner-55: at most 32 tools, unique lowercase ids, short printable names.
    case 'detected': if(!keys(['tools'],['idle'])||!validDetection(m.tools)||(m.idle!==undefined&&typeof m.idle!=='boolean')) return no('detected.fields'); break;
    default:return no('msg.type');
  }
  return m as unknown as HostMessage;
}
function threshold(value:unknown):RedBelow {
  if(value!==effectiveRedBelow(value))console.warn('Cockpit redBelow missing or invalid; using the default.');
  return effectiveRedBelow(value);
}
export class CockpitBridge {
  private context:Context|null=null;
  private sequence=-1n;
  private domReady=false;
  private cleared=false;
  private loadRequestId:string|null=null;
  private outputSequence=0n;
  /** P2-22: the last hardware input this page took, applied or refused. */
  private hardwareThrough='0';
  private hardwareClose=false;
  private loaded=false;
  private ended=false;
  // Only the synchronous clear of the displayed view may report a dismissal
  // after the native window has lost key focus.
  private dismissing=false;
  private visible=false;
  private occluded=true;
  private key=false;
  private hidden=true;
  private closed=false;
  private shellState:ShellState|null=null;
  private scopeMembers=new Set<string>();
  private allScopeMembers=new Set<string>();
  private hiddenMembers=new Set<string>();
  private hasDisplay=false;
  private historyTools=new Set<string>();
  private retiredSessions=new Set<string>();
  private retiredEpochs=new Set<string>();
  /** Fingerprint of the last display this page refused (schema or render); cleared by a rendered display or a barrier. */
  private quarantine:string|null=null;
  private readonly isQuarantined=(data:unknown):boolean=>this.quarantine!==null&&dataFingerprint(data)===this.quarantine;
  private readonly refuseData=(data:unknown):void=>{this.quarantine=dataFingerprint(data);};
  constructor(private readonly pageId:string,private readonly origin:string,private readonly post:(message:string)=>void,private readonly view:CockpitView,private readonly requestId:()=>string,private readonly clock:()=>number=Date.now) {
    if(!uuid(pageId)||!(origin==='modelplan-cockpit://bundle'||/^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(origin))) throw TypeError('Invalid cockpit configuration');
    view.clear(); view.active(false);
  }
  get disposed():boolean{return this.ended;}
  get state():'unloaded'|'loading'|'ready'|'hidden'|'cleared' {
    if(this.ended||!this.loaded) return 'unloaded';
    if(!this.domReady) return 'loading';
    if(this.cleared) return 'cleared';
    return this.isActive()?'ready':'hidden';
  }
  private isVisible():boolean {return this.loaded&&this.domReady&&!this.ended&&!this.hidden&&this.visible&&!this.occluded;}
  private isActive():boolean {return this.isVisible()&&this.key;}
  private emit(type:string,requestId:string,extra:Record<string,unknown>={}):void {
    if(this.context) this.post(JSON.stringify({version:2,pageId:this.pageId,...this.context,sequence:String(++this.outputSequence),type,requestId,...extra}));
  }
  private reportDeadline(requestId:string):void {
    if(!this.isVisible()||!this.hasDisplay||this.cleared||this.ended)return;
    const deadline=this.view.nextDeadline();
    if(deadline!==null&&(!Number.isSafeInteger(deadline)||deadline<0||deadline>8640000000000000))throw Error('Invalid deadline');
    this.emit('nextDeadline',requestId,{deadlineUnixMs:deadline===null?null:String(deadline)});
  }
  ready():void {
    if(this.ended||this.domReady) return;
    this.domReady=true;
    if(this.loaded&&this.loadRequestId) {this.emit('ready',this.loadRequestId,{appearanceVersion:2,capabilities:['appearanceUpdates','shellState','shellActions']});this.loadRequestId=null;this.hardwareView();}
    this.syncActive();
  }
  /** P2-22: the view hardware inputs must name and frames carry; CockpitBridgeState.hardwareView builds the same string. */
  private hardwareView():void {
    const c=this.context;if(c)this.view.hardware?.view(`${this.pageId}/${c.sessionId}/${c.generation}/${c.storeEpoch}`,Number(c.viewRevision));
  }
  /** P2-22: posts a frame of the native mode. The host shows it only if `through` covers every input it has sent. */
  hardwareFrame(frame:HardwareFrame):void {if(!this.ended)this.emit('hardwareFrame',this.requestId(),{through:this.hardwareThrough,frame});}
  documentHidden(hidden:boolean):void {if(this.ended)return;this.hidden=hidden; this.syncActive();}
  clear(raw:string,source:BridgeSource):boolean {
    // No unvalidated convenience path: clear is the same bounded host message.
    if(this.ended)return false;
    const parsed=message(raw);
    return parsed?.type==='clear'&&this.receive(raw,source);
  }
  get lastReject():string{return why;}
  private no(code:string):false{why=code;return false;}
  receive(raw:string,source:BridgeSource):boolean {
    why='none';
    if(this.ended||!source||source.isMainFrame!==true||source.origin!==this.origin) return this.no('recv.source');
    const m=message(raw,this.isQuarantined,this.refuseData);
    if(!m) return false;
    if(m.pageId!==this.pageId) return this.no('recv.page');
    if(BigInt(m.sequence)<=this.sequence) return this.no('recv.sequence');
    if(m.type==='load') {
      if(this.loaded) return this.no('load.again');
      // First load is also an explicit privacy barrier.
      this.view.clear(); this.historyTools.clear();this.scopeMembers.clear();this.allScopeMembers.clear();this.hasDisplay=false;this.quarantine=null;
      this.context={sessionId:m.sessionId,storeEpoch:m.storeEpoch,generation:m.generation,viewRevision:m.viewRevision};
      this.sequence=BigInt(m.sequence); this.loaded=true;this.cleared=false;this.loadRequestId=m.requestId;
      this.hiddenMembers=new Set(m.hiddenMembers??[]);
      try {this.view.restoreAcked?.(validAcked(m.ackedCautions)?m.ackedCautions:[]);this.view.restorePins?.(validAcked(m.pinnedModels)?m.pinnedModels:[]);this.view.configure(m.appearance,threshold(m.redBelow),m.showUsedPercent===true,m.showAllModels===true,m.memberOrder??[],m.hiddenMembers??[],effectiveYellowBelow(m.yellowBelow,effectiveRedBelow(m.redBelow)));this.view.shell(m.shell);this.view.skin?.(m.skin==='grey'?'grey':'graphite');} catch {this.unload();return this.no('load.view');}
      this.shellState=m.shell;this.syncActive();
      if(this.domReady) {this.emit('ready',m.requestId,{appearanceVersion:2,capabilities:['appearanceUpdates','shellState','shellActions']});this.loadRequestId=null;this.hardwareView();}
      return true;
    }
    if(!this.context) return this.no('recv.noContext');
    if(m.type==='clear') {
      const old=this.context;
      if(BigInt(m.viewRevision)<=BigInt(old.viewRevision)||this.retiredSessions.has(m.sessionId)||this.retiredEpochs.has(m.storeEpoch)||
        (m.storeEpoch===old.storeEpoch&&BigInt(m.generation)<BigInt(old.generation))) return this.no('clear.barrier');
      if(m.dismissed && (m.sessionId!==old.sessionId || m.storeEpoch!==old.storeEpoch || m.generation!==old.generation)) return this.no('clear.barrier');
      // Epochs are equality-only. Only this explicit host barrier can adopt one.
      // A generation or epoch change is the store/consent barrier: the page forgets what was acknowledged before it. A
      // session-only clear keeps it (the owner's pressed cautions must not blink again).
      if(m.storeEpoch!==old.storeEpoch||m.generation!==old.generation){this.view.forgetAcked?.();this.pendingAck=null;}
      this.dismissing=m.dismissed===true && this.hasDisplay && !this.cleared;
      try {this.view.clear(this.dismissing);} finally {this.dismissing=false;}
      this.historyTools.clear();this.scopeMembers.clear();this.allScopeMembers.clear();this.hasDisplay=false;this.quarantine=null;if(this.shellState)this.shellState={...this.shellState,scope:'all'};this.cleared=true;
      if(m.sessionId!==old.sessionId) this.retiredSessions.add(old.sessionId);
      if(m.storeEpoch!==old.storeEpoch) this.retiredEpochs.add(old.storeEpoch);
      this.context={sessionId:m.sessionId,storeEpoch:m.storeEpoch,generation:m.generation,viewRevision:m.viewRevision};
      this.sequence=BigInt(m.sequence);
      if(this.retiredSessions.size>128||this.retiredEpochs.size>128) {this.unload();return this.no('clear.retired');}
      this.emit('cleared',m.requestId);this.hardwareView(); return true;
    }
    if(!same(m,this.context)) return this.no('recv.context');
    // An expired history hold ends in the response to any accepted message that is not itself a new display or tick. It runs
    // only past the context fence and never before the terminal unload, so a render failure here can neither change the
    // context check nor keep the page from unloading (macrevc-1216-3).
    if(m.type!=='display'&&m.type!=='tick'&&m.type!=='unload'){try{this.view.expire?.(this.clock());}catch{return this.no('expire.view');}}
    switch(m.type) {
      case 'appearance':
        // Recovery contract: a view exception is refused, never an unload; the page keeps what it shows.
        try {this.view.updateAppearance({theme:m.theme,locale:m.locale,reduceMotion:m.reduceMotion,reduceTransparency:m.reduceTransparency,showProjectNames:m.showProjectNames,...Object.fromEntries(tePresentationKeys.flatMap(key=>m[key]===undefined?[]:[[key,m[key]]]))},this.clock(),threshold(m.redBelow),m.showUsedPercent===true,m.showAllModels===true,m.memberOrder??[],m.hiddenMembers??[],effectiveYellowBelow(m.yellowBelow,effectiveRedBelow(m.redBelow)));this.view.skin?.(m.skin==='grey'?'grey':'graphite');} catch {return this.no('appearance.view');}
        this.hiddenMembers=new Set(m.hiddenMembers??[]);this.scopeMembers=new Set([...this.allScopeMembers].filter(id=>!this.hiddenMembers.has(id)));
        this.sequence=BigInt(m.sequence);this.reportDeadline(m.requestId);return true;
      case 'shell': {
        const shell:ShellState={profile:m.profile,attached:m.attached,forcedClosed:m.forcedClosed,tier:m.tier,scope:m.scope,...(m.range!==undefined?{range:m.range}:{}),...(m.refreshing!==undefined?{refreshing:m.refreshing}:{}),...(m.busy!==undefined?{busy:m.busy}:{}),...(m.updateAvailable!==undefined?{updateAvailable:m.updateAvailable}:{}),
          ...(m.glanceOffset!==undefined?{glanceOffset:m.glanceOffset}:{}),
          ...(m.scopeRevision!==undefined?{scopeRevision:m.scopeRevision}:{}),...(m.readersOff!==undefined?{readersOff:m.readersOff}:{})};
        try {this.view.shell(shell);} catch {return this.no('shell.view');}
        this.shellState=shell;this.sequence=BigInt(m.sequence);return true;
      }
      case 'ignition':
        try {this.view.ignite?.(m.on);} catch {this.unload();return this.no('ignition.view');}
        this.sequence=BigInt(m.sequence);return true;
      case 'endFailedPreview':
        try {this.view.endFailedPreview?.(Number(m.atUnixMs));} catch {return this.no('endFailedPreview.view');}
        this.sequence=BigInt(m.sequence);return true;
      case 'consentReview':
        // #1756: presentation only; a page without the disclosure (or a tool not pending) ignores it.
        try {this.view.consentReview?.(m.tool);} catch {return this.no('consentReview.view');}
        this.sequence=BigInt(m.sequence);return true;
      case 'display':
        if(!this.domReady) return this.no('display.notReady');
        // Render is synchronous and transactional (view.ts): a render that throws leaves the last rendered data on
        // screen, and the refused revision is quarantined. The page is never unloaded for it (recovery contract).
        try {this.view.render(m.data,this.clock());} catch {this.refuseData(m.data);return this.no('display.render');}
        this.quarantine=null;
        this.historyTools=new Set(m.data.projection.rows.filter(row=>row.kind==='tool').map(row=>row.id));
        this.allScopeMembers=new Set(cockpitMembers(m.data,true).map(member=>member.key));
        this.scopeMembers=new Set([...this.allScopeMembers].filter(id=>!this.hiddenMembers.has(id)));
        this.hasDisplay=true;this.cleared=false;
        this.syncActive(); this.sequence=BigInt(m.sequence); this.emit('rendered',m.requestId);this.reportDeadline(m.requestId); return true;
      case 'tick':
        if(!this.isVisible())return this.no(this.hidden?'tick.documentHidden':'tick.notVisible');
        if(!this.hasDisplay||this.cleared)return this.no('tick.noDisplay');
        try {this.view.tick(Number(m.nowUnixMs), m.reason);} catch {return this.no('tick.view');}
        this.sequence=BigInt(m.sequence);this.reportDeadline(m.requestId);return true;
      case 'hardware':
        if(!this.view.hardware)return this.no('hardware.off');
        // Consumed before it is applied: an input that is refused or fails half way can never be applied again.
        this.sequence=BigInt(m.sequence);
        // A visibility message that is replaced while it waits moves behind this input, which would then reach an inactive
        // page and do nothing. So the input brings the state itself, and `through` moves only after it is in force.
        if(m.visible!==this.visible||m.occluded!==this.occluded||m.key!==this.key)this.setVisibility(m);
        this.hardwareThrough=m.sequence;
        const event=m.input.event;
        // Only this synchronous native dismissal may arrive without key focus.
        this.hardwareClose=!this.key&&(event.kind==='commit'&&event.partId==='key-close'||
          event.kind==='key'&&event.key==='w'&&event.modifiers.includes('meta'));
        try {
          if(!this.view.hardware.receive(m.input))return this.no('hardware.refused');
          return !this.hardwareClose||this.no('hardware.closeRefused');
        } catch {return this.no('hardware.view');}
        finally {this.hardwareClose=false;}
      case 'visibility':
        this.sequence=BigInt(m.sequence);this.setVisibility(m);return true;
      case 'unload': this.sequence=BigInt(m.sequence);this.unload();return true;
      case 'plugins':
        // A host that sends its plugin state also accepts the page's plugin edits (pluginsEdit).
        {const before=this.pluginsNegotiated;this.pluginsNegotiated=true;
        // Only a view's own `false` refuses: a page without plugin columns has no handler, and that is not a refusal (#2998).
        if(this.view.plugins?.(m.plugins)===false){this.pluginsNegotiated=before;return this.no('plugins.view');}}
        this.sequence=BigInt(m.sequence);return true;
      case 'pluginData':
        // Readings are only for a host that negotiated plugins and only reach a running plugin.
        if(!this.pluginsNegotiated||!this.isVisible()||!this.view.pluginData?.(m.id,m.data))return this.no('pluginData.refused');
        this.sequence=BigInt(m.sequence);return true;
      case 'pluginScreen':
        // Only for a host that negotiated plugins; presentation only, so a screen the page cannot open is refused, never an unload.
        if(!this.pluginsNegotiated||!this.view.pluginScreens?.includes(m.id)||
          !this.view.openPluginScreen?.(m.id))return this.no('pluginScreen.refused');
        this.sequence=BigInt(m.sequence);return true;
      case 'news':
        // D466: a host that sends the shared news clock also takes the page's first looks (newsLook).
        {const first=!this.newsNegotiated;this.newsNegotiated=true;this.view.news?.(m.items.map(x=>({id:x.id,status:x.status,until:x.untilUnixMs===null?null:Number(x.untilUnixMs)})));
        // The looks made before this first answer: one newsLook each, with its own time, for those the host still reports
        // live; then the deadline the replayed looks may have moved.
        if(first&&this.pendingLooks.length){const now=this.clock(),live=new Set(m.items.filter(x=>x.untilUnixMs!==null&&Number(x.untilUnixMs)>now).map(x=>x.id+'\u0000'+x.status));
          for(const p of this.pendingLooks)if(live.has(p.id+'\u0000'+p.status))this.emit('action',this.requestId(),{action:'newsLook',events:[{id:p.id,status:p.status,atUnixMs:String(p.at)}]});
          this.deadlineChanged();}
        this.pendingLooks=[];}
        this.sequence=BigInt(m.sequence);this.reportDeadline(m.requestId);return true;
      case 'seen':
        this.view.seen?.(m.ids);this.sequence=BigInt(m.sequence);this.reportDeadline(m.requestId);return true;
      case 'detected':
        // No receipt: the page only reads it. Only a tool the host named as detected may be asked for by name.
        this.detectedIds=new Set(m.tools.filter(x=>x.detected).map(x=>x.id));this.view.detected?.(m.tools,m.idle===true,m.idle!==true);this.sequence=BigInt(m.sequence);return true;
      default:return this.no('recv.type');
    }
  }
  /** G3-56: the lamp was pressed; the host keeps the acknowledged identities across restarts. */
  private pendingAck:string[]|null=null;
  private pendingPins:string[]|null=null;
  private setVisibility(state:{readonly visible:boolean;readonly occluded:boolean;readonly key:boolean}):void {
    if(this.visible&&!state.visible)this.closed=true;
    this.visible=state.visible;this.occluded=state.occluded;this.key=state.key;
    // The host already folds window visibility, miniaturisation and occlusion into this message. A prewarmed page's
    // own visibilitychange event arrives later and can still report hidden, which made the show tick fail (G3-66).
    // A host-visible window is therefore not a hidden document; the page's real event still follows and corrects it.
    if(state.visible&&!state.occluded)this.hidden=false;
    if(this.closed&&state.visible){this.closed=false;this.view.reopened?.();}
    this.syncActive();
  }
  private syncActive():void {
    this.view.active(this.isActive(),this.clock());this.view.visible?.(this.isVisible());
    if(this.pendingAck&&this.isActive()) {const ids=this.pendingAck;this.pendingAck=null;this.emit('action',this.requestId(),{action:'cautionAck',ids});}
    if(this.pendingPins&&this.isActive()) {const ids=this.pendingPins;this.pendingPins=null;this.emit('action',this.requestId(),{action:'pinnedModels',ids});}
  }
  /** D136: report the favourite model ids after every long-press; the host keeps them across restarts. */
  pinModels(ids:string[]):boolean {
    if(!validAcked(ids)) return false;
    if(!this.isActive()) {this.pendingPins=ids;return false;}
    this.pendingPins=null;this.emit('action',this.requestId(),{action:'pinnedModels',ids});return true;
  }
  acknowledgeCautions(ids:string[]):boolean {
    if(!validAcked(ids)) return false;
    // Not active (for example occluded): keep the latest report and send it when the page is next active.
    if(!this.isActive()) {this.pendingAck=ids;return false;}
    this.pendingAck=null;this.emit('action',this.requestId(),{action:'cautionAck',ids});return true;
  }
  acknowledgeUnread(ids: string[]): boolean {
    if ((!this.isActive() && !this.dismissing) || !this.hasDisplay || this.cleared || !ids.length || ids.length > 128 ||
        new Set(ids).size !== ids.length || ids.some(id => id.length !== 32 || !/^[a-f0-9]{32}$/.test(id))) return false;
    this.emit('action', this.requestId(), { action: 'unreadAck', ids });
    return true;
  }
  /** b8-owner-55: the tools the host last named as detected (`detected`); `openSettingsRow` may name only these. */
  private detectedIds=new Set<string>();
  action(action:PageAction,tool?:string,sources?:readonly string[]):boolean {
    const resetsTape = action === 'deckTape' && tool === 'now' && !this.ended && !this.cleared;
    const dismissal=action==='close'&&this.hardwareClose&&this.isVisible();
    if((!this.isActive()&&!resetsTape&&!dismissal&&!(this.dismissing&&action==='teAcknowledgeUpdate'))||!['chooseSetup','openSettings','openSettingsSubscriptions','openSettingsRow','openSettingsUpdate','openHistory','close','detach','putBack','shutterToggle','scopeSelect','rangeSelect','openWebsite','retryReadings','refreshMember','deckConsent','historyConsent','deckDetent','deckTape','teTourDone','teCheckUpdates','teAcknowledgeUpdate','openReaderPermissions'].includes(action)) return false;
    if (action === 'teAcknowledgeUpdate') {
      if (!tool || !uuid(tool)) return false;
      this.emit('action', this.requestId(), { action, key: tool });
      return true;
    }
    if (action === 'deckTape') {
      if (!this.hasDisplay || !tool || !(tool === 'now' || /^[0-9]{13}$/.test(tool))) return false;
      this.emit('action', this.requestId(), { action, key: tool });
      return true;
    }
    // b8-owner-55 (D549): open Settings › Subscriptions at one detected tool's row, the detected section or the supported list.
    if(action==='historyConsent') {
      if(tool!=='antigravity'||!this.detectedIds.has(tool))return false;
      this.emit('action',this.requestId(),{action,key:tool});return true;
    }
    if(action==='openSettingsRow') {
      if(!tool||!(tool==='supported'||tool==='detected'||this.detectedIds.has(tool)))return false;
      this.emit('action',this.requestId(),{action,key:tool});return true;
    }
    if (action === 'deckConsent') {
      if (!tool || tool === 'all' || !this.detectedIds.has(tool) || !sources?.length) return false;
      this.emit('action', this.requestId(), { action, key: tool, sources });
      return true;
    }
    // CKP-SHELL-50: one of the three ranges, by key; the host decides and echoes it in the shell.
    if(action==='rangeSelect') {
      if(!isCockpitRange(tool))return false;
      this.emit('action',this.requestId(),{action,key:tool});return true;
    }
    if(['close','detach','putBack','shutterToggle'].includes(action)) {
      if(!this.shellState)return false;
      if(action==='detach'&&!this.shellState.attached||action==='putBack'&&this.shellState.attached||action==='shutterToggle'&&this.shellState.forcedClosed)return false;
    }
    // Owner D277 (CKP-ENG-27): read one shown subscription (or all of them) again. Native asks the engine through the
    // same per-member refresh the widget's ring uses; only a current member key or `all` crosses.
    if(action==='retryReadings'&&!this.hasDisplay)return false;
    if(action==='refreshMember') {
      if(!this.hasDisplay||!tool||(tool!=='all'&&!this.scopeMembers.has(tool)))return false;
      this.emit('action',this.requestId(),{action,key:tool});return true;
    }
    if(action==='scopeSelect') {
      if(!this.hasDisplay||!tool||tool!=='all'&&!this.scopeMembers.has(tool))return false;
      this.emit('action',this.requestId(),{action,key:tool});return true;
    }
    if(action==='openWebsite') {
      const link=tool?websiteFields(tool):null;
      if(!link)return false;
      this.emit('action',this.requestId(),{action,...link});return true;
    }
    if(action==='openHistory'?(!tool||!this.historyTools.has(tool)):tool!==undefined) return false;
    if(dismissal)this.hardwareClose=false;
    // The host may show the Deck again while it still fades out: the next visible state is then an open.
    if(action==='close')this.closed=true;
    this.emit('action',this.requestId(),{action,...(tool?{tool}:{})});return true;
  }
  /** D466: a look recorded outside a host message (paging, opening the alert list) changed the news deadline. */
  deadlineChanged():void {if(this.context&&!this.ended)this.reportDeadline(this.requestId());}
  private newsNegotiated=false;
  private pendingLooks:{id:string;status:'announced'|'confirmed';at:number}[]=[];
  /** D466: announcements first looked at in the cockpit (open with them drawn); the host records them in its shared news
   *  clock (`recordNewsLook`). Posted only to a host that sent a `news` message. */
  newsLook(events:readonly {readonly id:string;readonly status:'announced'|'confirmed'}[],at?:number):boolean {
    if(events.length===0||events.length>64||!events.every(e=>identity(e.id)&&(e.status==='announced'||e.status==='confirmed')))return false;
    // macrevb-1290-1 (late negotiation): a look made before the host sent `news` is kept, with its time, and replayed once
    // the host's first answer still reports it live.
    if(!this.newsNegotiated){
      if(typeof at==='number'&&Number.isSafeInteger(at)&&at>0)for(const e of events)if(!this.pendingLooks.some(p=>p.id===e.id&&p.status===e.status)&&this.pendingLooks.length<64)this.pendingLooks.push({id:e.id,status:e.status,at});
      return false;
    }
    if(!this.isVisible()||!this.context)return false;
    this.emit('action',this.requestId(),{action:'newsLook',events:events.map(e=>({id:e.id,status:e.status}))});return true;
  }
  private pluginsNegotiated=false;
  /** Plugin columns: a plugin edit made on the page (right-click Remove or the + menu). Posted only to a host that sent its plugin state. */
  pluginsEdit(state:PluginState):boolean {
    if(!this.pluginsNegotiated||!this.isActive()||!parsePluginState(state))return false;
    this.emit('action',this.requestId(),{action:'pluginsEdit',plugins:state});return true;
  }
  /** D376: right-click Remove on a plugin key; the host shows its confirmation and turns the plugin off (the page changes only when the host sends the new state). */
  pluginClose(id:string):boolean {
    if(!this.pluginsNegotiated||!this.isActive()||!PLUGIN_ID.test(id))return false;
    this.emit('action',this.requestId(),{action:'pluginClose',id});return true;
  }
  /** Plugin columns: the plugins now running (open cockpit, column shown); the host samples exactly these. */
  pluginsRunning(ids:string[]):boolean {
    if(!this.pluginsNegotiated||this.ended||!this.context||ids.length>16||!ids.every(id=>PLUGIN_ID.test(id)))return false;
    this.emit('action',this.requestId(),{action:'pluginsRunning',ids});return true;
  }
  unload():void {
    if(this.ended) return;
    this.view.clear();this.historyTools.clear();this.scopeMembers.clear();this.allScopeMembers.clear();this.hasDisplay=false;this.view.active(false);this.view.dispose();
    this.pendingAck=null;this.pendingLooks=[];this.context=null;this.shellState=null;this.loadRequestId=null;this.retiredEpochs.clear();this.retiredSessions.clear();this.ended=true;this.loaded=false;
  }
}
