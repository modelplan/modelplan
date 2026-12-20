// The plugins' own versions, which must move whenever their CLI pin does: `claude plugin update`
// and Codex's marketplace upgrade compare these, so a new pin under an old version reaches nobody.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

// Each file with how many leading "version" lines name the plugin (package-lock.json has two).
const files = [["claude-code/.claude-plugin/plugin.json", 1], ["codex/.codex-plugin/plugin.json", 1], ["codex/package.json", 1], ["codex/package-lock.json", 2]];
const line = /"version": "(\d+)\.(\d+)\.(\d+)"/g;

export const pluginVersions = text => Object.fromEntries(files.map(([f, count]) => {
  const manifest = JSON.parse(text(f));
  if (count === 2 && manifest.packages?.[""]?.version !== manifest.version) {
    throw Error(`${f}: root package version must match the lockfile version`);
  }
  return [f, manifest.version];
}));

// Moves every plugin version up one patch release.
export async function bumpPlugins(root) {
  for (const [f, count] of files) {
    const p = path.join(root, f);
    let left = count;
    const text = (await readFile(p, "utf8")).replace(line, (m, a, b, c) => (left-- > 0 ? `"version": "${a}.${b}.${+c + 1}"` : m));
    await writeFile(p, text);
  }
}

// Plugin updates compare numeric version components; a downgrade cannot deliver a new pin.
function increased(before, after) {
  const version = /^(\d+)\.(\d+)\.(\d+)$/;
  if (!version.test(before) || !version.test(after)) return false;
  const old = before.split(".").map(BigInt);
  const next = after.split(".").map(BigInt);
  const changed = next.findIndex((part, i) => part !== old[i]);
  return changed !== -1 && next[changed] > old[changed];
}

// The files whose version did not increase although the pin changed.
export function missedBumps(basePin, pin, baseVersions, versions) {
  if (basePin === pin) return [];
  return Object.keys(baseVersions).filter(f => !increased(baseVersions[f], versions[f]));
}
