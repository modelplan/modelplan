// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, appendFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const references = {
  CodexBar: 'steipete/CodexBar', Pulse: 'qunqin24/Pulse', TokenMonitor: 'Javis603/token-monitor',
  ccusage: 'ccusage/ccusage', Tokei: 'cclank/tokei', ZCode: 'zai-org/ZCode', OpenUsage: 'robinebers/openusage',
};
// The expectations are counts from upstream tests and hand oracles at reviewed commits.
// When a test changes upstream, review the corresponding oracle alongside any drift.
const pulseParsing = 'Tests/PulseTests/SessionLogReadersParsingTests.swift';
export const cases = [
  {provider:'zai',app:'ccusage',pkg:'speed',files:['rust/adapters/zcode/src/loader.rs'],
    expected:{sessions:1,models:['GLM-5.3'],tokens:{total:110}}},
  {provider:'opencodego',app:'Tokei',pkg:'speed',files:['tests/test_opencode_sqlite.py'],
    expected:{sessions:1,models:['claude-sonnet-4.6'],tokens:{total:122}}},
  {provider:'kimi',app:'ccusage',pkg:'localusage',files:['rust/adapters/kimi/src/loader.rs'],rustLiteral:'loads_kimi_code_usage_record_format',extension:'jsonl',
    expected:{sessions:1,models:['kimi-for-coding'],tokens:{input:3064,output:76,cacheRead:14848,cacheWrite:0}}},
  {provider:'grok',app:'CodexBar',pkg:'localusage',files:['Tests/CodexBarTests/GrokLocalSessionScannerTests.swift'],grokTurns:true,
    expected:{sessions:1,models:['grok-fixture-primary','grok-fixture-secondary'],tokens:{total:5000}}},
  {provider:'claude',app:'ccusage',pkg:'speed',files:['rust/adapters/claude/src/load/tests.rs'],rustLiteral:'keeps_most_complete_duplicate_usage_entry',extension:'jsonl',
    expected:{sessions:1,models:['claude-opus-4-6'],tokens:{input:100,output:250}}},
  {provider:'droid',app:'Pulse',pkg:'localusage',files:[pulseParsing],swiftRaw:'droidThinkingWithoutCacheIsPartial',extension:'json',
    expected:{sessions:2,models:['m'],tokens:{input:200,output:40}},
    comparison:{
      sha256:'db6a8461ad87f8b4a5a859d6308a97e7604c20be62e4fbd9e2244ed0d4ac52a9',
      expected:{sessions:2,models:[],tokens:{input:200,output:40}},
      reason:'Droid settings name the current model only. Historical session totals stay unallocated (docs/readers/droid.md).',
    }},
  {provider:'gemini',app:'Pulse',pkg:'localusage',files:[pulseParsing],literal:'geminiSessionShape',extension:'json',
    expected:{sessions:1,models:['gemini-2.5-pro'],tokens:{output:50,cacheRead:60}}},
  {provider:'qwen',app:'Pulse',pkg:'localusage',files:[pulseParsing],literal:'qwenMetadata',extension:'jsonl',
    expected:{sessions:1,models:['qwen3-coder'],tokens:{output:25,cacheRead:30}}},
  {provider:'amp',app:'Pulse',pkg:'localusage',files:[pulseParsing],literal:'ampReconciliation',extension:'json',
    expected:{sessions:1,models:['gpt-5'],tokens:{input:150,output:15}},
    comparison:{
      sha256:'2cdd86f5dfbc0db63a44cf9b5b07252e63bcd48926069a4b3b7922f2d9620630',
      expected:{sessions:1,models:['gpt-5'],tokens:{input:100,output:10}},
      reason:'The Amp ledger covers message 7. Pulse adds message 8, but an unmatched message alone cannot establish another call (docs/readers/amp.md).',
    }},
  {provider:'antigravity', app:'ccusage', pkg:'localusage', files:['rust/adapters/antigravity/src/loader/tests.rs'],
    expected:{sessions:1,models:['gemini-2.5-pro'],tokens:{input:4,output:6}}},
  {provider:'codex', app:'ccusage', pkg:'speed', files:['rust/crates/ccusage/tests/fixtures/codex/issue_1970.jsonl'],
    expected:{sessions:1,models:['gpt-5'],tokens:{total:1010}}},
  {provider:'codex', app:'CodexBar', pkg:'speed', files:['parent','child'].map(name=>`Tests/CodexBarTests/Fixtures/CostUsage/Issue2037/archived-fork-33ce-3869/codex-home/archived_sessions/${name}.jsonl`),
    expected:{sessions:2,models:['fixture-model'],tokens:{total:15352834}},
    comparison:{
      sha256:'0010b41232bb7de5b26e7cf282fb02872e010257e76e25876a1af748d019fb03',
      expected:{sessions:2,models:['fixture-model'],tokens:{total:15309178}},
      reason:'CodexBar ORACLE.md sums stored last totals. Parent lines 41 and 76 and child line 138 add 43,656 with zero components and flat cumulative counters. Count input plus output once after fork deduplication.',
    }},
  {provider:'copilot', app:'ccusage', pkg:'localusage', files:['rust/adapters/copilot/tests/fixtures/session-state/session-receipts/events.jsonl'],
    expected:{sessions:1,models:['claude-sonnet-4.6','gpt-5.4'],tokens:{input:250,output:180,cacheRead:1600,cacheWrite:150}}},
];
// Shipped tool catalogue (cli/internal/rows/catalogue.go).
const providers = ['claude','codex','cursor','copilot','gemini','grok','kimi','zai','qwen','opencodego','kiro','amp','droid','antigravity','minimax','deepseek'];
function command(file,args,options={}) {
  return execFileSync(file,args,{encoding:'utf8',stdio:['ignore','pipe','inherit'],...options}).trim();
}
export function compare(expected, actual) {
  // Compare only the token buckets that the reference actually expects.
  const normalized = {sessions:actual.sessions,models:[...actual.models].sort(),tokens:Object.fromEntries(Object.keys(expected.tokens).map(key=>[key,actual.tokens[key]??null]))};
  return {status:JSON.stringify(normalized)===JSON.stringify({...expected,models:[...expected.models].sort()})?'MATCH':'DIFF',actual:normalized};
}
const cannotCompare = 'could not compare';

