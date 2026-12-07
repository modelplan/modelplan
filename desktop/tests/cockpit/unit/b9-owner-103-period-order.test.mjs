// SPDX-License-Identifier: MIT
// b9-owner-103: the lever cards follow the selected period: pinned first, then that period's use, a model with none last.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {orderForPeriod} from '../../../cockpit/.tmp/compiled/src/model-order.js';
const names=list=>list.map(x=>x.id);
// The owner's 今天 screenshot: the engine's incoming order (7-day use) is Sol, Astra, Terra; Astra has nothing today.
const cards=[{id:'sol',today:206e6},{id:'astra',today:0},{id:'terra',today:11.8e6}];
const read=(pins={},live=new Set())=>x=>({pin:pins[x.id]??null,live:live.has(x.id),tokens:x.today});
test('b9-owner-103 an unused model goes after the used ones for the selected period',()=>{
 assert.deepEqual(names(orderForPeriod(cards,read())),['sol','terra','astra']);
});
test('b9-owner-103 pinned models come first in pin order, then the period order',()=>{
 assert.deepEqual(names(orderForPeriod(cards,read({astra:0}))),['astra','sol','terra']);
 assert.deepEqual(names(orderForPeriod(cards,read({terra:0,sol:1}))),['terra','sol','astra']);
});
test('b9-owner-103 a model running now still leads the unpinned, and equal use keeps the incoming order',()=>{
 assert.deepEqual(names(orderForPeriod(cards,read({},new Set(['terra'])))),['terra','sol','astra']);
 const tie=[{id:'a',today:0},{id:'b',today:0},{id:'c',today:5}];
 assert.deepEqual(names(orderForPeriod(tie,read())),['c','a','b']);
});
test('b9-owner-103 the deck reads the selected range, not a fixed 7-day figure, for the card order',()=>{
 const deck=readFileSync(new URL('../../../cockpit/src/prototype-deck.ts',import.meta.url),'utf8');
 assert.match(deck,/orderForPeriod\(shown,[^\n]*cardUsage\(data\?\.history,rangeNow\(\)\)|period=(?:scopedUse\(rangeNow\(\)\)\?\?)?cardUsage\(data\?\.history,rangeNow\(\)\)[\s\S]{0,200}orderForPeriod\(shown/);
});
