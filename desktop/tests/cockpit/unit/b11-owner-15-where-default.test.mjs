// SPDX-License-Identifier: MIT
// b11-owner-15: the 去向 page opens on 会话 (sessions), not 项目 (projects); the toggle stays and a choice made in the
// open cockpit is kept by the page (the deck's own state, which every repaint reads).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {where} from '../../../cockpit/study/rocket-r1/mfd-pages/where.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

globalThis.document??={documentElement:{}};
setLanguage('en');
const src=readFileSync(new URL('../../../cockpit/src/skins/rocket/prototype-deck.ts',import.meta.url),'utf8');

test('b11-owner-15 the 去向 page starts in the sessions view',()=>{
 assert.match(src,/uiWhere='time',uiProject/);
 assert.doesNotMatch(src,/uiWhere='proj'/);
});
test('b11-owner-15 the toggle keeps both choices and the sessions one is on by default',()=>{
 const key=where.optionKeys({range:'7d',where:'time',lang:'en',now:Date.now()},{now:Date.now(),accounts:[],models:[]})[0];
 assert.deepEqual([key.a.value,key.b.value,key.a.on,key.b.on],['proj','time',false,true]);
 const back=where.optionKeys({range:'7d',where:'proj',lang:'en',now:Date.now()},{now:Date.now(),accounts:[],models:[]})[0];
 assert.deepEqual([back.a.on,back.b.on],[true,false]);
});
test('b11-owner-15 the choice made on the key is the one the deck keeps',()=>{
 assert.match(src,/item\.id==='where'\)\{uiWhere=v\?\?\(uiWhere==='time'\?'proj':'time'\)/);
});
