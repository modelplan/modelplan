// Copies the canonical Skill (skills/model-plan) into each plugin that ships it.
// `--check` fails when a copy drifted; CI runs it.
import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const files = ["SKILL.md", "reference.md", "scripts/quota.py", "cli-pin.json", "scripts/fetch-cli.sh", "scripts/install-cli.sh"];
const removed = ["scripts/read-local.py"];
const targets = ["claude-code/skills/model-plan", "codex/skills/model-plan"];
const check = process.argv.includes("--check");

const drift = [];
for (const target of targets) {
  for (const f of files) {
    let want = await readFile(path.join(root, "skills/model-plan", f));
    if (target.startsWith("codex/") && f === "SKILL.md") {
      const instructions = `In Codex, answer in text. Resolve the CLI first with \`sh "<plugin root>/hooks/find-cli.sh"\` from the installed plugin containing this skill. Use the returned absolute path for every modelplan command below. This prefers the checksum-checked release pinned in the plugin, then an installed CLI while the pin is unavailable. If no CLI is available, use the setup skill to identify the next step. The prompt hook handles downloads. Do not run the standalone installation flow in this plugin.

`;
      want = Buffer.from(want.toString().replace("# ModelPlan\n\n", "# ModelPlan\n\n" + instructions));
    }
    const dest = path.join(root, target, f);
    const have = await readFile(dest).catch(() => null);
    if (have?.equals(want)) continue;
    if (check) drift.push(`${target}/${f}`);
    else {
      await mkdir(path.dirname(dest), { recursive: true });
      await writeFile(dest, want);
    }
  }
  for (const f of removed) {
    const dest = path.join(root, target, f);
    const have = await readFile(dest).catch(() => null);
    if (!have) continue;
    if (check) drift.push(`${target}/${f} (remove)`);
    else await rm(dest);
  }
}
if (drift.length) {
  console.error("Skill copies out of date; run node scripts/package-skill.mjs:\n" + drift.join("\n"));
  process.exit(1);
}
console.log(check ? "skill copies match" : `packaged into ${targets.join(", ")}`);
