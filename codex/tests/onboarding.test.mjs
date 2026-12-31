import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const pin = JSON.parse(await readFile(join(root, 'cli-pin.json'), 'utf8'));
const script = (version, run = `printf '%s\\n' "$@" > "$HOME/args"; echo '{"hints":1}'`) => `#!/bin/sh\ncase "$1" in version) echo "modelplan ${version}";; *) ${run};; esac\n`;
const put = async (dir, body) => { await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'modelplan'), body); await chmod(join(dir, 'modelplan'), 0o755); return join(dir, 'modelplan'); };
const home = () => mkdtemp(join(tmpdir(), 'modelplan-codex-'));
const pinnedDir = h => join(h, '.cache/modelplan-cli', pin.version);
const run = (h, file, args = [], extra = {}) => execFileSync('sh', [join(root, 'hooks', file), ...args], {
  env: { PATH: '/usr/bin:/bin', HOME: h, PLUGIN_ROOT: root, MODELPLAN_PLUGIN_CLI: 'off', ...extra },
  input: '{"hook_event_name":"UserPromptSubmit","session_id":"t"}', encoding: 'utf8',
});
const hook = (h, extra) => run(h, 'modelplan-quota-hints.sh', ['--fetch-pinned-cli'], extra);
const status = h => run(h, 'setup-status.sh');

test('automatic hints persist off/on and off prevents a fetch', async () => {
  const h = await home();
  const setting = value => execFileSync('sh', [join(root, 'hooks/automatic-hints.sh'), value], {
    env: { PATH: '/usr/bin:/bin', HOME: h }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
  });
  try {
    assert.equal(setting('status'), 'automatic-hints: on\n');
    setting('off');
    const missing = run(h, 'setup-status.sh', [], { MODELPLAN_PLUGIN_CLI: 'on' });
    assert.match(missing, /cli: .*not fetched yet.*nothing downloads it while hints are off/i);
    assert.match(missing, /turn hints on and send a message, or install modelplan yourself/i);
    assert.match(missing, /hints: off by choice/);
    assert.doesNotMatch(missing, /in the background after a message/);
    assert.equal(hook(h, { MODELPLAN_PLUGIN_CLI: 'on' }), '', 'off is silent even before the CLI is available');
    await assert.rejects(stat(join(h, '.cache/modelplan-cli')));
    await assert.rejects(stat(join(h, '.cache/modelplan-codex')), 'disabled hook writes nothing');
    const own = await put(pinnedDir(h), script(pin.version, `
      case "$*" in
        'advise --hook codex'*) echo '{"hints":1}' ;;
        'agent-quota --json') echo '{"schemaVersion":1,"status":"ok","rows":[{"id":"codex","state":"fresh","accounts":[]}]}' ;;
        'advise --json --source codex') echo '{"schemaVersion":1,"events":[]}' ;;
        *) exit 1 ;;
      esac`));
    assert.equal(hook(h), '');
    await assert.rejects(stat(join(h, 'args')), 'disabled hook never executes the CLI');
    assert.match(status(h), /hints: off by choice/);
    assert.doesNotMatch(status(h), /allow the hook/);
    assert.equal(setting('status'), 'automatic-hints: off\n');
    const cli = run(h, 'find-cli.sh').trim();
    assert.equal(cli, own);
    const read = args => JSON.parse(execFileSync(cli, args, { env: { HOME: h, PATH: '/usr/bin:/bin' } }));
    const expected = { schemaVersion: 1, status: 'ok', rows: [{ id: 'codex', state: 'fresh', accounts: [] }] };
    const quota = read(['agent-quota', '--json']);
    assert.deepEqual(quota, expected);
    assert.equal(quota.status, 'ok', 'explicit quota reads remain available');
    assert.deepEqual(read(['advise', '--json', '--source', 'codex']), { schemaVersion: 1, events: [] });
    setting('on');
    assert.match(status(h), /automatic-hints: on/);
    assert.deepEqual(JSON.parse(hook(h)), { hints: 1 }, 'turning on restores prompt hints');
    assert.throws(() => setting('invalid'));
    assert.equal(setting('status'), 'automatic-hints: on\n');
  } finally { await rm(h, { recursive: true }); }
});

