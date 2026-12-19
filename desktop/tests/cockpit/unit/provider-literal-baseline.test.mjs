// SPDX-License-Identifier: MIT
// #1226: surfaces must not grow new quoted provider-id literals. The per-file counts in
// provider-literal-baseline.json may only shrink; run with --update to record a lower count.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';

const here=dirname(fileURLToPath(import.meta.url));
const repo=join(here,'../../../..');
const baselinePath=join(here,'provider-literal-baseline.json');
const PROVIDER_ID=/["'](claude|codex|zcode|zai|glm|kimi|antigravity|kiro|copilot|gemini|grok|cursor|minimax|deepseek|opencodego|opencode|amp|qwen|claude-code)["']/gi;
const SCOPES=[{dir:'desktop/cockpit/src/',ext:/\.(ts|js)$/},{dir:'desktop/native/',ext:/\.swift$/}];
const EXCLUDED_DIR=/(^|\/)([^/]*Tests?|Checks|Fixtures|fixtures|verification|generated|\.build|\.tmp|node_modules)\//;
const EXCLUDED_FILE=/(Tests?|\.generated|\.d)\.(swift|ts|js)$|\.test\.(ts|js)$/;

function scan(){
 const files=execFileSync('git',['ls-files','-z','--','desktop/cockpit/src','desktop/native'],{cwd:repo,encoding:'utf8',maxBuffer:1<<26}).split('\0').filter(Boolean);
 const counts={};
 for(const f of files){
  if(!SCOPES.some(s=>f.startsWith(s.dir)&&s.ext.test(f)))continue;
  if(EXCLUDED_DIR.test(f)||EXCLUDED_FILE.test(f))continue;
  const n=(readFileSync(join(repo,f),'utf8').match(PROVIDER_ID)||[]).length;
  if(n>0)counts[f]=n;
 }
 return Object.fromEntries(Object.entries(counts).sort(([a],[b])=>a<b?-1:1));
}

test('no new provider-id literals in cockpit and native surfaces (shrink-only baseline)',()=>{
 const baseline=JSON.parse(readFileSync(baselinePath,'utf8'));
 const now=scan();
 const init=process.env.PROVIDER_LITERAL_INIT?(writeFileSync(baselinePath,JSON.stringify(now,null,1)+'\n'),true):false;
 if(init)return;
 const grew=[];const shrunk=[];
 for(const [f,n] of Object.entries(now)){
  const was=baseline[f];
  if(was===undefined)grew.push(`${f}: new file with ${n} provider-id literal(s) (baseline 0)`);
  else if(n>was)grew.push(`${f}: ${n} provider-id literal(s), baseline ${was}`);
  else if(n<was)shrunk.push(f);
 }
 for(const f of Object.keys(baseline))if(!(f in now))shrunk.push(f);
 if(shrunk.length&&(process.argv.includes('--update')||process.env.PROVIDER_LITERAL_INIT)&&!grew.length){
  writeFileSync(baselinePath,JSON.stringify(now,null,1)+'\n');
  console.log(`provider-literal baseline lowered for ${shrunk.length} file(s)`);
  return;
 }
 assert.deepEqual(grew,[],'Provider ids must come from the provider descriptor, not new quoted literals. Remove them, or lower the baseline with: node --test desktop/tests/cockpit/unit/provider-literal-baseline.test.mjs --update');
 assert.deepEqual(shrunk,[],'Counts went down: record it with `node desktop/tests/cockpit/unit/provider-literal-baseline.test.mjs --update`');
});
