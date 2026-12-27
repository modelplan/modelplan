// SPDX-License-Identifier: MIT
// AUD-07: a Copilot limit that may run over is "full" at 100%, not used up, also for an unbound reading (no subscription
// ref, so no per-subscription forecast). The fact rides on the wire window.
import test from 'node:test';
import assert from 'node:assert/strict';
import {windowIsFull,deckWindow} from '../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js';
import {sample} from '../fixture.mjs';

globalThis.document??={documentElement:{}};
const now=Date.now();
function unboundCopilot(full){
 const data=sample(),row=data.projection.rows[0],account=row.accounts[0],window=account.windows[0];
 account.subscriptionRef=null;account.valueState='current';
 Object.assign(window,{remainingPercent:0,current:true,validUntil:new Date(now+3600e3).toISOString(),resetsAt:new Date(now+864e5).toISOString()});
 if(full===undefined)delete window.full;else window.full=full;
 return {data,row,account,window};
}
test('AUD-07 the window fact makes an unbound reading full without any forecast',()=>{
 const a=unboundCopilot(true);
 assert.equal(windowIsFull(a.data,a.row.id,a.account,a.window,now),true);
 const b=unboundCopilot();
 assert.equal(windowIsFull(b.data,b.row.id,b.account,b.window,now),false);
 // a lapsed observation is not current, so it is not full either
 a.window.validUntil=new Date(now-1000).toISOString();
 assert.equal(windowIsFull(a.data,a.row.id,a.account,a.window,now),false);
});