test('missing CLI sends a Codex quota question to setup without an install offer', async () => {
  const h = await home();
  try {
    assert.throws(() => run(h, 'find-cli.sh'), { status: 1 });
    assert.match(status(h), /cli: missing; fetching is off/);
    const skill = await readFile(join(root, 'skills/model-plan/SKILL.md'), 'utf8');
    assert.match(skill, /personal quota is unknown/);
    assert.match(skill, /single next step/);
    assert.match(skill, /hooks\/setup-status\.sh/);
    const standalone = skill.match(/### Own quota: ask once before installing[\s\S]*?(?=^## )/m);
    if (standalone) assert.match(standalone[0], /Outside the Codex plugin only/);
    else assert.doesNotMatch(skill, /cli-install-choice|install-cli\.sh|Install the ModelPlan CLI\?/);
    assert.doesNotMatch(skill, /\bnode\b/i);
    for (const file of ['doctor.cjs', 'render.mjs', 'quota.mjs', 'setup.mjs', 'server.bundle.mjs']) {
      await assert.rejects(stat(join(root, file)), { code: 'ENOENT' });
    }
  } finally { await rm(h, { recursive: true }); }
});

test('the native manifest is what Codex reads: no Agent Plugins $schema, hooks and onboarding resolve', async () => {
  const manifest = JSON.parse(await readFile(join(root, '.codex-plugin/plugin.json'), 'utf8'));
  // With the agent-plugins.org $schema Codex treats the plugin as an Agent Plugin and skips its hooks.
  assert.equal(manifest.$schema, undefined);
  await assert.rejects(stat(join(root, 'plugin.json')), 'a root plugin.json would shadow the native manifest');
  assert.equal(manifest.mcpServers, undefined);
  assert.equal(manifest.interface.logo, undefined);
  for (const p of [manifest.hooks, manifest.extensions['com.openai'].onboardingSkill, 'skills/model-plan/SKILL.md'])
    assert.ok((await stat(join(root, p))).isFile(), p);
});

test('one CLI pin for the hook, the skill and the docs', async () => {
  assert.deepEqual(JSON.parse(await readFile(join(root, 'skills/model-plan/cli-pin.json'))), pin);
  assert.equal(pin.release, `https://github.com/modelplan/modelplan/releases/download/v${pin.version}`);
  for (const k of ['darwin_arm64', 'darwin_amd64', 'linux_arm64', 'linux_amd64']) assert.match(pin.sha256[k], /^[0-9a-f]{64}$/, k);
  assert.match(await readFile(join(root, 'hooks/setup-lib.sh'), 'utf8'), /cli-pin\.json/);
  const { hooks } = JSON.parse(await readFile(join(root, 'hooks/hooks.json')));
  assert.equal(hooks.UserPromptSubmit[0].hooks[0].command, 'sh "$PLUGIN_ROOT/hooks/modelplan-quota-hints.sh" --fetch-pinned-cli');
  for (const f of ['README.md', 'README.zh-CN.md', 'skills/setup/SKILL.md']) {
    const text = await readFile(join(root, f), 'utf8');
    for (const term of ['--fetch-pinned-cli', 'SHA-256', '~/.cache/modelplan-cli', 'MODELPLAN_PLUGIN_CLI=off', 'github.com/modelplan/modelplan/releases']) assert.ok(text.includes(term), f);
    for (const [, v] of text.matchAll(/(?:CLI|modelplan) v?(\d+\.\d+\.\d+)/g)) assert.equal(v, pin.version, `${f} names CLI ${v}`);
    assert.doesNotMatch(text, /0\.4\+|install_modelplan_cli.*~\/\.local\/bin|Not now|暂不安装/, f);
  }
});

test('the finder skips non-executables and prefers the pin, then a current install', async () => {
  const h = await home();
  const [broken, old, cur] = [join(h, 'broken'), join(h, 'old'), join(h, '.local/bin')];
  await mkdir(broken, { recursive: true });
  await writeFile(join(broken, 'modelplan'), 'not a program');
  await put(old, script('0.5.1'));
  await put(cur, script(pin.version));
  const PATH = `${broken}:${old}:/usr/bin:/bin`;
  const shell = () => execFileSync('sh', [join(root, 'hooks/find-cli.sh')], { env: { PATH, HOME: h }, encoding: 'utf8' }).trim();
  assert.equal(shell(), join(cur, 'modelplan'));
  const own = await put(pinnedDir(h), script(pin.version));
  assert.equal(shell(), own);
  await rm(own); await rm(join(cur, 'modelplan'));
  assert.equal(shell(), join(old, 'modelplan'));
  assert.equal(await readFile(join(root, 'hooks/find-cli.sh'), 'utf8'), await readFile(join(root, '../claude-code/hooks/find-cli.sh'), 'utf8'), 'one finder for both plugins');
  assert.equal(await readFile(join(root, 'hooks/fetch-cli.sh'), 'utf8'), await readFile(join(root, '../claude-code/hooks/fetch-cli.sh'), 'utf8'), 'one fetcher for both plugins');
  await rm(h, { recursive: true });
});

test('only the reviewed prompt command starts a background fetch for a missing pin', async t => {
  const h = await home();
  t.after(() => rm(h, { recursive: true }));
  const bin = join(h, 'bin');
  await mkdir(bin);
  const record = join(h, 'fetch');
  await writeFile(join(bin, 'nohup'), '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/fetch"\n', { mode: 0o755 });
  const env = { PATH: `${bin}:/usr/bin:/bin`, MODELPLAN_PLUGIN_CLI: 'on' };
  run(h, 'modelplan-quota-hints.sh', [], env);
  hook(h, { ...env, MODELPLAN_PLUGIN_CLI: 'off' });
  assert.equal(hook(h, env), '');
  await put(pinnedDir(h), script(pin.version));
  assert.deepEqual(JSON.parse(hook(h, env)), { hints: 1 });
  assert.equal(await readFile(record, 'utf8'), `sh\n${join(root, 'hooks/fetch-cli.sh')}\n`);
});

test('quiet until the CLI is there, a failed fetch told at most weekly', async () => {
  const h = await home();
  assert.equal(hook(h), '', 'not fetched yet: nothing to say');
  const state = join(h, '.cache/modelplan-codex');
  assert.equal((await readFile(join(state, 'hook-result'), 'utf8')).trim(), 'skipped: cli not ready');
  await mkdir(join(h, '.cache/modelplan-cli'), { recursive: true });
  await writeFile(join(h, '.cache/modelplan-cli/fetch-result'), `${pin.version} failed: download failed (curl: (6) Could not resolve host; network, proxy or GitHub unreachable)\n`);
  const n = JSON.parse(hook(h, { MODELPLAN_PLUGIN_CLI: 'on' }));
  assert.match(n.systemMessage, /没能下载插件配套的 modelplan CLI[\s\S]*download failed[\s\S]*check ModelPlan setup/);
  const [zh, en] = n.systemMessage.split('\n');
  assert.match(zh, /对 Codex 说「检查 ModelPlan 设置」重试。$/);
  assert.match(en, /Ask Codex to check ModelPlan setup to retry\.$/);
  assert.equal(n.hookSpecificOutput, undefined, 'shown to the user only; the model never hears of setup');
  assert.equal(hook(h, { MODELPLAN_PLUGIN_CLI: 'on' }), '', 'not again within a week');
  await assert.rejects(stat(join(h, '.cache/modelplan-cli', pin.version)), 'the hook fetched nothing');
  // A CLI the user installed, older than the pin: its own hints meanwhile.
  await put(join(h, '.local/bin'), script('0.5.5'));
  assert.deepEqual(JSON.parse(hook(h)), { hints: 1 });
  const last = status(h);
  assert.match(last, /cli: .*older than the plugin/);
  assert.match(last, /hints: computed on the last run/);
  assert.doesNotMatch(last, /hints: off/);
  await rm(h, { recursive: true });
});

test('the pinned copy, once there, is announced once with the hints', async () => {
  const h = await home();
  await put(pinnedDir(h), script(pin.version));
  assert.deepEqual(JSON.parse(hook(h)), { hints: 1 });
  const args = (await readFile(join(h, 'args'), 'utf8')).split('\n');
  assert.deepEqual(args.slice(0, 4), ['advise', '--hook', 'codex', '--add-system']);
  assert.match(args[4], /已就绪插件配套的 modelplan CLI/);
  hook(h);
  assert.equal(await readFile(join(h, 'args'), 'utf8'), 'advise\n--hook\ncodex\n');
  await rm(h, { recursive: true });
});

test('setup status: the plugin\'s CLI and the hook, each on its own', async () => {
  const h = await home();
  assert.match(status(h), /cli: missing; fetching is off/);
  const missing = run(h, 'setup-status.sh', [], { MODELPLAN_PLUGIN_CLI: 'on' });
  assert.match(missing, /cli: .*not fetched yet.*allow the hook in Codex and send a message/i);
  assert.match(missing, /hints: allow the hook in Codex/);
  assert.doesNotMatch(missing, /in the background after a message/);
  await put(join(h, '.local/bin'), script('0.5.5'));
  assert.match(status(h), /older than the plugin/);
  await put(pinnedDir(h), script(pin.version));
  assert.match(status(h), /the plugin's own copy/);
  assert.match(status(h), /allow the hook in Codex/);
  await mkdir(join(h, '.cache/modelplan-codex'), { recursive: true });
  await writeFile(join(h, '.cache/modelplan-codex/hook-ran'), '0.13.0 def=111\n');
  assert.match(status(h), /allow the hook in Codex/, 'a changed definition has not run yet');
  await writeFile(join(h, '.cache/modelplan-codex/hook-ran'), '0.12.0');
  assert.match(status(h), /allow the hook in Codex/);
  hook(h);
  assert.match(status(h), /hints: computed on the last run/);
  await rm(h, { recursive: true });
});

// A heartbeat alone cannot prove the CLI computed hints.
test('a failing CLI run is recorded as a failure, never as a working hook', async () => {
  const h = await home();
  await mkdir(join(h, '.cache/modelplan-codex'), { recursive: true });
  await writeFile(join(h, '.cache/modelplan-codex', `announced-${pin.version}`), '');
  const own = await put(pinnedDir(h), script(pin.version, 'echo "publication cache unreadable" >&2; exit 7'));
  assert.equal(hook(h), '', 'the prompt goes on');
  const state = join(h, '.cache/modelplan-codex');
  assert.equal((await readFile(join(state, 'hook-result'), 'utf8')).trim(), 'failed: exit 7: publication cache unreadable');
  await assert.rejects(stat(join(state, 'hook-ok')), 'no success recorded');
  const text = status(h);
  assert.match(text, /plugin [\d.]+ def=\d+, result: failed: exit 7: publication cache unreadable/);
  assert.match(text, /hook-last-success: never/);
  assert.match(text, /hints: failing/);
  await writeFile(own, script(pin.version, 'exit 0'));
  hook(h);
  const beat = new Date(Math.floor((Date.now() - 2 * 3600000) / 1000) * 1000);
  await utimes(join(h, '.cache/modelplan-codex/hook-ran'), beat, beat);
  await utimes(join(h, '.cache/modelplan-codex/hook-ok'), beat, beat);
  assert.match(status(h), /hook: last ran \d+ min ago .*result: ok/);
  assert.match(status(h), /hints: computed on the last run/);
  await rm(h, { recursive: true });
});

test('the previous plugin copy bridges an update', async () => {
  // While an update's pinned copy downloads, the previous one (the stable link) is used.
  const h = await home();
  const prev = await put(join(h, '.cache/modelplan-cli/0.5.9'), script('0.5.9'));
  execFileSync('ln', ['-s', '0.5.9/modelplan', join(h, '.cache/modelplan-cli/modelplan')]);
  const link = join(h, '.cache/modelplan-cli/modelplan');
  assert.equal(execFileSync('sh', [join(root, 'hooks/find-cli.sh')], { env: { PATH: '/usr/bin:/bin', HOME: h }, encoding: 'utf8' }).trim(), link);
  assert.ok(prev);
  await rm(h, { recursive: true });
});

test('after compaction the pinned CLI gets the SessionStart input; nothing else runs or is recorded', async () => {
  const { hooks } = JSON.parse(await readFile(join(root, 'hooks/hooks.json'), 'utf8'));
  assert.deepEqual(Object.keys(hooks), ['UserPromptSubmit', 'SessionStart', 'PreToolUse']);
  const [{ matcher, hooks: [s] }] = hooks.SessionStart;
  assert.equal(matcher, 'compact|resume');
  assert.equal(s.command, 'sh "$PLUGIN_ROOT/hooks/session-start.sh"');
  const h = await home();
  const input = '{"session_id":"t","hook_event_name":"SessionStart","source":"compact"}';
  const start = () => execFileSync('sh', [join(root, 'hooks/session-start.sh')], { env: { PATH: '/usr/bin:/bin', HOME: h, PLUGIN_ROOT: root }, input, encoding: 'utf8' });
  assert.equal(start(), '', 'no CLI yet: silent');
  await put(join(h, '.local/bin'), script('0.0.1'));
  assert.equal(start(), '', 'an older CLI would read the input as a prompt');
  const sessionCli = (await readFile(join(root, 'hooks/session-start.sh'), 'utf8')).match(/^session_cli=(\S+)$/m)[1];
  await put(pinnedDir(h), script('0.5.50', 'echo bad'));
  assert.equal(start(), '', 'a CLI before SessionStart support is never asked, even when pinned');
  // Remove the deliberately invalid pinned fixture before testing the installed fallback.
  await rm(join(pinnedDir(h), 'modelplan'));
  const eligible = [sessionCli, pin.version].sort((a, b) => {
    const av = a.split('.').map(Number), bv = b.split('.').map(Number);
    return av[0] - bv[0] || av[1] - bv[1] || av[2] - bv[2];
  })[1];
  await put(join(h, '.local/bin'), script(eligible));
  assert.deepEqual(JSON.parse(start()), { hints: 1 });
  await put(join(h, '.cache/modelplan-cli', eligible), script(eligible, `cat > "$HOME/input"; printf '%s\\n' "$@" > "$HOME/args"; echo '{"resent":1}'`));
  assert.deepEqual(JSON.parse(start()), { resent: 1 });
  assert.equal(await readFile(join(h, 'input'), 'utf8'), input);
  assert.equal(await readFile(join(h, 'args'), 'utf8'), 'advise\n--hook\ncodex\n');
  await assert.rejects(stat(join(h, '.cache/modelplan-codex')), 'records nothing');
  await mkdir(join(h, '.config/modelplan/codex'), { recursive: true });
  await writeFile(join(h, '.config/modelplan/codex/automatic-hints'), 'off');
  assert.equal(start(), '', 'automatic hints off');
  await rm(h, { recursive: true });
});

test('a subagent spawn gives the pinned CLI the PreToolUse input; nothing else runs or is recorded', async () => {
  const { hooks } = JSON.parse(await readFile(join(root, 'hooks/hooks.json'), 'utf8'));
  const [{ matcher, hooks: [p] }] = hooks.PreToolUse;
  assert.equal(matcher, 'spawn_agent');
  assert.equal(p.command, 'sh "$PLUGIN_ROOT/hooks/pre-tool.sh"');
  assert.ok(p.timeout <= 3, 'never holds the spawn long');
  const h = await home();
  const input = '{"session_id":"t","hook_event_name":"PreToolUse","tool_name":"spawn_agent","tool_input":{"message":"x"}}';
  const run = () => execFileSync('sh', [join(root, 'hooks/pre-tool.sh')], { env: { PATH: '/usr/bin:/bin', HOME: h, PLUGIN_ROOT: root }, input, encoding: 'utf8' });
  assert.equal(run(), '', 'no CLI yet: silent');
  await put(join(h, '.local/bin'), script('0.0.1'));
  assert.equal(run(), '', 'an older CLI would read the input as a prompt');
  const spendCli = (await readFile(join(root, 'hooks/pre-tool.sh'), 'utf8')).match(/^spend_cli=(\S+)$/m)[1];
  await put(pinnedDir(h), script('0.5.55', 'echo bad'));
  assert.equal(run(), '', 'a CLI before PreToolUse support is never asked, even when pinned');
  await rm(join(pinnedDir(h), 'modelplan'));
  const eligible = [spendCli, pin.version].sort((a, b) => {
    const av = a.split('.').map(Number), bv = b.split('.').map(Number);
    return av[0] - bv[0] || av[1] - bv[1] || av[2] - bv[2];
  })[1];
  await put(join(h, '.cache/modelplan-cli', eligible), script(eligible, `cat > "$HOME/input"; printf '%s\\n' "$@" > "$HOME/args"; echo '{"warned":1}'`));
  assert.deepEqual(JSON.parse(run()), { warned: 1 });
  assert.equal(await readFile(join(h, 'input'), 'utf8'), input);
  assert.equal(await readFile(join(h, 'args'), 'utf8'), 'advise\n--hook\ncodex\n');
  await assert.rejects(stat(join(h, '.cache/modelplan-codex')), 'records nothing');
  await mkdir(join(h, '.config/modelplan/codex'), { recursive: true });
  await writeFile(join(h, '.config/modelplan/codex/automatic-hints'), 'off');
  assert.equal(run(), '', 'automatic hints off');
  await rm(h, { recursive: true });
});