// Scope reviewed differences to the extracted files in order. A changed fixture
// goes back to the upstream oracle, even when the provider and test name agree.
export function compareFixture(c, paths, actual) {
  if (!c.comparison) return compare(c.expected, actual);
  const digest = createHash('sha256');
  for (const path of paths) digest.update(readFileSync(path)).update('\0');
  if (digest.digest('hex') !== c.comparison.sha256) return compare(c.expected, actual);
  const {expected, reason} = c.comparison;
  return {...compare(expected, actual), target:expected, reason};
}

export function issueBody(findings) {
  return ['Weekly reader fixture differences', ...findings.map(result => {
    const header = `\nProvider: ${result.provider}\nReference app: ${result.app}\nUpstream commit: ${result.commit ?? 'unavailable'}`;
    if (result.status === cannotCompare) return `${header}\nStatus: ${cannotCompare} (${result.reason})`;
    const target = result.target ? `\nComparison target: ${JSON.stringify(result.target)}\nReason: ${result.reason}` : '';
    return `${header}\nReference output: ${JSON.stringify(result.expected)}${target}\nModelPlan output: ${JSON.stringify(result.actual)}`;
  })].join('\n');
}
export function runFixture(c,paths,output) {
  rmSync(output, { force: true });
  const { GH_TOKEN, GITHUB_TOKEN, ...fixtureEnv } = process.env;
  command('go',['test',`./internal/${c.pkg}`,'-run','^TestWeeklyReaderFixture$','-count=1'],{cwd:join(repo,'cli'),env:{...fixtureEnv,WEEKLY_READER_PROVIDER:c.provider,WEEKLY_READER_FILES:JSON.stringify(paths),WEEKLY_READER_OUTPUT:output}});
  const actual=JSON.parse(readFileSync(output,'utf8'));
  // Only bounded model identifiers and numeric counters may leave the workspace.
  actual.models=actual.models.map(id=>/^[A-Za-z0-9][A-Za-z0-9._:+/@\[\]-]{0,159}$/.test(id)?id:'unknown');
  return compareFixture(c,paths,actual);
}
// A difference is a result of the job; an entry that could not be compared is a failure of the run.
export function exitStatus(results) {
  return results.some(result => result.status === cannotCompare) ? 1 : 0;
}
export function publishDiffs(findings, dryRun, log = console.log) {
  if (!findings.length) return;
    const body=issueBody(findings);
    if(dryRun) {log(body);return;}
    const title='Weekly reader fixture differences';
    const issues=JSON.parse(command('gh',['issue','list','--state','open','--label','ready:ao','--search',`${title} in:title`,'--json','number,title'],{cwd:repo}));
    const existing=issues.find(issue=>issue.title===title);
    command('gh',existing?['issue','edit',String(existing.number),'--body',body]:['issue','create','--title',title,'--label','ready:ao','--body',body],{cwd:repo});
}
function extractFixtures(c, checkout, workspace) {
  const paths = c.files.map(path => join(checkout, path));
  if (!paths.every(existsSync)) throw new Error('Reference fixture file missing');
  let fixtures=paths;
  if (c.literal) {
    // Swift's multiline literal is the exact JSON passed to the reference reader.
    const source=readFileSync(paths[0],'utf8').split(`func ${c.literal}()`)[1];
    const test=source?.split('@Test')[0];
    const literal=test?.match(/try Self\.write\(\s*"""\s*\n([\s\S]*?)\n\s*"""/);
    if (!literal) throw new Error(`Reference fixture shape changed: ${c.app} ${c.provider}`);
    const path=join(workspace,`${c.provider}.${c.extension}`);
    writeFileSync(path,literal[1].split('\n').map(line=>line.trimStart()).join('\n')+'\n');
    fixtures=[path];
  }
  if (c.rustLiteral || c.swiftRaw) {
    const name=c.rustLiteral||c.swiftRaw;
    const source=readFileSync(paths[0],'utf8').split(`${c.rustLiteral?'fn':'func'} ${name}()`)[1];
    const test=source?.split(c.rustLiteral?'#[test]':'@Test(')[0];
    const literals=[...(test||'').matchAll(/#"(\{[^\n]*\})"#/g)].map(m=>m[1]);
    if(!literals.length) throw new Error(`Reference fixture shape changed: ${c.app} ${c.provider}`);
    fixtures=[];
    for(const [index,body] of (c.extension==='jsonl'?[literals.join('\n')]:literals).entries()) {
      const path=join(workspace,`${c.provider}-${index}.${c.extension}`);
      writeFileSync(path,body+'\n');fixtures.push(path);
    }
  }
  if(c.grokTurns) {
    const source=readFileSync(paths[0],'utf8').split('func `usage file turns count tokens the signals file has compacted away`')[1];
    const test=source?.split('@Test')[0];
    const timestamp = test?.match(/let now = Date\(timeIntervalSince1970: ([0-9_]+)\)/)?.[1];
    if (!timestamp) throw new Error('Reference Grok fixture timestamp changed');
    const endedAt = new Date(Number(timestamp.replaceAll('_',''))*1000).toISOString().replace('Z','176+00:00');
    const turns=[...(test||'').matchAll(/\(now, ([0-9]+), "([A-Za-z0-9._-]+)"\)/g)].map((m,index)=>({turnNumber:index+1,endedAt,totalTokens:Number(m[1]),costUsdTicks:10000000000,primaryModelId:m[2],modelUsage:{[m[2]]:{totalTokens:Number(m[1]),costUsdTicks:10000000000}}}));
    if(!turns.length) throw new Error('Reference Grok fixture shape changed');
    const path=join(workspace,'grok.json');
    writeFileSync(path,JSON.stringify({sessionId:'session-a',turns}));fixtures=[path];
  }
  return fixtures;
}

function main() {
  const dryRun=process.argv.includes('--dry-run');
  const supplied=process.argv.find(a=>a.startsWith('--references='))?.slice(13);
  const workspace=mkdtempSync(join(process.env.RUNNER_TEMP||tmpdir(),'weekly-reader-'));
  const clones={}; const commits={}; const results=[];
  try {
    for (const [app,slug] of Object.entries(references)) {
      const path=supplied?resolve(supplied,slug.split('/')[1]):join(workspace,app);
      try {
        if (!supplied) command('git',['clone','--depth','1',`https://github.com/${slug}.git`,path]);
        commits[app] = command('git',['-C',path,'rev-parse','HEAD']);
        clones[app] = path;
      } catch {
        // Each mapped case for this app will report its unavailable checkout.
      }
    }
    for (const c of cases) {
      let reason = 'reference checkout unavailable';
      try {
        if (!commits[c.app]) throw new Error(reason);
        reason = 'fixture extraction failed';
        const fixtures = extractFixtures(c, clones[c.app], workspace);
        reason = 'fixture reader did not produce a comparable result';
        const result = runFixture(c, fixtures, join(workspace, 'output.json'));
        results.push({ ...c, ...result, commit: commits[c.app] });
      } catch {
        results.push({ ...c, status: cannotCompare, reason, commit: commits[c.app] });
      }
    }
    const summary=['## Weekly reader fixture comparison','',...Object.entries(commits).map(([app,sha])=>`- ${app}: ${sha}`),'',...providers.map(provider=>{
      const checks=results.filter(r=>r.provider===provider);
      const status=checks.some(r=>r.status==='DIFF')?'DIFF':checks.some(r=>r.status===cannotCompare)?cannotCompare:checks.some(r=>r.status==='MATCH')?'MATCH':'SKIP';
      return `- ${provider}: ${status}${checks.length?' ('+checks.map(c=>`${c.app} ${c.status}${c.reason ? ` (${c.reason})` : ''}`).join(', ')+')':' (no mapped reference fixture)'}`;
    })].join('\n');
    console.log(summary);
    if(process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,summary+'\n');
    publishDiffs(results.filter(result => result.status !== 'MATCH'), dryRun);
    // Set only after publishing, so a lost entry turns the run red without losing the others.
    process.exitCode = exitStatus(results);
  } finally {rmSync(workspace,{recursive:true,force:true});}
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) main();
