// The plugins' own versions, which must move whenever their CLI pin does: `claude plugin update`
// and Codex's marketplace upgrade compare these, so a new pin under an old version reaches nobody.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const files = ["claude-code/.claude-plugin/plugin.json", "codex/.codex-plugin/plugin.json"];
const line = /"version": "(\d+)\.(\d+)\.(\d+)"/;

export const pluginVersions = text => Object.fromEntries(files.map(f => [f, JSON.parse(text(f)).version]));

// Moves every plugin version up one patch release.
export async function bumpPlugins(root) {
  for (const f of files) {
    const p = path.join(root, f);
    const text = (await readFile(p, "utf8")).replace(line, (_, a, b, c) => `"version": "${a}.${b}.${+c + 1}"`);
    await writeFile(p, text);
  }
}

// The files whose version did not move although the pin did.
export function missedBumps(basePin, pin, baseVersions, versions) {
  if (basePin === pin) return [];
  return Object.keys(versions).filter(f => versions[f] === baseVersions[f]);
}
