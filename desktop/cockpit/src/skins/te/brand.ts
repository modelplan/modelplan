// SPDX-License-Identifier: MIT
import { escapeHTML as html } from './tape.js';

export const brandMarks: Readonly<Record<string, string>> = {
  codex: 'openai-white.svg', openai: 'openai-white.svg', claude: 'claude.svg',
  zai: 'zai-white.svg', zcode: 'zai-white.svg', glm: 'zai-white.svg', kimi: 'kimi-white.svg',
  deepseek: 'deepseek.svg', antigravity: 'antigravity.png', gemini: 'gemini.svg', cursor: 'cursor.svg',
  copilot: 'copilot.svg', opencode: 'opencode.svg', opencodego: 'opencode.svg', minimax: 'minimax.svg', qwen: 'qwen.svg',
};

const initials = (name: string) => name.slice(0, 2);
const fileOf = (id: string) => Object.hasOwn(brandMarks, id) ? brandMarks[id] : undefined;

/** The same mark for the native shell: the artwork's name without its variant, or the initials. */
export const brandLegend = (id: string, name: string): { icon?: string; detail?: string } => {
  const icon = fileOf(id)?.replace(/(-white)?\.\w+$/, ''), detail = initials(name);
  return icon ? { icon } : detail ? { detail } : {};
};

export const brand = (id: string, name: string) => {
  const file = fileOf(id);
  return file ? `<img class="te-vendor" alt="" src="assets/brands/${file}">` :
    `<span class="te-vendor" aria-hidden="true">${html(initials(name))}</span>`;
};
