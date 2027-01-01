#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3016: the Chinese view of the Quota page's table of states. quota.json is the source; quota.zh.md is written from it.
//   node desktop/tests/shared/states/quota-view.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const tableURL = new URL('quota.json', import.meta.url);
export const viewURL = new URL('quota.zh.md', import.meta.url);

/** The table's fields in the order the view prints them. Their values are printed as written, never translated. */
const FIELDS = [
  ['zh', '中文字样'],
  ['en', '英文字样'],
  ['input_condition', '情形'],
  ['visible_facts', '要看到'],
  ['action', '操作'],
  ['hidden_elements', '不能出现'],
  ['source', '出处'],
  ['open_question', '待定问题'],
  ['code_differs', '代码与设计不同处'],
  ['repair', '修复议题'],
];

export function renderView(table) {
  const sections = table.map((row, index) => {
    const known = ['id', ...FIELDS.map(([field]) => field)];
    const unknown = Object.keys(row).filter(field => !known.includes(field));
    if (unknown.length) throw new Error(`${row.id}: the view does not print ${unknown.join(', ')}`);
    const lines = FIELDS.flatMap(([field, label]) => {
      if (row[field]) return [`- ${label}：${row[field]}`];
      return field === 'zh' || field === 'en' ? [`- ${label}：（这个状态不显示字）`] : [];
    });
    return `## ${index + 1}. ${row.id}\n\n${lines.join('\n')}\n`;
  });
  return `<!-- SPDX-License-Identifier: MIT -->
<!-- 由 quota.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/quota-view.mjs -->

# 额度页状态表（${table.length} 个状态）

${sections.join('\n')}`;
}

export const readTable = () => JSON.parse(readFileSync(tableURL, 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(viewURL, renderView(readTable()));
