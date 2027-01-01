#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3020: the Chinese view of the Glance and widget tables of states and their movements. The .json files are the
// source; the .zh.md files are written from them.
//   node desktop/tests/shared/states/glance-widget-view.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const TABLES = [
  { name: 'glance', title: 'Glance 状态表', surfaces: ['glance'] },
  { name: 'widget', title: '小组件、悬停卡和自动隐藏条状态表', surfaces: ['widget', 'card'] },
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
  ['scene', '引擎场景'],
  ['open_question', '待定问题'],
  ['code_differs', '代码与设计不同处'],
  ['repair', '修复议题'],
];

/** The section "movements": one file, printed in the view of its surface. A row with no surface yet is in both. */
export const movementsURL = new URL('movements.json', import.meta.url);
const MOVEMENT_FIELDS = [
  ['from', '从'],
  ['to', '到'],
  ['moves', '什么在动'],
  ['ms', '毫秒'],
  ['reduce_motion', '减弱动态效果'],
  ['reduce_motion_ms', '减弱时毫秒'],
  ['source', '出处'],
  ['test', '测试'],
  ['repair', '由谁修复（预期失败）'],
  ['open_question', '待定问题'],
];

export function renderMovements({ surfaces }, movements) {
  const sections = movements.filter(row => row.surface === null || surfaces.includes(row.surface)).map(row => {
    const known = ['id', 'surface', ...MOVEMENT_FIELDS.map(([field]) => field)];
    const unknown = Object.keys(row).filter(field => !known.includes(field));
    if (unknown.length) throw new Error(`${row.id}: the view does not print ${unknown.join(', ')}`);
    const lines = MOVEMENT_FIELDS.flatMap(([field, label]) =>
      row[field] === null || row[field] === undefined ? [] : [`- ${label}：${row[field]}`]);
    return `### ${row.id}\n\n${lines.join('\n')}\n`;
  });
  return `## 动效（movements）\n\n${sections.join('\n')}`;
}

export function renderView({ name, title, surfaces }, rows, movements = readMovements()) {
  const sections = rows.map((row, index) => {
    const known = ['id', ...FIELDS.map(([field]) => field)];
    const unknown = Object.keys(row).filter(field => !known.includes(field));
    if (unknown.length) throw new Error(`${row.id}: the view does not print ${unknown.join(', ')}`);
    const lines = FIELDS.flatMap(([field, label]) => {
      // A row that no scene shows yet names none.
      if (row[field] && !(Array.isArray(row[field]) && !row[field].length)) return [`- ${label}：${row[field]}`];
      return field === 'zh' || field === 'en' ? [`- ${label}：（这个状态不显示字）`] : [];
    });
    return `## ${index + 1}. ${row.id}\n\n${lines.join('\n')}\n`;
  });
  return `<!-- SPDX-License-Identifier: MIT -->
<!-- 由 ${name}.json 和 movements.json 生成，请勿手改。重新生成：node desktop/tests/shared/states/glance-widget-view.mjs -->

# ${title}（${rows.length} 个状态）

${sections.join('\n')}
${renderMovements({ surfaces }, movements)}`;
}

export const readMovements = () => JSON.parse(readFileSync(movementsURL, 'utf8'));
export const readTable = table => JSON.parse(readFileSync(table.tableURL, 'utf8'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const table of TABLES) writeFileSync(table.viewURL, renderView(table, readTable(table)));
}
