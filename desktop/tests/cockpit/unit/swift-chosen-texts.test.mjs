// SPDX-License-Identifier: MIT
// #3314: tests of scripts/swift-texts.mjs, the check that a pull request adds no text that Swift chooses by itself. The
// script's head says what is counted and what is red. These tests use temporary repositories only: some runners of this
// suite have no history of this one. The check itself runs as its own step of repo-checks.yml.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { countChosen, declared, judge } from '../../../../scripts/swift-texts.mjs';

const APP = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
const ROWS = APP + 'CommunityUnboundDockRows.swift'; // hover card
const CARD = APP + 'EngineDockContentProvider.swift'; // hover card
const MENU = APP + 'CommunityMenuBar.swift'; // menus

// #3278: the whole two files count. Each exception has an exact budget, so a
// new word in an existing formatter fails too. No allowance for project,
// display, cardRowSecondLines, or any new function.
const presentationOnly = {
  [CARD]: {
    makeInput: [0, 'Vendor marks, ring order and admitted numeric inputs.'],
    recordNewsLook: [0, 'Records the pointer visit for the news clock.'],
    todayRow: [3, 'Today’s token and cost units and the running-session indicator.'],
    serviceStatus: [5, 'The connection to the engine and the empty menu.'],
    reserveLabel: [1, 'The heading of the reserve column.'],
    balanceLabel: [1, 'The heading of the money column.'],
    creditAmount: [1, 'The unit after a credit amount.'],
    currencyNote: [1, 'A missing currency unit on a money amount.'],
    resetPill: [5, 'The mark beside a public reset announcement.'],
    resetNotice: [3, 'The clock on that announcement.'],
    resetEventLinks: [3, 'Labels for the source links of an announcement.'],
    resetCountRow: [3, 'Reset inventory and its source details.'],
    lastKnownNote: [1, 'The mark of a kept balance or reset count while no engine card has arrived.'],
    sourceName: [9, 'Reader route names in diagnostics.'],
    windowSourceName: [1, 'The name of a window’s source.'],
    otherModelShort: [2, 'Recognizes an existing model label for the narrow column.'],
    numberedShort: [7, 'Fits numbered window names into that column.'],
    quotaLabel: [3, 'Fixed period headings for the dial.'],
  },
  [ROWS]: {
    display: [0, 'Binds the brand mark and the member’s supplied words.'],
    cardRowSecondLines: [0, 'Maps a supplied line to its typeface and colour.'],
    cardAgeOverAnHour: [0, 'Clock tick for the header ink.'],
    observationText: [1, 'Source attribution beside the observation clock.'],
    cardUpdatedText: [1, 'Elapsed time since the last update.'],
    cardRowDetails: [2, 'Countdowns to the supplied reset or expiry date.'],
    cardAdditionalRows: [6, 'Reserve layout and the expiry clock.'],
    reserveText: [5, 'Units on the reserve line.'],
    resetDetails: [1, 'The expiry clock for a one-time grant.'],
    resetDetail: [2, 'The reset clock and its zero crossing.'],
  },
};

function quotaChoices(source, exceptions) {
  const remaining = new Map(Object.entries(exceptions).map(([name, [count]]) => [name, count]));
  let total = 0;
  for (const block of source.split(/(?=^    (?:\w+ )*func \w+)/m)) {
    const name = block.match(/^    (?:\w+ )*func (\w+)/)?.[1];
    const count = countChosen(block);
    total += count;
    if (remaining.has(name)) remaining.set(name, remaining.get(name) - count);
  }
  assert.equal(total, countChosen(source), 'every choice must be counted');
  for (const [name, left] of remaining) {
    assert.equal(left, 0, name + ' · ' + exceptions[name][1]);
    total -= exceptions[name][0];
  }
  return total;
}

