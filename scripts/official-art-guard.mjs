// SPDX-License-Identifier: MIT
// D527 (owner 2026-12-01): official art may reach a GitHub-hosted runner only in a job that
//   - names the protected environment `official-art` (the art secret lives there, not in repo secrets),
//   - starts only for merge_group or push to main (an `if:` naming one of them and never pull_request),
//   - uploads nothing (no upload-artifact / upload-pages-artifact / cache save in that job),
//   - deletes the art in a final `if: always()` step.
// A job "uses official art" when it names the environment or any OFFICIAL_ART variable or secret.
export const ART_ENVIRONMENT = "official-art";
const USES_ART = /environment:\s*['"]?official-art\b|OFFICIAL_ART/;
const UPLOAD = /uses:\s*actions\/(upload-artifact|upload-pages-artifact|cache(\/save)?)@/;

export function splitJobs(text) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (start < 0) return [];
  const jobs = [];
  for (const l of lines.slice(start + 1)) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) jobs.push({ name: m[1], lines: [] });
    else if (jobs.length && /^\S/.test(l)) break;
    else if (jobs.length) jobs.at(-1).lines.push(l);
  }
  return jobs.map((j) => ({ name: j.name, text: j.lines.join("\n") }));
}

export function officialArtProblems(text, file = "workflow") {
  const problems = [];
  for (const job of splitJobs(text)) {
    if (!USES_ART.test(job.text)) continue;
    const at = `${file} job ${job.name}`;
    const cond = /^ {4}if:\s*(.*)$/m.exec(job.text)?.[1] ?? "";
    if (!new RegExp(`environment:\\s*['"]?${ART_ENVIRONMENT}\\b`).test(job.text)) problems.push(`${at}: official art needs environment: ${ART_ENVIRONMENT}`);
    if (!/merge_group|refs\/heads\/main/.test(cond)) problems.push(`${at}: official art needs an if: limited to merge_group or push to main`);
    if (/pull_request|workflow_dispatch|fork/.test(cond)) problems.push(`${at}: official art must not start for pull_request, dispatch or forks`);
    if (UPLOAD.test(job.text)) problems.push(`${at}: a job with official art uploads nothing (no artifact, page or cache)`);
    if (!/if:\s*\$\{\{\s*always\(\)\s*\}\}[\s\S]*rm -rf|if:\s*always\(\)[\s\S]*rm -rf/.test(job.text)) problems.push(`${at}: needs a final if: always() step that deletes the art`);
  }
  return problems;
}
