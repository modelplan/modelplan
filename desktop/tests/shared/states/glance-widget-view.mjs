#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3020: the Chinese view of the Glance and widget tables of states. The .json files are the source; the .zh.md files
// are written from them.
//   node desktop/tests/shared/states/glance-widget-view.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TABLES = [
  { name: 'glance', title: 'Glance 状态表' },
  { name: 'widget', title: '小组件、悬停卡和自动隐藏条状态表' },
].map(table => ({
  ...table,
  tableURL: new URL(`${table.name}.json`, import.meta.url),
  viewURL: new URL(`${table.name}.zh.md`, import.meta.url),
}));

/** The tables' fields in the order the view prints them. Their values are printed as written, never translated. */
const FIELDS = [
  ['zh', '中文字样'],
  ['en', '英文字样'],
  ['tooltip_zh', '悬停全句（中文）'],
  ['tooltip_en', '悬停全句（英文）'],
  ['no_judgement_zh', '没有判断时（中文）'],
  ['no_judgement_en', '没有判断时（英文）'],
  ['nothing_current_zh', '没有当前读数时（中文）'],
  ['nothing_current_en', '没有当前读数时（英文）'],
  ['input_condition', '情形'],
  ['visible_facts', '要看到'],
  ['action', '操作'],
  ['hidden_elements', '不能出现'],
  ['space', '放不下时'],
  ['source', '出处'],
  ['open_question', '待定问题'],
  ['code_differs', '代码与设计不同处'],
];

export function renderView({ name, title }, rows) {
  const sections = rows.map((row, index) => {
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
<!-- 由 ${name}.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/glance-widget-view.mjs -->

# ${title}（${rows.length} 个状态）

${sections.join('\n')}`;
}

export const readTable = table => JSON.parse(readFileSync(table.tableURL, 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const table of TABLES) writeFileSync(table.viewURL, renderView(table, readTable(table)));
}
