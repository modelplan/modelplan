import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const desktop = fileURLToPath(new URL('..', import.meta.url));

// D660a: the widget's per-mark optical scale table is generated from the real mark files. Changing or adding a mark
// without regenerating the table fails here.
test('DockMarkOpticalScale.swift matches the marks in dock-resources', () => {
  try {
    execFileSync(process.execPath, ['scripts/gen-mark-optical-scale.mjs', '--check'], { cwd: desktop, stdio: 'pipe' });
  } catch (e) {
    assert.fail('stale table; run: node scripts/gen-mark-optical-scale.mjs\n' + String((e as { stderr?: Buffer }).stderr ?? e));
  }
});

test('every optical scale is in (0, 1] so a mark never exceeds its box', () => {
  const source = readFileSync(new URL('../native/ModelPlanDock/Native/DockMarkOpticalScale.swift', import.meta.url), 'utf8');
  const rows = [...source.matchAll(/"(logo-[a-z-]+)": ([0-9.]+),/g)];
  assert.ok(rows.length >= 20);
  for (const [, id, value] of rows) assert.ok(Number(value) > 0 && Number(value) <= 1, id);
});
