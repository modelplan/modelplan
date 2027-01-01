// SPDX-License-Identifier: MIT
// Test only. The page draws Go's display object (cli/internal/rows/quota_display.go) and decides nothing, but most web
// scenarios are a Go capture with hand-changed clocks and values. This adds the object such a reading would have.
// unit/q2-quota-display.test.mjs holds it to Go's own table (cli/internal/rows/testdata/quota-display.json).
import {readFileSync} from 'node:fs';
const {causes}=JSON.parse(readFileSync(new URL('../shared/cause-words.json',import.meta.url),'utf8'));
const MINUTE=60_000,HOUR=60*MINUTE,STALE=10*MINUTE;
const ms=value=>value?Date.parse(value):NaN;
const before=(at,value)=>!(ms(value)<=at); // an absent clock never passes

/** The codes Go gives the class user_must_act (cli/internal/rows/mapping.go); q2-quota-display.test.mjs compares them. */
export const USER_MUST_ACT=new Set(['login_expired','http_401','saved_key_refused','saved_key_waits','key_save_unconfirmed','key_removal_unfinished','http_403','file_unreadable','file_linked','keychain_unset','keychain_denied',
 'keychain_canceled','keychain_not_found','keychain_unavailable','keychain_confirmation_needed']);

/** What the engine says about a cause (tests/shared/cause-words.json, written by cli/internal/surfaces/cause_words_test.go). */
export function causeWords(tool,code){
 const said=causes.filter(c=>c.code===code);
 const {class:kind,text,nextStep,action}=said.find(c=>c.tools.includes(tool))??said[0]??{};
 return text?{class:kind,text,nextStep,action}:{};
}
/** A failed account as the engine sends it after a test has set its code by hand. */
export const failed=(tool,code,at)=>({code,at,...causeWords(tool,code)});

// The headline (quota_headline.go).
const PLAN_KEYS={session:['main','five_hour'],weekly:['main','weekly'],monthly:['main','monthly']};
function cutMiddle(name){
 const runes=[...name];if(runes.length<=16)return name;
 const space=name.lastIndexOf(' '),version=space>0?name.slice(space):'';
 const tail=version&&[...version].length<=8&&/\p{Nd}/u.test(version)?version:runes.slice(-5).join('');
 return runes.slice(0,15-[...tail].length).join('').replace(/ +$/,'')+'…'+tail;
}
function earlyGap(gap){
 const minutes=Math.max(1,Math.round(gap/MINUTE)),hours=Math.round(gap/HOUR),days=Math.round(gap/(24*HOUR));
 return minutes<60?{en:`${minutes} min`,zh:`${minutes} 分钟`}:hours<24?{en:`${hours} h`,zh:`${hours} 小时`}:{en:`${days} day${days===1?'':'s'}`,zh:`${days} 天`};
}
function headline(windows,current,at){
 const shown=windows.filter(w=>w.shown&&!(w.wire.role==='monthly'&&w.wire.limitKey==='mcp')); // the MCP count never speaks
 if(!shown.length||shown.some(w=>w.plan&&PLAN_KEYS[w.wire.role]?.includes(w.wire.limitKey)))return;
 const after=w=>Number(w.full||!!w.wire.oneTime);
 const w=[...shown].sort((a,b)=>after(a)-after(b)||a.left-b.left)[0]; // a stable sort: a tie keeps the rows' order
 const en=cutMiddle(w.wire.label?.en??''),zh=cutMiddle(w.wire.label?.zh??''),left=Math.round(w.left),reset=ms(w.wire.resetsAt);
 const safe=w.forecast&&!w.forecast.runsOutAt&&['on_track','surplus','full'].includes(w.forecast.pace)&&reset>at;
 let text;
 if(w.state==='stale'||w.state==='failed')text={en:`${en} was ${left}%`,zh:`${zh}上次剩 ${left}%`};
 else if(w.state==='used_up'||w.full&&w.left<=0)text={en:`${en} used up`,zh:`${zh}已用完`};
 else if(w.state==='runs_out'){const gap=earlyGap(reset-ms(w.forecast.runsOutAt));text={en:`! ${en} out ~${gap.en} early`,zh:`! ${zh}预计早用完约 ${gap.zh}`};}
 else if(current&&safe)text={en:`${en} lasts to its reset`,zh:`${zh}够用到下次重置`};
 else text={en:`${en} ${left}% left`,zh:`${zh}剩 ${left}%`};
 return {windowId:w.wire.id,state:w.state,text};
}

// The wallet's words (quota_balance.go). The specs run the engine's clock in UTC.
const readAt=account=>account.kind==='api'&&account.credits?.unit==='money'&&Number.isFinite(account.credits.balance)?
 ms(account.credits.observedAt??account.observedAt):NaN;
