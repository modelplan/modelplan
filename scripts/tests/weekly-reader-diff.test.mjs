// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { publishDiffs, runFixture } from '../weekly-reader-diff.mjs';

test('altered session fixture produces DIFF and a dry-run issue body', () => {
  const dir=mkdtempSync(join(tmpdir(),'reader-diff-'));
  try {
    const path=join(dir,'session.jsonl');
    const output=join(dir,'output.json');
    const fixture=total=>[
      {timestamp:'2026-01-05T15:00:00Z',type:'session_meta',payload:{id:'synthetic-session'}},
      {timestamp:'2026-01-05T15:00:01Z',type:'turn_context',payload:{model:'gpt-5'}},
      {timestamp:'2026-01-05T15:00:02Z',type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{input_tokens:total,output_tokens:0,total_tokens:total},total_token_usage:{input_tokens:total,output_tokens:0,total_tokens:total}}}},
    ].map(JSON.stringify).join('\n');
    const c={provider:'codex',app:'ccusage',pkg:'speed',expected:{sessions:1,models:['gpt-5'],tokens:{total:10}}};
    writeFileSync(path,fixture(10));
    assert.equal(runFixture(c,[path],output).status,'MATCH');
    writeFileSync(path,fixture(11));
    const result=runFixture(c,[path],output);
    assert.equal(result.status,'DIFF');
    const printed=[];
    publishDiffs([{...c,...result,commit:'a'.repeat(40)}],true,body=>printed.push(body));
    assert.equal(printed.length,1);
    assert.equal(printed[0],`Weekly reader fixture differences\n\nProvider: codex\nReference app: ccusage\nUpstream commit: ${'a'.repeat(40)}\nReference output: {"sessions":1,"models":["gpt-5"],"tokens":{"total":10}}\nModelPlan output: {"sessions":1,"models":["gpt-5"],"tokens":{"total":11}}`);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
