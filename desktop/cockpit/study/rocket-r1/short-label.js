// SPDX-License-Identifier: MIT
import {shortModelName} from '../../shared/runtime/model-display.js';

// The Rocket LCD keeps its generic tag when even the shared short name does not fit.
const TOOLS = {'Claude Code': 'CLAUDE', Codex: 'CODEX', OpenCode: 'OPENCODE'};
export function shortLabel(name, kind = 'model', fits = label => kind !== 'tool' || label.length <= 8) {
  const fallback = kind === 'tool' ? 'TOOL' : 'Model';
  const label = kind === 'tool' ?
    (Object.hasOwn(TOOLS, name) ? TOOLS[name] : String(name || fallback).split(/\s+/)[0].toUpperCase()) :
    shortModelName(String(name || fallback));
  return fits(label) ? label : fallback;
}
