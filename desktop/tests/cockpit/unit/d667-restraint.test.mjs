// SPDX-License-Identifier: MIT
// D667 (owner 2026-12-09): the ALERT lamp's memory: unread until the press that closes its list; a blink does not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCautionMemory} from '../../../cockpit/.tmp/compiled/src/caution-ack.js';

const NOW=Date.UTC(2026,11,9,12);

test('D667 the lamp memory: unread until the second press; a blink does not read; a new caution relights',()=>{
 const ref='0000000000000001',w='weekly:604800:main:main',stable=lvl=>JSON.stringify([ref,w,lvl]);
 const items=lvl=>[{id:stable(lvl)+'x',stable:stable(lvl),level:lvl,topic:'quota',member:ref,text:{en:'',zh:''}}];
 const read=new Map([[JSON.stringify([ref,w]),{resetAt:NOW+86400000,span:604800000}]]);
 const host={ids:[]},m=createCautionMemory(ids=>{host.ids=ids;});
 assert.equal(m.unread(),0,'dark with nothing lit');
 assert.equal(m.update(items('amber'),read,true),true);assert.equal(m.unread(),1);assert.deepEqual(host.ids,[]);
 assert.equal(m.peek(),stable('amber'));assert.equal(m.unread(),1,'peek (the first press) does not read');
 m.acknowledge();assert.equal(m.unread(),0,'the second press reads: the lamp goes dark');assert.equal(host.ids.length,1);
 m.update(items('amber'),read,true);assert.equal(m.unread(),0,'stays dark while nothing new arrives');
 m.update(items('red'),read,true);assert.equal(m.unread(),1,'a new (escalated) caution relights the lamp');
});