test('#3278: zero quota words chosen in the native provider and unbound rows', () => {
  for (const [file, exceptions] of Object.entries(presentationOnly)) {
    const source = readFileSync(new URL('../../../../' + file, import.meta.url), 'utf8');
    assert.equal(quotaChoices(source, exceptions), 0, file);
    assert.equal(quotaChoices(source + '\n    func added() { _ = WidgetCardText.usedUp }\n', exceptions), 1);
  }
});

const script = fileURLToPath(new URL('../../../../scripts/swift-texts.mjs', import.meta.url));

const word = (zh, name = 'a') => `let ${name} = english ? "x" : "${zh}"\n`;
const START = { [ROWS]: word('一') + word('二', 'b'), [CARD]: word('三') + word('四', 'b'), [MENU]: word('五') + word('六', 'b') };

/** A repository with one commit on main; `commit` writes files (null removes one) and returns the new commit. */
function repo(t, files = START) {
  const root = mkdtempSync(join(tmpdir(), 'swift-texts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const commit = changes => {
    for (const [file, source] of Object.entries(changes)) {
      if (source === null) { rmSync(join(root, file)); continue; }
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), source);
    }
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'change');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const base = commit(files);
  const branch = changes => { git('checkout', '-q', '--detach', base); return commit(changes); };
  // The queue's commit: the pull request's head merged onto what is ahead of it.
  const merge = (onto, head) => { git('checkout', '-q', '--detach', onto); git('merge', '-q', '--no-ff', '--no-edit', head); return git('rev-parse', 'HEAD'); };
  return { root, git, base, commit, branch, merge };
}

test('two changes that each remove or keep texts are green in either order and together (#3314)', t => {
  const r = repo(t);
  // Two removals in one surface: with a stored number this pair was red together.
  const one = r.branch({ [ROWS]: word('一') });
  const other = r.branch({ [CARD]: word('三') });
  // Kept: a text rewritten, one moved to another file of the surface, a comment added.
  const kept = r.branch({ [MENU]: '// "注释"\n' + word('改') + word('六', 'b'), [ROWS]: word('一'), [CARD]: START[CARD] + word('二', 'c') });
  for (const [first, second] of [[one, other], [other, one], [one, kept]]) {
    const ahead = r.merge(r.base, first);
    assert.deepEqual(judge(r.root, r.base, ahead, ''), []);
    if (second !== kept) assert.deepEqual(judge(r.root, ahead, r.merge(ahead, second), ''), []);
  }
  assert.deepEqual(judge(r.root, r.base, r.merge(r.merge(r.base, one), other), ''), []);
  assert.deepEqual(judge(r.root, r.base, kept, ''), []);
});

test('one more text is red, with the line it is green, and exceeding the limit is red (#3314)', t => {
  const r = repo(t);
  const more = r.branch({ [ROWS]: START[ROWS] + word('多', 'c') });
  const [line, ...rest] = judge(r.root, r.base, more, 'Closes #1\n');
  assert.match(line, /^hover card: 5 texts chosen in Swift, 4 at the base \(.*CommunityUnboundDockRows\.swift \+1\).*Swift-texts: \+1 hover card, <reason>$/);
  assert.deepEqual(rest, []);
  assert.deepEqual(judge(r.root, r.base, more, 'Closes #1\r\nSwift-texts: +1 hover card, until the engine sends it\r\n'), []);
  const limit = 'Swift-texts: +2 hover card, x';
  for (const head of [more, r.base, r.branch({ [ROWS]: word('一') })]) {
    assert.deepEqual(judge(r.root, r.base, head, limit), []);
  }
  const excess = r.branch({ [ROWS]: START[ROWS] + word('多', 'c') + word('四', 'd') + word('五', 'e') });
  assert.match(judge(r.root, r.base, excess, limit)[0], /says \+2, the surface changed by \+3/);
  const [other, ...restOfSurfaces] = judge(r.root, r.base, more, 'Swift-texts: +1 menus, x');
  assert.match(other, /^hover card: 5 texts/);
  assert.deepEqual(restOfSurfaces, []);
  // A table read is a choice too.
  const read = r.branch({ [MENU]: START[MENU] + 'let c = WidgetCardText.usedUp.value(language)\n' });
  assert.match(judge(r.root, r.base, read, '')[0], /^menus: 3 texts chosen in Swift, 2 at the base/);
});

