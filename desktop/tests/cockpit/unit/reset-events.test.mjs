// SPDX-License-Identifier: MIT
// b8-owner-73 / D466: one reset message reads the same on every surface. A confirmation names its announcement and replaces it;
// the one dot and the card speak for the newest phase, so an older confirmed event never turns a newer announcement solid.
import test from 'node:test';
import assert from 'node:assert/strict';
import {shownEvent,withoutConfirmedAnnouncements,confirmedAnnouncementIds} from '../../../cockpit/.tmp/compiled/src/reset-events.js';

const ev=(id,status,publishedAt,extra={})=>({version:1,id,rowId:'codex',provider:'openai',kind:'direct_reset',status,publishedAt,expiresAt:'2026-12-09T00:00:00Z',source:{kind:'publication',publicationId:'p'},...extra});

test('a confirmation that names its announcement replaces it',()=>{
 const a=ev('a','announced','2026-12-02T10:00:00Z'),c=ev('c','confirmed','2026-12-02T12:40:00Z',{confirms:'a',confirmedAt:'2026-12-02T12:40:00Z'}),other=ev('b','announced','2026-12-02T04:44:00Z');
 assert.deepEqual([...confirmedAnnouncementIds([a,c,other])],['a']);
 assert.deepEqual(withoutConfirmedAnnouncements([a,c,other]).map(e=>e.id),['c','b']);
 assert.deepEqual(withoutConfirmedAnnouncements([a,other]).map(e=>e.id),['a','b'],'no confirms, nothing is replaced');
});

test('one dot for several live events: the newest phase decides hollow or solid, not "any confirmed"',()=>{
 const older=ev('old','confirmed','2026-12-02T04:00:00Z',{confirmedAt:'2026-12-02T04:44:00Z'}),newer=ev('new','announced','2026-12-02T09:00:00Z');
 assert.equal(shownEvent([older,newer]).id,'new');assert.equal(shownEvent([older,newer]).status,'announced');
 assert.equal(shownEvent([newer,older]).id,'new','the order of the list does not matter');
 const laterConfirm=ev('c2','confirmed','2026-12-02T01:00:00Z',{confirmedAt:'2026-12-02T12:40:00Z'});
 assert.equal(shownEvent([laterConfirm,newer]).id,'c2','a confirmation is dated by its confirmation time');
});

test('a tie shows the confirmation, then the smaller id; nothing live shows nothing',()=>{
 const at='2026-12-02T09:00:00Z';
 assert.equal(shownEvent([ev('b','announced',at),ev('a','confirmed',at,{confirmedAt:at})]).id,'a');
 assert.equal(shownEvent([ev('z','announced',at),ev('y','announced',at)]).id,'y');
 assert.equal(shownEvent([]),null);
});
