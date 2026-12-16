// SPDX-License-Identifier: MIT
// Test only. The page draws Go's display object (cli/internal/rows/quota_display.go) and decides nothing, but most web
// scenarios are a Go capture with hand-changed clocks and values. This adds the object such a reading would have.
// unit/q2-quota-display.test.mjs holds it to Go's own table (cli/internal/rows/testdata/quota-display.json).
const MINUTE=60_000,HOUR=60*MINUTE,STALE=10*MINUTE;
const ms=value=>value?Date.parse(value):NaN;
const before=(at,value)=>!(ms(value)<=at); // an absent clock never passes

function decide(row,account,forecasts,at){
 const consent=row.state==='needs_consent'||['denied','unset'].includes(row.consent)||row.reason?.code==='consent_changed';
 const failed=['failed','needs_keychain','needs_action'].includes(row.state)||!!account.lastFailure&&account.lastFailure.code!=='ok';
 const old=observed=>ms(observed)+STALE<=at,current=account.valueState==='current';
 const admitted=account.valueState==='retained'||!failed&&(row.state==='fresh'||row.state==='stale');
 const fresh=row.reason?.code!=='estimated'&&current&&before(at,account.freshUntil)&&!old(account.observedAt);
 const windows=(account.windows??[]).map(wire=>{
  const left=wire.remainingPercent,forecast=forecasts.find(f=>f.windowId===wire.id),full=wire.full===true;
  const w={wire,left,full,plan:!(wire.modelScope?.models?.length>0)&&wire.poolKey==='main',horizon:left===0?0:Infinity,
   shown:!consent&&admitted&&left!==null&&left!==undefined&&before(at,wire.displayUntil)};
  if(!w.shown)return {...w,left:Infinity,horizon:Infinity};
  const out=ms(forecast?.runsOutAt),reset=ms(wire.resetsAt);
  w.state=failed?'failed':!fresh||!wire.current||!(ms(wire.validUntil)>at)||old(wire.observedAt)?'stale':left<=0&&!full?'used_up':
   !full&&forecast?.basis!=='none'&&reset>at&&out>at&&out<reset?'runs_out':'normal';
  if(w.state==='runs_out')w.horizon=out;
  return w;
 });
 const compare=(a,b)=>a===b?0:a<b?-1:1;
 const tighter=(a,b)=>compare(a.horizon,b.horizon)||compare(a.left,b.left);
 const usable=w=>w.shown&&!w.full,rank=(a,b)=>Number(usable(b))-Number(usable(a))||tighter(a,b);
 const plan=windows.filter(w=>w.plan&&w.shown),hard=plan.filter(w=>!w.full),api=account.kind==='api';
 // Of two used-up windows the one that comes back last; an unknown reset is later than any known one.
 const returns=w=>ms(w.wire.resetsAt)||Infinity;
 const limiting=[...hard].sort((a,b)=>tighter(a,b)||(a.left<=0?compare(returns(b),returns(a)):0)||Number(b.state==='used_up')-Number(a.state==='used_up'))[0];
 const balance=!consent&&before(at,account.credits?.displayUntil)?account.credits?.balance??null:null;
 const room=api?balance>0:plan.length>0&&hard.every(w=>w.left>0),payAsYouGo=api?room:plan.some(w=>w.full&&w.left<=0);
 const shown=windows.filter(w=>w.shown);
 const state=consent?'consent':failed?'failed':account.valueState==='none'||!shown.length&&balance===null?'none':!fresh?'stale':
  api&&balance!==null&&!room?'used_up':limiting?.state??'normal';
 const age=at-ms(account.observedAt);
 const readingUsable=!['consent','failed','none'].includes(state)&&(fresh||age>=0&&age<=HOUR);
 const hasPlanValue=api?balance!==null:plan.length>0;
 const available=readingUsable&&room;
 const expiredPlan=api?ms(account.credits?.displayUntil)<=at:windows.some(({plan,wire})=>
  plan&&ms(wire.displayUntil)<=at&&wire.remainingPercent!=null);
 const expired=!failed&&(!hasPlanValue&&expiredPlan||state==='stale'&&!readingUsable&&age>HOUR);
 const availabilityNotice=available||consent?undefined:state==='used_up'?
  {priority:1,heading:{en:'Nothing available right now',zh:'现在没有能用的订阅'}}:expired?
  {priority:3,showWithAvailable:true,heading:{en:'Readings are out of date',zh:'读数已过期'},
   detail:{en:'Updates after the next successful read.',zh:'下次成功读取后更新'}}:
  {priority:2,heading:{en:'Quota availability is unknown',zh:'暂不清楚哪些订阅可用'}};
 const short=w=>['session','daily'].includes(w.wire.role)||w.wire.role==='other'&&w.wire.durationSeconds!=null&&w.wire.durationSeconds<=86_400;
 const chosen=[true,false].map(group=>{
  const options=windows.filter(w=>short(w)===group),primary=options.filter(w=>w.plan).sort(rank)[0];
  return primary&&(options.filter(w=>!w.plan&&usable(w)&&rank(w,primary)<0).sort(rank)[0]??primary);
 });
 const tightest=chosen.filter(w=>w&&usable(w)).sort(tighter)[0];
 const horizon=Math.min(Infinity,...hard.filter(w=>w.state==='runs_out').map(w=>w.horizon)),strength=Math.min(100,...hard.map(w=>w.left));
 const late=horizon===Infinity?0:Math.max(0,9_999_999_999_999-horizon);
 return {state,available,payAsYouGo,readingUsable,
  order:`${Number(payAsYouGo)}${Number(api)}${String(late).padStart(13,'0')}${(100-strength).toFixed(2).padStart(6,'0')}`,
  ...(limiting?{limitingWindowId:limiting.wire.id}:{}),...(tightest?{tightestWindowId:tightest.wire.id}:{}),
  cells:chosen.map(w=>w&&state!=='none'?{windowId:w.wire.id,...(w.plan?{}:{scoped:true})}:{}),
  windows:shown.map(w=>({id:w.wire.id,state:w.state,...(w.state==='runs_out'?{runsOutAt:new Date(w.horizon).toISOString()}:{})})),
  ...(availabilityNotice?{availabilityNotice}:{})};
}

/** Without `now` the timeline starts before every clock in the reading, so a scenario may set the page clock anywhere. */
export function quotaTimeline(row,account,forecasts=[],now){
 const instants=[ms(account.observedAt)+STALE,ms(account.observedAt)+HOUR+1,ms(account.freshUntil),ms(account.credits?.displayUntil),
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
   const forecasts=(data.details?.forecasts??[]).filter(f=>f.source===row.id&&f.subscriptionRef===account.subscriptionRef);
   // Go's full window fact and its "full" pace are one fact (rows/values.go).
   for(const w of account.windows)if(forecasts.some(f=>f.windowId===w.id&&f.pace==='full'))w.full=true;
   account.quotaDisplay=quotaTimeline(row,account,forecasts);
  }
 }
 return data;
}
