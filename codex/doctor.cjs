#!/usr/bin/env node
// Read-only setup check for the installed plugin, its hooks and the engine quota summary.
//   node doctor.cjs [--lang en|zh] [--json] [--codex <path>]
'use strict';
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');

const argv = process.argv.slice(2), flag = n => argv.includes(n), opt = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const lang = opt('--lang') || (/^zh/i.test(process.env.LANG || process.env.LC_ALL || '') ? 'zh' : 'en');
const zh = lang === 'zh', win = process.platform === 'win32';
const CODEX = opt('--codex') || process.env.CODEX_BIN || 'codex';
const PLUGIN = 'modelplan-codex';
const { version } = require('./.codex-plugin/plugin.json');
const T = (z, e) => zh ? z : e;

const checks = [];
const add = (id, status, title, detail, fix) => { checks.push({ id, status, title, detail: detail || null, fix: fix || null }); };
const sh = (cmd, args, timeout) => spawnSync(cmd, args, { encoding: 'utf8', timeout: timeout || 15000, windowsHide: true, shell: win });

// Newline-delimited JSON-RPC over a child's stdio; server requests get a refusal.
function rpcChild(cmd, args, options) {
  const child = spawn(cmd, args, Object.assign({ stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: win }, options));
  const pending = new Map(); let next = 0, buffer = '', failed = null;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk; let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      let m; try { m = JSON.parse(line); } catch (e) { continue; }
      if (m.id !== undefined && pending.has(m.id) && !m.method) { const p = pending.get(m.id); pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(m.error.message || JSON.stringify(m.error))) : p.resolve(m.result); }
      else if (m.id !== undefined && m.method) child.stdin.write(JSON.stringify({ id: m.id, error: { code: -32601, message: 'read-only setup check' } }) + '\n');
    }
  });
  child.stderr.on('data', () => {});
  const fail = e => { failed = e; for (const p of pending.values()) { clearTimeout(p.timer); p.reject(e); } pending.clear(); };
  child.on('error', fail);
  child.on('exit', code => fail(new Error('exited with code ' + code)));
  return {
    request(method, params, timeout) {
      if (failed) return Promise.reject(failed);
      const id = ++next;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('timed out: ' + method)); }, timeout || 45000);
        pending.set(id, { resolve, reject, timer });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
      });
    },
    notify(method, params) { if (!failed) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params: params || {} }) + '\n'); },
    close() { child.removeAllListeners('exit'); try { child.stdin.end(); child.kill(); } catch (e) { /* gone */ } },
  };
}

function codexCommands() {
  const v = sh(CODEX, ['--version']);
  if (v.error || v.status !== 0) {
    add('codex', 'fail', T('Codex CLI', 'Codex CLI'), T('找不到 `' + CODEX + '`', '`' + CODEX + '` not found'), T('安装或更新 Codex，或用 --codex 指定路径', 'Install or update Codex, or pass --codex <path>'));
    return false;
  }
  const help = sh(CODEX, ['plugin', 'marketplace', '--help']).stdout || '';
  const ok = /\badd\b/.test(help) && /\bupgrade\b/.test(help);
  add('codex', ok ? 'ok' : 'fail', T('Codex 支持插件命令', 'Codex supports plugin commands'), v.stdout.trim(), ok ? null : T('升级 Codex 到支持 `codex plugin marketplace` 的版本', 'Upgrade Codex to a version with `codex plugin marketplace`'));
  return ok;
}

function pluginState() {
  const r = sh(CODEX, ['plugin', 'list', '--json']);
  let row = null;
  try { row = (JSON.parse(r.stdout).installed || []).find(p => p.name === PLUGIN) || null; } catch (e) { /* older Codex */ }
  if (!row) {
    add('plugin', 'fail', T('插件已安装并启用', 'Plugin installed and enabled'), T('未安装', 'not installed'),
      'codex plugin marketplace add modelplan/modelplan --sparse .agents --sparse codex\ncodex plugin add modelplan-codex@modelplan');
    return null;
  }
  const status = row.installed && row.enabled ? (row.version === version ? 'ok' : 'warn') : 'fail';
  add('plugin', status, T('插件已安装并启用', 'Plugin installed and enabled'),
    row.pluginId + ' v' + row.version + (row.enabled ? '' : T('（已停用）', ' (disabled)')) + (row.version !== version ? T('；本检查脚本来自 v', '; this check is from v') + version : ''),
    !row.enabled ? T('在 Codex 插件设置中启用', 'Enable it in Codex plugin settings') : row.version !== version ? 'codex plugin marketplace upgrade modelplan && codex plugin add modelplan-codex@modelplan' : null);
  return row;
}

async function localChecks() {
  const { findCli, readQuota } = await import('./quota.mjs');
  const cli = findCli();
  const v = cli && sh(cli, ['version'], 5000);
  const ready = v?.status === 0;
  add('cli', ready ? 'ok' : 'warn', 'modelplan CLI',
    ready ? cli + ' · ' + v.stdout.trim().split('\n')[0] : T('尚未就绪', 'not ready'));
  const hints = sh('sh', [path.join(__dirname, 'hooks', 'automatic-hints.sh'), 'status']);
  add('automatic-hints', hints.status === 0 ? 'ok' : 'info', T('自动提示', 'Automatic hints'), hints.stdout?.trim());
  const { summary } = await readQuota({ cli });
  checkQuota(summary);
}