test('a table member that hands back no words is no text (#3314)', t => {
  const r = repo(t);
  const asks = r.branch({ [MENU]: START[MENU] + 'if RunOutWording.textHex(level) != nil { use(AlertSentence.self, WidgetCardText.age(seconds), RunOutWording.tone, TEWidgetCardWords.timeLeft(resetsAt: at)) }\n' });
  assert.deepEqual(judge(r.root, r.base, asks, ''), []);
  // Words of the same tables still count.
  const words = r.branch({ [MENU]: START[MENU] + 'use(AlertSentence.unreadableMany(2), TEWidgetCardWords.peakNow(until: at))\n' });
  assert.match(judge(r.root, r.base, words, '')[0], /^menus: 4 texts chosen in Swift, 2 at the base/);
});

test('fewer texts in one surface do not pay for more in another (#3314)', t => {
  const r = repo(t);
  const moved = r.branch({ [ROWS]: word('一'), [MENU]: START[MENU] + word('二', 'c') });
  const [line, ...rest] = judge(r.root, r.base, moved, '');
  assert.match(line, /^menus: 3 texts chosen in Swift, 2 at the base/);
  assert.deepEqual(rest, []);
});

test('extensions count with their file, and a renamed listed file keeps its texts in the count (#3314)', t => {
  const r = repo(t);
  const extension = r.branch({ [ROWS.replace('.swift', '+Words.swift')]: word('多') });
  assert.match(judge(r.root, r.base, extension, '')[0], /CommunityUnboundDockRows\+Words\.swift \+1/);
  const split = r.branch({ [ROWS]: word('一'), [ROWS.replace('.swift', '+Words.swift')]: word('二') });
  assert.deepEqual(judge(r.root, r.base, split, ''), []);
  const removed = r.branch({ [ROWS]: null });
  assert.deepEqual(judge(r.root, r.base, removed, ''), []);
  // Renamed to a name no surface lists: still counted for this change, so only a growth is red, and the name is asked for.
  const code = Array.from({ length: 20 }, (_, i) => `let value${i} = ${i}\n`).join('');
  const long = repo(t, { ...START, [ROWS]: code + START[ROWS] });
  const away = (source, warnings = []) => [judge(long.root, long.base, long.branch({ [ROWS]: null, [APP + 'Elsewhere.swift']: source }), '', warnings), warnings];
  const [same, asked] = away(code + START[ROWS]);
  assert.deepEqual(same, []);
  assert.match(asked.join(), /CommunityUnboundDockRows\.swift was renamed to .*Elsewhere\.swift: list the new name/);
  assert.deepEqual(away(code + word('一'))[0], []);
  assert.deepEqual(away(code), [[], []]);
  assert.match(away(code + START[ROWS] + word('多', 'c'))[0][0], /^hover card: 5 texts chosen in Swift, 4 at the base \(.*Elsewhere\.swift \+1\)/);
});

