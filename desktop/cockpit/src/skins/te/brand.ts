// SPDX-License-Identifier: MIT
import { escapeHTML as html } from './tape.js';

export const brandMarks: Readonly<Record<string, string>> = {
  codex: 'openai-white.svg', openai: 'openai-white.svg', claude: 'claude.svg',
  zai: 'zai-white.svg', zcode: 'zai-white.svg', glm: 'zai-white.svg', kimi: 'kimi-white.svg',
  deepseek: 'deepseek.svg', antigravity: 'antigravity.png', gemini: 'gemini.svg', cursor: 'cursor.svg',
  copilot: 'copilot.svg', opencode: 'opencode.svg', opencodego: 'opencode.svg', minimax: 'minimax.svg', qwen: 'qwen.svg',
};

export const brand = (id: string, name: string) => {
  const file = Object.hasOwn(brandMarks, id) ? brandMarks[id] : undefined;
  return file ? `<img class="te-vendor" alt="" src="assets/brands/${file}">` :
    `<span class="te-vendor" aria-hidden="true">${html(name.slice(0, 2))}</span>`;
};
