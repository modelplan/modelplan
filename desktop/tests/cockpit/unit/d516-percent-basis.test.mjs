// SPDX-License-Identifier: MIT
// D516/D519 STANDARD 2.4: resource % is used and its title says so, never "left" (quota % is remaining by default).
import test from 'node:test';
import assert from 'node:assert/strict';
import {tables} from '../../../cockpit/shared/runtime/i18n.js';
import '../../../cockpit/shared/runtime/strings/plugins.js';

test('resource plugin: the title says used, never under a left header',()=>{
 assert.equal(tables['zh-CN']['plugin.resourcesTitle']??tables['zh-CN']['plugins.resourcesTitle'],'资源占用');
 const en=tables.en['plugin.resourcesTitle']??tables.en['plugins.resourcesTitle'];
 assert.doesNotMatch(en,/left|remain/i);assert.doesNotMatch(tables['zh-CN']['plugin.resourcesTitle']??tables['zh-CN']['plugins.resourcesTitle'],/剩/);
});