test('a file that cannot be scanned is left out on both sides with a warning, so its repair is green (#3314)', t => {
  const open = 'let a = "开着\n';
  const r = repo(t, { ...START, [ROWS]: open });
  const judged = changes => { const warnings = []; return [judge(r.root, r.base, r.branch(changes), '', warnings), warnings]; };
  // Broken at the base and the head: every other file is still judged.
  const [found, warned] = judged({ [MENU]: START[MENU] + word('多', 'c') });
  assert.match(found[0], /^menus: 3 texts chosen in Swift, 2 at the base/);
  assert.equal(found.length, 1);
  assert.equal(warned.length, 2);
  assert.match(warned[0], /CommunityUnboundDockRows\.swift cannot be scanned \(unterminated string literal/);
  // The repair, also under a new name, brings texts the base could not show.
  assert.deepEqual(judged({ [ROWS]: START[ROWS] })[0], []);
  assert.deepEqual(judged({ [ROWS]: null })[0], []);
  // Broken by the change itself: left out of the base too, so it pays for no growth elsewhere.
  const [hidden, warnings] = judged({ [CARD]: open });
  assert.deepEqual(hidden, []);
  assert.match(warnings.join('\n'), /EngineDockContentProvider\.swift cannot be scanned/);
  assert.match(judged({ [CARD]: open, [ROWS]: null, [APP + 'CommunityDockObservation.swift']: word('多') })[0][0], /^hover card: 1 texts chosen in Swift, 0 at the base/);
});

test('only a whole line declares, and an unreadable or repeated line is red (#3314)', t => {
  assert.deepEqual([...declared('Swift-texts: +2 widget, why\nSwift-texts: +1 menus, why, more').allowed], [['widget', 2], ['menus', 1]]);
  for (const body of ['Write `Swift-texts: +1 menus, why` to declare it.', '<!--\nSwift-texts: +1 menus, why\n-->', '```\nSwift-texts: +1 menus, why\n```']) {
    assert.deepEqual(declared(body), { allowed: new Map(), unreadable: [] }, body);
  }
  const r = repo(t);
  for (const body of ['Swift-texts: 1 menus, why', 'Swift-texts: +0 menus, why', 'Swift-texts: +1 menu, why', 'Swift-texts: +1 menus', 'Swift-texts: +1 menus, ']) {
    assert.match(judge(r.root, r.base, r.base, body)[0], /^unreadable or repeated line/, body);
  }
  assert.equal(declared('Swift-texts: +1 menus, a\nSwift-texts: +1 menus, b').unreadable.length, 1);
  assert.deepEqual(declared('Write:\n\n    Swift-texts: +<n> <surface>, <reason>'), { allowed: new Map(), unreadable: [] });
});

/** Runs the script as the workflow does, in `root`. `bodies` is what the fake GitHub holds, by pull request number. */
async function run(root, { event, env = {}, bodies = {}, failures = 0, fault = 502 } = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (requests.length <= failures) {
      if (fault !== 'cut') { res.writeHead(fault); res.end(); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': 100 });
      res.write('{"body":', () => res.socket.destroy());
      return;
    }
    const body = bodies[/\/pulls\/(\d+)$/.exec(req.url)?.[1]];
    res.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ body }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const eventFile = join(root, '.git', 'event.json');
  if (event) writeFileSync(eventFile, JSON.stringify(event));
  try {
    const child = spawn(process.execPath, [script, ...(event ? [eventFile] : [])], { cwd: root, env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'o/r', GITHUB_TOKEN: 't',
      GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`, ...env } });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', d => { log += d; });
    const status = await new Promise(done => child.on('close', done));
    return { status, log, requests };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

test('a pull request run reads the body of its event; a base that cannot be read is red (#3314)', async t => {
  const r = repo(t);
  r.merge(r.base, r.branch({ [ROWS]: START[ROWS] + word('多', 'c') }));
  const event = body => ({ pull_request: { number: 7, body } });
  const env = { SWIFT_TEXTS_BASE: 'HEAD^1' };
  const red = await run(r.root, { event: event(null), env });
  assert.equal(red.status, 1);
  assert.match(red.log, /::error title=Swift-chosen texts \(#3314\)::hover card: 5 texts/);
  const green = await run(r.root, { event: event('Swift-texts: +1 hover card, why'), env });
  assert.deepEqual([green.status, green.requests], [0, []], green.log);
  for (const base of ['0'.repeat(40), 'origin/nothing']) {
    const unread = await run(r.root, { event: event(''), env: { SWIFT_TEXTS_BASE: base } });
    assert.equal(unread.status, 1, unread.log);
  }
  assert.match((await run(r.root, { event: event(''), env: { SWIFT_TEXTS_BASE: 'no%0Asuch' } })).log, /::error title=Swift-chosen texts \(#3314\)::.*no%250Asuch/);
  // No base named and no origin/main: red as well.
  assert.equal((await run(r.root)).status, 1);
  r.git('update-ref', 'refs/remotes/origin/main', r.base);
  writeFileSync(join(r.root, '.git', 'body.md'), 'Swift-texts: +1 hover card, why');
  assert.equal((await run(r.root)).status, 1);
  assert.equal((await run(r.root, { env: { SWIFT_TEXTS_BODY_FILE: join(r.root, '.git', 'body.md') } })).status, 0);
});

test('a merge group is judged against merge_group.base_sha with the body of the entry its ref names (#3314)', async t => {
  const r = repo(t);
  const first = r.branch({ [ROWS]: START[ROWS] + word('多', 'c') });
  const second = r.branch({ [MENU]: START[MENU] + word('加', 'c') });
  const ahead = r.merge(r.base, first), group = r.merge(ahead, second);
  const event = { merge_group: { base_sha: ahead, head_ref: `refs/heads/gh-readonly-queue/main/pr-12-${ahead}` } };
  const env = { SWIFT_TEXTS_BASE: ahead };
  const bodies = { 11: 'Swift-texts: +1 hover card, why', 12: 'Swift-texts: +1 menus, why' };
  // The group holds both entries. The base holds #11 already, so only #12's change and #12's body count.
  const green = await run(r.root, { event, env, bodies });
  assert.equal(green.status, 0, green.log);
  assert.deepEqual(green.requests, ['/repos/o/r/pulls/12']);
  const red = await run(r.root, { event, env, bodies: { ...bodies, 12: '' } });
  assert.equal(red.status, 1);
  assert.match(red.log, /::menus: 3 texts chosen in Swift, 2 at the base/);
  assert.doesNotMatch(red.log, /hover card:/);
  assert.equal(r.git('rev-parse', 'HEAD'), group);
  // A moment's failure is asked again.
  const again = await run(r.root, { event, env, bodies, failures: 1 });
  assert.deepEqual([again.status, again.requests.length], [0, 2], again.log);
  // After three failed reads the change that was judged on its pull request passes, with one warning.
  for (const fault of [502, 403, 'cut']) {
    const unread = await run(r.root, { event, env, bodies, failures: Infinity, fault });
    assert.deepEqual([unread.status, unread.requests.length], [0, 3], `${fault}: ${unread.log}`);
    assert.equal(unread.log.match(/::warning /g)?.length, 1, unread.log);
    assert.match(unread.log, /::warning title=Swift-chosen texts \(#3314\)::cannot read the body of #12 /);
    assert.doesNotMatch(unread.log, /::error|no surface grew/);
  }
  // An unreadable base stays red, and a ref that names no pull request cannot pass a growth.
  const lost = await run(r.root, { event, env: { SWIFT_TEXTS_BASE: '0'.repeat(40) }, failures: Infinity });
  assert.deepEqual([lost.status, lost.requests], [1, []], lost.log);
  const unnamed = await run(r.root, { event: { merge_group: { base_sha: ahead, head_ref: 'refs/heads/other' } }, env, failures: Infinity });
  assert.deepEqual([unnamed.status, unnamed.requests], [1, []], unnamed.log);
  // No surface grew, though Swift changed: GitHub is asked nothing.
  r.merge(group, r.branch({ [CARD]: START[CARD] + '// kept\n' }));
  const kept = await run(r.root, { event: { merge_group: { ...event.merge_group, base_sha: group } }, env: { SWIFT_TEXTS_BASE: group }, failures: Infinity });
  assert.deepEqual([kept.status, kept.requests], [0, []], kept.log);
});

test('repo checks runs it for pull requests and merge groups, against their base, also when it reuses full checks (#3314)', () => {
  const workflow = readFileSync(new URL('../../../../.github/workflows/repo-checks.yml', import.meta.url), 'utf8');
  const step = workflow.split(/^ {6}- /m).find(part => part.includes('node scripts/swift-texts.mjs'));
  assert.ok(step, 'repo-checks.yml no longer runs scripts/swift-texts.mjs');
  const evaluate = (key, github) => new Function('github', `return (${new RegExp(`^ +${key}: \\$\\{\\{(.*)\\}\\}$`, 'm').exec(step)[1]})`)(github);
  const condition = (event_name, current = event_name === 'pull_request' ? 'true' : '') => new Function('github', 'cancelled', 'steps', `return (${/^ +if: \$\{\{(.*)\}\}$/m.exec(step)[1]})`)({ event_name }, () => false, { metadata: { outputs: { current } } });
  assert.deepEqual(['pull_request', 'merge_group', 'push', 'workflow_dispatch'].map(name => condition(name)), [true, true, false, false]);
  assert.equal(condition('pull_request', ''), false);
  assert.equal(condition('merge_group', ''), true);
  assert.equal(evaluate('SWIFT_TEXTS_BASE', { event_name: 'pull_request', event: {} }), 'HEAD^1');
  assert.equal(evaluate('SWIFT_TEXTS_BASE', { event_name: 'merge_group', event: { merge_group: { base_sha: 'abc' } } }), 'abc');
  assert.doesNotMatch(step, /proof/, 'an edited body must be read again, so reused full checks may not skip this');
  assert.match(step, /event="\$RUNNER_TEMP\/pr-event\.json"/, 'a pull request is judged by its current body');
  assert.ok(workflow.indexOf('node scripts/swift-texts.mjs') > workflow.indexOf('- name: Read the current PR metadata'));
});

test('a table read after another interpolation of the same string is counted (#3314)', t => {
  const line = 'let s = "\\(name) \\(WidgetCardText.today.value(language))"\n';
  assert.equal(countChosen(line), 1);
  assert.equal(countChosen(line.replace(') \\(', ')\\(')), 1);
  assert.equal(countChosen('return"\\(WidgetCardText.today.value(language))"'), 1);
  const r = repo(t);
  assert.match(judge(r.root, r.base, r.branch({ [MENU]: START[MENU] + line }), '')[0] ?? 'green', /^menus: 3 texts chosen in Swift, 2 at the base/);
});

test('the counter reads Swift as Swift: comments are no texts, interpolations are read (#3314)', () => {
  assert.equal(countChosen('// "注释" WidgetCardText.today\n/// "注释"\n/* "注释" /* 里面 */ "注释" */'), 0);
  assert.equal(countChosen('let url = "https://example.invalid/*"; let next = "下一步"'), 1);
  assert.equal(countChosen('let a = "quote \\" // 不是注释"'), 1);
  assert.equal(countChosen('let a = "\\(english ? "used" : "用完") of \\(WidgetCardText.today.value(language))"'), 2);
  assert.equal(countChosen('let a = """\n第一行 "引号"\n第二行\n"""\nlet b = #"原样 "引号" \\(不是代码)"#'), 2);
  // A raw string that holds one quote opens no multiline string.
  assert.equal(countChosen('let q = #"""#; let zh = "中"'), 1);
  assert.equal(countChosen('let e = ##"""##; let zh = "中"'), 1);
  assert.equal(countChosen('let m = #"""\n引号 """\n"""#; let zh = "中"'), 2);
  assert.equal(countChosen('let id = WidgetCardText.age(seconds); let w: WidgetCardText.Age; let t = row.name.zh'), 0);
  // Regex literals may hold one quote; a division or an operator is none.
  assert.equal(countChosen('let q = /"/; let zh = "中"'), 1);
  assert.equal(countChosen('let e = x.wholeMatch(of: #/[^"]+/#); let zh = "中"'), 1);
  assert.equal(countChosen('let half = total / 2 // "注"\nlet r = a.reduce(0, /) + b / c; let s = "文"'), 1);
  assert.throws(() => countChosen('let a = "开着'), /unterminated string literal/);
});
