// SPDX-License-Identifier: MIT
// Issue #4289: the calendar setting of the Mac (Buddhist, Hebrew, Islamic, Persian) numbers other years and months. Figures
// and dates of the app take their parts from Calendar.modelPlan (ModelPlanDock/Logic/ModelPlanCalendar.swift), so no other
// product Swift file may name the Mac's calendar. It runs without a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../../../',import.meta.url));
const ROOTS=['desktop/native','clients/swift'];
// Tests, check programs and build tooling are not the app.
const SKIP_DIRS=/^(node_modules|\.build|\.tmp|\.swiftpm|DerivedData|Tests|tools|verification)$|Checks$|Tests$/;
// The one exception: the About views write their date with a system formatter, which keeps the Mac's calendar.
const ALLOWED={'desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsNativeRow.swift':['let calendar = Calendar.current']};
const MAC_CALENDAR=[
 /\b(?:NS)?Calendar\s*\.\s*(?:current|autoupdatingCurrent)\b/,
 /\b\w*calendar\w*\s*[:=]\s*\.(?:current|autoupdatingCurrent)\b/i,
 /:\s*(?:NS)?Calendar\??\s*=\s*\.(?:current|autoupdatingCurrent)\b/,
 /\.current\s*\.\s*calendar\b/,
];

/** The code lines of a Swift source that name the Mac's calendar; comments do not count. */
export function offenders(text){
 const code=text.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(?<!:)\/\/.*$/gm,'');
 return code.split('\n').map(line=>line.trim()).filter(line=>MAC_CALENDAR.some(pattern=>pattern.test(line)));
}
function* walk(dir){
 for(const entry of readdirSync(dir,{withFileTypes:true})){
  if(entry.isDirectory()){if(!SKIP_DIRS.test(entry.name))yield* walk(join(dir,entry.name));}
  else if(entry.name.endsWith('.swift'))yield join(dir,entry.name);
 }
}

test('#4289 control: the scanner sees every spelling of the Mac calendar and leaves the fixed one alone',()=>{
 for(const line of [
  'let month = Calendar.current.component(.month, from: date)',
  'let calendar = Calendar.autoupdatingCurrent',
  'var cal = NSCalendar.current',
  'static func key(_ date: Date, calendar: Calendar = .current) -> String {',
  'func key(_ date: Date, in zone: Calendar = .autoupdatingCurrent) {}',
  'let text = words(date, calendar: .current)',
  'formatter.calendar = .current',
  'let mine = Locale.current.calendar',
 ])assert.deepEqual(offenders(line),[line],line);
 for(const line of [
  'let parts = Calendar.modelPlan.dateComponents([.month, .day], from: date)',
  'func reset(calendar: Calendar = .modelPlan) {}',
  'var calendar = modelPlan(of: .current)',
  'value.timeZone = .current',
  'if member.account.valueState == .current {}',
  '/// Not Calendar.current: see issue #4289.',
 ])assert.deepEqual(offenders(line),[],line);
});
test('#4289 no product Swift file takes a date apart with the Mac calendar',()=>{
 const files=ROOTS.flatMap(dir=>[...walk(join(root,dir))]),hits=[],allowed={};
 assert.ok(files.length>300,'scan found too few files');
 for(const file of files){
  const rel=relative(root,file);
  for(const line of offenders(readFileSync(file,'utf8'))){
   if(ALLOWED[rel]?.includes(line))(allowed[rel]??=[]).push(line);
   else hits.push(rel+': '+line);
  }
 }
 assert.deepEqual(hits,[],'use Calendar.modelPlan (Gregorian, the Mac\'s time zone and first weekday), not the Mac\'s calendar:\n'+hits.join('\n'));
 assert.deepEqual(allowed,ALLOWED,'an allowed line is gone or written twice: keep ALLOWED true');
});
