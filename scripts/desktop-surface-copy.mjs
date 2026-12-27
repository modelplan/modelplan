// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

// Importing the test itself would register its tests in the selector.
export const roots = [
  'desktop/cockpit/src', 'desktop/cockpit/web', 'desktop/cockpit/shared/runtime/strings',
  'desktop/cockpit/study/rocket-r1/strings', 'desktop/native',
  'cli/internal/surfaces', 'cli/internal/rows', 'desktop/tests/shared/states',
];

export const copyTest = 'scripts/tests/desktop-surface-copy.test.mjs';

export function selectsCopyTest(changed) {
  return changed.some(file => file === copyTest || file === 'scripts/desktop-surface-copy.mjs' ||
    roots.some(root => file.startsWith(root + '/')));
}

if (import.meta.main) {
  const changed = readFileSync(0, 'utf8').split('\0').filter(Boolean);
  console.log(!changed.length || selectsCopyTest(changed));
}