const day=at=>new Date(at).toISOString().slice(0,10);
function wallet(account,at){
 const c=account.credits;
 if(account.kind!=='api'||c?.unit!=='money'||!Number.isFinite(c.balance)||!before(at,c.displayUntil))return;
 const sign=({USD:'$',CNY:'¥'})[c.currency]??(c.currency?c.currency+' ':''),amount=sign+c.balance.toFixed(2),read=readAt(account);
 let en='read time unknown',zh='读取时间未知';
 if(Number.isFinite(read)){
  const date=new Date(read),clock=date.toISOString().slice(11,16);
  const when=day(read)===day(at)?clock:`${date.getUTCMonth()+1}/${date.getUTCDate()} ${clock}`;
  en='last read '+when;zh='上次成功 '+when;
 }
 return {label:{en:'Wallet balance',zh:'钱包余额'},amount:{en:amount,zh:amount},read:{en,zh}};
}

function decide(row,account,forecasts,at){
 const consent=row.state==='needs_consent'||['denied','unset'].includes(row.consent)||row.reason?.code==='consent_changed';
 // A subscription's reading kept through a timeout is old, not failed, while the row is only stale.
 const timedOut=row.state==='stale'&&!!account.subscriptionRef&&account.valueState==='retained'&&account.lastFailure?.code==='timeout';
 const failed=!timedOut&&(['failed','needs_keychain','needs_action'].includes(row.state)||!!account.lastFailure&&account.lastFailure.code!=='ok');
 // D943: with nothing for the user to do, a kept reading stays as an old one after any other failure too, but is not usable.
 const cause=row.state!=='needs_keychain'&&account.lastFailure&&account.lastFailure.code!=='ok'?account.lastFailure.code:row.reason?.code;
 const keptOld=failed&&!consent&&account.valueState==='retained'&&!USER_MUST_ACT.has(cause);
 const old=observed=>ms(observed)+STALE<=at,current=account.valueState==='current';
 const admitted=account.valueState==='retained'||!failed&&(row.state==='fresh'||row.state==='stale');
 const fresh=row.reason?.code!=='estimated'&&current&&before(at,account.freshUntil)&&!old(account.observedAt);
 const recentRetained=!timedOut&&row.reason?.code!=='estimated'&&account.valueState==='retained'&&ms(account.observedAt)<=at&&!old(account.observedAt);
 const windows=(account.windows??[]).map(wire=>{
  const left=wire.remainingPercent,forecast=forecasts.find(f=>f.windowId===wire.id),full=wire.full===true;
  const count=wire.role==='monthly'&&wire.limitKey==='mcp';
  const w={wire,forecast,left,full,count,plan:!count&&!(wire.modelScope?.models?.length>0)&&wire.poolKey==='main',horizon:left===0?0:Infinity,
   shown:!consent&&admitted&&left!==null&&left!==undefined&&before(at,wire.displayUntil)};
  if(!w.shown)return {...w,left:Infinity,horizon:Infinity};
  const out=ms(forecast?.runsOutAt),reset=ms(wire.resetsAt);
  w.state=keptOld?'stale':failed?'failed':recentRetained&&!old(wire.observedAt)?'normal':
   !fresh||!wire.current||!(ms(wire.validUntil)>at)||old(wire.observedAt)?'stale':left<=0&&!full?'used_up':
   !full&&forecast?.basis!=='none'&&reset>at&&out>at&&out<reset?'runs_out':'normal';
  if(w.state==='runs_out')w.horizon=out;
  return w;
 });
 const compare=(a,b)=>a===b?0:a<b?-1:1;
 const tighter=(a,b)=>compare(a.horizon,b.horizon)||compare(a.left,b.left);
 const usable=w=>w.shown&&!w.full;
 const plan=windows.filter(w=>w.plan&&w.shown),hard=plan.filter(w=>!w.full),api=account.kind==='api';
 // Of two used-up windows the one that comes back last; an unknown reset is later than any known one.
 const returns=w=>ms(w.wire.resetsAt)||Infinity;
 const limits=(a,b)=>tighter(a,b)||(a.left<=0?compare(returns(b),returns(a)):0)||Number(b.state==='used_up')-Number(a.state==='used_up');
 const rank=(a,b)=>Number(usable(b))-Number(usable(a))||(usable(a)?limits(a,b):tighter(a,b));
 const limiting=[...hard].sort(limits)[0];
 const balance=!consent&&before(at,account.credits?.displayUntil)?account.credits?.balance??null:null;
 const room=api?balance>0:plan.length>0&&hard.every(w=>w.left>0),payAsYouGo=api?room:plan.some(w=>w.full&&w.left<=0);
 const shown=windows.filter(w=>w.shown);
 const placeholder=account.route==='unknown'&&!!account.lastFailure;
 const state=consent?'consent':keptOld&&(shown.length||balance!==null)?'stale':failed&&!keptOld&&(account.valueState!=='none'||placeholder)?'failed':account.valueState==='none'||!shown.length&&balance===null?'none':!fresh&&!recentRetained?'stale':
  api&&balance!==null&&!room?'used_up':limiting?.state??'normal';
 const age=at-ms(account.observedAt);
 const countOnly=!api&&plan.length===0&&shown.some(w=>w.count);
 const readingUsable=!countOnly&&!failed&&!['consent','none'].includes(state)&&(fresh||age>=0&&age<=HOUR);
 const short=w=>['session','daily'].includes(w.wire.role)||w.wire.role==='other'&&w.wire.durationSeconds!=null&&w.wire.durationSeconds<=86_400;
 // The plan's own reading of a column, as in Go: the five hours or the week, then the month, then the first to stop the user.
 const own=group=>(plan.find(w=>w.wire.role===(group?'session':'weekly'))??(group?undefined:plan.find(w=>w.wire.role==='monthly'))??
  plan.filter(w=>short(w)===group).sort(rank)[0])?.wire.id;
 const chosen=[true,false].map(group=>{
  const options=windows.filter(w=>short(w)===group),primary=options.filter(w=>w.plan).sort(rank)[0];
  if(!primary)return;
  const scoped=options.filter(w=>!w.plan&&!w.count&&usable(w)&&w.left>0&&rank(w,primary)<0).sort(rank)[0];
  return scoped?{...scoped,planWindowId:own(group)}:primary;
 });
 const tightest=chosen.filter(w=>w&&usable(w)).sort(tighter)[0];
 const horizon=Math.min(Infinity,...hard.filter(w=>w.state==='runs_out').map(w=>w.horizon)),strength=Math.min(100,...hard.map(w=>w.left));
 const late=horizon===Infinity?0:Math.max(0,9_999_999_999_999-horizon),said=headline(windows,current,at);
 const words=consent?undefined:wallet(account,at);
 return {...(said?{headline:said}:{}),...(words?{balance:words}:{}),state,available:readingUsable&&room,payAsYouGo,readingUsable,
  order:`${Number(payAsYouGo)}${Number(api)}${String(late).padStart(13,'0')}${(100-strength).toFixed(2).padStart(6,'0')}`,
  ...(limiting?{limitingWindowId:limiting.wire.id}:{}),...(tightest?{tightestWindowId:tightest.wire.id}:{}),
  cells:chosen.map(w=>w&&state!=='none'?{windowId:w.wire.id,...(w.plan?{}:{scoped:true,...(w.planWindowId?{planWindowId:w.planWindowId}:{})})}:{}),
  windows:shown.map(w=>({id:w.wire.id,state:w.state,...(w.state==='runs_out'?{runsOutAt:new Date(w.horizon).toISOString()}:{})}))};
}

