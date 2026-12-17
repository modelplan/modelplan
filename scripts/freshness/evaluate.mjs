#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// D507 amendment (owner 2026-12-04, row D563): reads the owner-Mac freshness records (scripts/freshness/freshness-check.sh)
// and names every reading that is not fresh, on Linux (the coordinator's cron), so no hosted macOS job is involved.
//   node scripts/freshness/evaluate.mjs <records dir> [--now <ISO time>] [--json]
// Exit 0: every admitted, detected reader is fresh. Exit 10: at least one alert (printed one per line).
// Alerts: no record for more than 50 h (two nights missed); a record whose doctor run failed; an admitted, detected reader
// in a failure state; a reading older than its ceiling. A vendor app or CLI that changed since the previous record is named
// on each alert of the same run ("after vendor upgrade"), so a break right after a vendor release is visible as such.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Reading-age ceilings: Codex is read every 5 minutes, the native readers back off to at most an hour after failures.
export const CEILING_SECONDS = { codex: 3600, default: 7200 };
export const MISSING_AFTER_SECONDS = 50 * 3600;
// States that mean "not set up or not allowed" rather than "set up and not fresh": no alert.
const SETUP_STATES = new Set(["not_supported_yet", "unavailable:denied", "unavailable:consent_required", "unavailable:privacy_blocked",
  "unavailable:not_detected", "unavailable:no_key", "unavailable:not_admitted", "unavailable:catalogue_off", "unavailable:update_required",
  "unavailable:confirmation_needed", "unavailable:runtime_missing"]);

export function loadRecords(dir) {
  return readdirSync(dir).filter((f) => /^freshness-.*\.json$/.test(f)).flatMap((f) => {
    try {
      const r = JSON.parse(readFileSync(join(dir, f), "utf8"));
      return r.schema === "modelplan-freshness/1" && !Number.isNaN(Date.parse(r.capturedAt)) ? [r] : [];
    } catch { return []; }
  }).sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt));
}

const ageSeconds = (last) => (/^\d+s$/.test(last ?? "") ? Number(last.slice(0, -1)) : null);

export function vendorChanges(prev, cur) {
  if (!prev) return [];
  return Object.keys(cur.vendors ?? {}).filter((k) => prev.vendors?.[k] !== undefined && prev.vendors[k] !== cur.vendors[k])
    .map((k) => k + " " + prev.vendors[k] + " -> " + cur.vendors[k]);
}

export function evaluate(records, now) {
  const alerts = [];
  if (records.length === 0) return { alerts: ["no freshness record yet: is the launchd agent installed (scripts/freshness/install.sh)?"], upgrades: [] };
  const cur = records[records.length - 1], prev = records.length > 1 ? records[records.length - 2] : null;
  const since = (now - Date.parse(cur.capturedAt)) / 1000;
  if (since > MISSING_AFTER_SECONDS) alerts.push("no freshness record since " + cur.capturedAt + " (" + Math.round(since / 3600) + " h): the owner-Mac agent did not run");
  const upgrades = vendorChanges(prev, cur);
  const tag = upgrades.length ? " [after vendor upgrade: " + upgrades.join(", ") + "]" : "";
  if (cur.doctor?.error || !Array.isArray(cur.doctor?.readers)) alerts.push("doctor run failed (" + (cur.doctor?.error ?? "no readers") + ") at " + cur.capturedAt + tag);
  for (const r of cur.doctor?.readers ?? []) {
    if (r.detected === "no" || r.admitted !== "yes" || SETUP_STATES.has(r.state)) continue;
    const age = ageSeconds(r.last);
    const ceiling = CEILING_SECONDS[r.provider] ?? CEILING_SECONDS.default;
    if (r.state !== "ok") alerts.push(r.provider + ": " + r.state + (r.cause ? " (" + r.cause + ")" : "") + ", last reading " + (r.last ?? "unknown") + " old" + tag);
    else if (age === null) alerts.push(r.provider + ": ok but the reading age is unknown" + tag);
    else if (age > ceiling) alerts.push(r.provider + ": last reading " + Math.round(age / 60) + " min old, ceiling " + ceiling / 60 + " min" + tag);
  }
  return { alerts, upgrades, record: cur.capturedAt + " " + cur.trigger };
}

async function main(argv) {
  const dir = argv.find((a) => !a.startsWith("--") && argv[argv.indexOf(a) - 1] !== "--now");
  if (!dir) { console.error("usage: evaluate.mjs <records dir> [--now <ISO>] [--json]"); return 2; }
  const i = argv.indexOf("--now");
  const now = i >= 0 ? Date.parse(argv[i + 1]) : Date.now();
  const out = evaluate(loadRecords(dir), now);
  if (argv.includes("--json")) console.log(JSON.stringify(out, null, 2));
  else {
    console.log("freshness " + (out.record ?? "(none)") + ": " + (out.alerts.length ? out.alerts.length + " alert(s)" : "all admitted readers fresh"));
    for (const a of out.alerts) console.log("ALERT " + a);
    for (const u of out.upgrades) console.log("vendor change " + u);
  }
  return out.alerts.length ? 10 : 0;
}

if (import.meta.url === "file://" + process.argv[1]) process.exit(await main(process.argv.slice(2)));