async function host(row) {
  const as = rpcChild(CODEX, ['app-server'], { cwd: __dirname });
  try {
    await as.request('initialize', { clientInfo: { name: 'modelplan_doctor', title: 'ModelPlan setup check', version }, capabilities: { experimentalApi: true } });
    as.notify('initialized');
    try {
      const hl = await as.request('hooks/list', { cwds: [process.cwd()] });
      const mine = [].concat.apply([], (hl.data || []).map(d => d.hooks || [])).filter(h => row && h.pluginId === row.pluginId);
      const untrusted = mine.filter(h => h.trustStatus !== 'trusted');
      const st = f => { try { return fs.statSync(path.join(os.homedir(), '.cache', 'modelplan-codex', f)).mtime; } catch (e) { return null; } };
      const ran = st('hook-ran'), okAt = st('hook-ok');
      let result = null; try { result = fs.readFileSync(path.join(os.homedir(), '.cache', 'modelplan-codex', 'hook-result'), 'utf8').trim().split('\n')[0]; } catch (e) { /* older hook */ }
      add('hooks', !mine.length ? 'warn' : untrusted.length ? 'info' : 'ok', T('提醒钩子（额度提醒与任务开始简报）', 'Hint hook (quota hints and task-start brief)'),
        mine.length ? mine.map(h => h.eventName + ' · ' + h.trustStatus).join(', ') + ' · ' + (ran ? T('本机最近运行 ', 'last ran on this machine ') + ran.toISOString() + (result ? ' · ' + result : '') + (result && result.startsWith('failed') ? T(' · 最近成功 ', ' · last success ') + (okAt ? okAt.toISOString() : T('从未', 'never')) : '') : T('从未运行', 'never ran')) : T('Codex 没有加载插件钩子', 'Codex loaded no plugin hooks'),
        !mine.length ? T('更新插件到 0.11+ 后新开任务', 'Update the plugin to 0.11+, then open a new task')
          : untrusted.length ? T('Codex 只运行已允许的钩子：CLI 中输入 /hooks；桌面端点输入框旁带黄点的钩子图标，确认来源 modelplan-codex 后允许', 'Codex runs only allowed hooks: /hooks in the CLI; in the desktop app the hook icon with a yellow dot next to the input, source modelplan-codex') : null);
    } catch (e) { add('hooks', 'info', T('插件钩子', 'Plugin hooks'), T('此版本 Codex 无法列出钩子', 'this Codex cannot list hooks')); }
  } catch (e) {
    add('hooks', 'fail', T('插件钩子', 'Plugin hooks'), e.message, T('确认 Codex 可运行 `codex app-server`，或升级 Codex', 'Make sure `codex app-server` runs, or upgrade Codex'));
  } finally { as.close(); }
}

function checkQuota(q) {
  const title = T('本机额度读取', 'Local quota reading');
  if (q.status !== 'ok') {
    add('quota', 'warn', title, [q.status, q.reason].filter(Boolean).join(' · '));
    return;
  }
  const row = q.rows.find(r => r?.id === 'codex');
  if (!row) {
    add('quota', 'info', title, T('没有 Codex 额度记录', 'No Codex quota row'));
    return;
  }
  const detail = ['Codex', row.state, row.reason?.text?.[lang] ?? row.reason?.code];
  add('quota', row.state === 'fresh' ? 'ok' : 'warn', title, detail.filter(Boolean).join(' · '));
}

(async () => {
  const hasCodex = codexCommands();
  const row = hasCodex ? pluginState() : null;
  await localChecks();
  if (hasCodex && row) await host(row);
  const st = id => (checks.find(c => c.id === id) || {}).status;
  const installed = st('plugin') === 'ok' || st('plugin') === 'warn';
  const summary = { installed, cliReady: st('cli') === 'ok', quota: st('quota') };
  if (flag('--json')) { process.stdout.write(JSON.stringify({ pluginVersion: version, summary, checks }, null, 2) + '\n'); }
  else {
    const mark = { ok: '✓', warn: '!', fail: '✗', info: '·' };
    const lines = ['ModelPlan Codex ' + T('插件检查', 'setup check') + ' · v' + version, ''];
    for (const c of checks) {
      lines.push(mark[c.status] + ' ' + c.title + (c.detail ? T('：', ': ') + c.detail : ''));
      if (c.fix) for (const f of c.fix.split('\n')) lines.push('    → ' + f);
    }
    lines.push('', T('安装成功：', 'Installed: ') + (installed ? T('是', 'yes') : T('否', 'no')));
    process.stdout.write(lines.join('\n') + '\n');
  }
  process.exitCode = installed && summary.cliReady && st('hooks') !== 'fail' ? 0 : 1;
})();