/** Without `now` the timeline starts before every clock in the reading, so a scenario may set the page clock anywhere. */
export function quotaTimeline(row,account,forecasts=[],now){
 const read=readAt(account),midnight=Number.isFinite(read)?[Date.parse(day(read)+'T00:00:00Z')+24*HOUR]:[]; // the read time takes its day from here on
 const instants=[...midnight,ms(account.observedAt),ms(account.observedAt)+STALE,ms(account.observedAt)+HOUR+1,ms(account.freshUntil),ms(account.credits?.displayUntil),
  ...(account.windows??[]).flatMap(w=>[ms(w.observedAt)+STALE,ms(w.validUntil),ms(w.displayUntil),ms(w.resetsAt)]),...forecasts.map(f=>ms(f.runsOutAt))]
  .filter(at=>at>(now??-Infinity)).sort((a,b)=>a-b);
 const timeline=[decide(row,account,forecasts,now??(instants[0]??0)-1)];
 for(const at of instants){
  const next=decide(row,account,forecasts,at),{from:_,...last}=timeline.at(-1);
  if(JSON.stringify(next)!==JSON.stringify(last))timeline.push({from:new Date(at).toISOString(),...next});
 }
 return timeline;
}

export function withQuotaDisplay(value){
 const data=structuredClone(value),empty={valueState:'none',windows:[]};
 for(const row of data.projection.rows){
  delete row.quotaDisplay;
  if(!row.accounts.length)row.quotaDisplay=quotaTimeline(row,empty);
  for(const account of row.accounts){
   if(account.lastFailure){
    const {code,at,action}=account.lastFailure;
    account.lastFailure={...failed(row.id,code,at),action};
   }
   const forecasts=(data.details?.forecasts??[]).filter(f=>f.source===row.id&&f.subscriptionRef===account.subscriptionRef);
   // Go's full window fact and its "full" pace are one fact (rows/values.go).
   for(const w of account.windows)if(forecasts.some(f=>f.windowId===w.id&&f.pace==='full'))w.full=true;
   account.quotaDisplay=quotaTimeline(row,account,forecasts);
  }
 }
 return data;
}
