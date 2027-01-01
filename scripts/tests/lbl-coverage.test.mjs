// SPDX-License-Identifier: MIT
// LBL-2.2-01..21 label/copy coverage (R48). Scope: desktop/native and
// desktop/cockpit/src only; CLI and plugin text is not read. Loads the string catalogs
// (Swift SettingsText pairs across desktop/native Sources, plus the cockpit
// help triples) and asserts each LBL wording rule that is checkable from the
// catalogs on Linux. Rules that need visual/device evidence are marked todo
// with the reason.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const product = { test: (title, ...rest) => test(`reads product files: ${title}`, ...rest) };
const pairs = [];
const cjk = /[一-鿿]/;
const quoted = '"((?:[^"\\\\\\n]|\\\\.)*)"';
// Every form the shipped code uses to pair the two languages, across line breaks.
const swiftForms = [
  [new RegExp(`(?:SettingsText\\(|\\.init\\(|label\\()\\s*${quoted}\\s*,\\s*${quoted}\\s*[,)]`, "g"), 1, 2],
  [new RegExp(`\\bcopy\\(\\s*${quoted}\\s*,\\s*${quoted}\\s*\\)`, "g"), 2, 1],
  // Catalogue rows: .init(.key, title en, title zh, subtitle en, subtitle zh)
  [new RegExp(`\\.init\\(\\.\\w+\\s*,\\s*${quoted}\\s*,\\s*${quoted}`, "g"), 1, 2],
  // The titles may be expressions, as in the login row.
  [new RegExp(`\\.init\\(\\.\\w+\\s*,\\s*[^,\\n]+,\\s*[^,\\n]+,\\s*${quoted}\\s*,\\s*${quoted}`, "g"), 1, 2],
  [new RegExp(`\\b(?:english|isEnglish)\\s*\\?\\s*${quoted}\\s*:\\s*${quoted}`, "g"), 1, 2],
  [new RegExp(`\\b(?:zh|chinese|isChinese)\\s*\\?\\s*${quoted}\\s*:\\s*${quoted}`, "g"), 2, 1],
  [new RegExp(`==\\s*\\.chinese\\s*\\?\\s*${quoted}\\s*:\\s*${quoted}`, "g"), 2, 1],
  [new RegExp(`==\\s*\\.english\\s*\\?\\s*${quoted}\\s*:\\s*${quoted}`, "g"), 1, 2],
];
// The TE Settings pages (#2404) pair their strings as t(zh, en). Scoped to their files: other `t` helpers differ.
const teSettingsPage = /^TE\w+Section\.swift$/;
const teSettingsForms = [[new RegExp(`\\bt\\(\\s*${quoted}\\s*,\\s*${quoted}\\s*\\)`, "g"), 2, 1]];
const single = "'((?:[^'\\\\\\n]|\\\\.)*)'";
const webForms = [
  [new RegExp(`\\['[^']*',\\s*${single},\\s*${single}`, "g"), 1, 2],
  [new RegExp(`===?\\s*'en'\\s*\\?\\s*${single}\\s*:\\s*${single}`, "g"), 1, 2],
  [new RegExp(`\\b(?:en|english)\\s*\\?\\s*${single}\\s*:\\s*${single}`, "g"), 1, 2],
];
function collect(rel, text, forms, into = pairs) {
  for (const [pattern, enAt, zhAt] of forms) {
    for (const m of text.matchAll(pattern)) {
      // Most forms also match non-text calls, so a pair needs Chinese on a side. SettingsText is always text.
      if (!cjk.test(m[zhAt]) && !cjk.test(m[enAt]) && !m[0].startsWith("SettingsText(")) continue;
      const line = text.slice(0, m.index).split("\n").length;
      into.push({ en: m[enAt], zh: m[zhAt], at: `${rel}:${line}` });
    }
  }
}
function walk(dir, extension, forms) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "Tests" && e.name !== "node_modules" && e.name !== ".tmp") walk(p, extension, forms); continue; }
    if (!e.name.endsWith(extension)) continue;
    collect(path.relative(root, p), fs.readFileSync(p, "utf8"), teSettingsPage.test(e.name) ? [...forms, ...teSettingsForms] : forms);
  }
}
walk(path.join(root, "desktop", "native"), ".swift", swiftForms);
walk(path.join(root, "desktop", "cockpit", "src"), ".ts", webForms);
// Interpolated code is not text the reader sees.
const plain = (text) => {
  let out = "", depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (!depth && text[i] === "\\" && text[i + 1] === "(") { depth = 1; i++; continue; }
    if (!depth && text[i] === "$" && text[i + 1] === "{") { depth = 1; i++; continue; }
    if (depth) { if ("({".includes(text[i])) depth++; if (")}".includes(text[i])) depth--; continue; }
    out += text[i];
  }
  return out.replace(/\\[nt"']/g, " ");
};
for (const p of pairs) { p.en = plain(p.en); p.zh = plain(p.zh); }
const zh = pairs.map((p) => p.zh);
const en = pairs.map((p) => p.en);

const deckTour = fs.readFileSync(path.join(root, "desktop/cockpit/src/strings/te/tour.ts"), "utf8");
const deckGuide = fs.readFileSync(path.join(root, "desktop/cockpit/src/skins/te/tour.ts"), "utf8");

product.test("#3467: the Deck tour omits the retired step in both languages", () => {
  const copy = [...deckTour.matchAll(new RegExp(single, "g"))].map((match) => match[1]);
  assert.ok(copy.some((text) => cjk.test(text)), "expected Chinese tour text");
  assert.ok(copy.some((text) => /[a-z]/i.test(text)), "expected English tour text");
  for (const text of copy) assert.doesNotMatch(text, /porthole|Model (?:Map|Fleet)|舷窗|星图|模型舰队/i);
});

product.test("#3467: first run has no native tour invitation or replay panel", () => {
  for (const file of ["ModelPlanSettings/FeatureTour", "ModelPlanAppIntegration/TourCoordinator",
    "ModelPlanAppIntegration/TourPresenter", "ModelPlanAppIntegration/TourInvitePoller"]) {
    const [module, name] = file.split("/");
    assert.equal(fs.existsSync(path.join(root, "desktop/native", module, "Sources", module, name + ".swift")), false, file);
  }
  const app = fs.readFileSync(path.join(root,
    "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineDockMenuApplication.swift"), "utf8");
  assert.doesNotMatch(app, /startTourFromFirstRun|TourCoordinator|TourText/);
});

product.test("#3467: both Deck languages cover all five highlights", () => {
  const steps = [...deckTour.matchAll(/steps: \[([\s\S]*?)\n    \]/g)];
  assert.equal(steps.length, 2);
  for (const [, rows] of steps) assert.equal(rows.match(/^\s*\['/gm)?.length, 5);
  const highlights = deckGuide.match(/const highlights = \[([\s\S]*?)\] as const/);
  assert.equal(highlights?.[1].match(/\[/g)?.length, 5);
  assert.match(deckGuide, /words\.steps\[step - 1\]/);
  assert.match(deckGuide, /highlights\[step - 1\]/);
});

product.test("#3467: Deck progress counts the current highlight in both languages", () => {
  assert.match(deckGuide, /words\.progress\.replace\('\{n\}', String\(step\)\)\.replace\('\{total\}', String\(highlights\.length\)\)/);
  assert.match(deckGuide, /aria-label="\$\{html\(progress\)\}"/);
  assert.match(deckGuide, /highlights\.map\(\(_, index\) => .*index \+ 1 === step/);
  const labels = [...deckTour.matchAll(/progress: '([^']+)'/g)].map(([, label]) =>
    label.replace("{n}", "5").replace("{total}", "5"));
  assert.deepEqual(labels, ["Step 5 of 5", "第 5 步，共 5 步"]);
});

product.test("#3467: the cockpit has no retired native tour anchor queries", () => {
  const sources = path.join(root, "desktop/native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb");
  for (const file of ["CockpitWindowController+Layout.swift", "CockpitWindowController.swift", "EngineCockpitCoordinator.swift"]) {
    assert.doesNotMatch(fs.readFileSync(path.join(sources, file), "utf8"), /refreshTourAnchors|tourAnchorFrames/, file);
  }
  assert.doesNotMatch(deckGuide, /data-shutter|data-bigfield|fd-cap|fd-travel/);
});

product.test("#3467: saved native tours grant no field hint and ordinary hints still require dwell and an unseen hint", () => {
  const hints = fs.readFileSync(path.join(root,
    "desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/FirstUseHints.swift"), "utf8");
  assert.doesNotMatch(hints, /TourProgress|tourEnablesHint|preferences\.tour/);
  const minimal = hints.slice(hints.indexOf("func contextSupports("), hints.indexOf("func allowed("));
  assert.match(minimal, /case \.drag: return context\.dockReveal != nil && preferences\.reveals >= 2\s+default: return false/);
  assert.doesNotMatch(minimal, /case \.field/);
  const dwell = hints.slice(hints.indexOf("func beginDwell("), hints.indexOf("func cancelDwell("));
  assert.match(dwell, /\[\.ignition,\.field,\.drag\]\.contains\(kind\), !preferences\.seen\.contains\(kind\)/);
  assert.match(dwell, /!context\.v1MinimalHints \|\| contextSupports\(kind\)/);
  assert.match(dwell, /dwell\[kind\] = now \+ Self\.dwellSeconds/);
  assert.match(hints, /dwellSeconds = 0\.5\b/);
  assert.match(hints, /let ready = dwell\.filter \{ now >= \$0\.value \}/);
  assert.match(hints, /for kind in ready \{ .*dwellReady\.insert\(kind\); request\(kind\) \}/);
  const allowed = hints.slice(hints.indexOf("func allowed("), hints.indexOf("func offerContextualTriggers("));
  assert.match(allowed, /guard contextSupports\(kind\), !preferences\.seen\.contains\(kind\)/);
  assert.match(allowed, /\[\.ignition,\.field,\.drag\]\.contains\(kind\) && !dwellReady\.contains\(kind\)/);
});

product.test("#4467: the hover card without a forecast uses card-cannot-tell in both languages", () => {
  const rows = JSON.parse(fs.readFileSync(path.join(root, "desktop/tests/shared/states/widget.json"), "utf8"));
  const row = rows.find(row => row.id === "card-cannot-tell");
  assert.ok(row, "missing card-cannot-tell");

  const swift = fs.readFileSync(path.join(root,
    "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEHoverCard.swift"), "utf8");
  // Read only the else of the lasting forecast, between the remaining-quota check and the reset line.
  const quota = swift.match(/else if reading\.remainingPercent != nil \{([\s\S]*?)reason = TEWidgetCardWords\.reset\(/);
  assert.ok(quota, "missing remaining-quota branch");
  const fallback = quota[1].match(/if lasts \{[^{}]*\}\s*else \{([^{}]*)\}/);
  assert.ok(fallback, "missing no-forecast branch");
  const headline = fallback[1].match(new RegExp('conclusion\\s*=\\s*english\\s*\\?\\s*' + quoted + '\\s*:\\s*' + quoted));
  assert.ok(headline, "expected a shared English and Chinese fallback headline");
  assert.deepEqual({ en: headline[1], zh: headline[2] }, { en: row.en, zh: row.zh });
});

// Budgets need each string's surface, which the code does not record.
const KNOWN = {
  "LBL-2.2-06": "budget classes (silkscreen/card) are not recorded in the catalog; needs per-surface tagging",
};
const todo = (id) => (KNOWN[id] ? { todo: KNOWN[id] } : {});
const notCatalog = (id, lane) => `${id}: not catalog-checkable — needs device/render evidence (${lane})`;

test("LBL-2.2-01 strip controls carry symbols, no text legends", { todo: notCatalog("LBL-2.2-01", "READERS") }, () => {});
test("LBL-2.2-02 other controls carry 1-2 word silkscreen label or symbol", { todo: notCatalog("LBL-2.2-02", "READERS") }, () => {});
test("LBL-2.2-03 toggle prints both states, active lit, controls never move", { todo: notCatalog("LBL-2.2-03", "READERS") }, () => {});
test("LBL-2.2-04 actions use symbols", { todo: notCatalog("LBL-2.2-04", "READERS") }, () => {});

test("LBL-2.2-05 every visible string goes through the two complete zh-CN/en tables", todo("LBL-2.2-05"), () => {
  assert.ok(pairs.length >= 150, `expected a substantial catalog, found ${pairs.length}`);
  for (const p of pairs) {
    assert.ok(p.en.length > 0, `empty english side at ${p.at}`);
    assert.ok(p.zh.length > 0, `empty chinese side at ${p.at}`);
  }
});

test("LBL-2.2-06 string length budgets", todo("LBL-2.2-06"), () => {
  // silkscreen CJK 2-4 chars, Latin <=10; card lines <=28 — classes not tagged in the catalog.
  assert.fail("silkscreen/card string classes are not recorded; cannot assert budgets from the catalog");
});

const englishTokensAllowed = ["ALERT", "MCP", "Codex", "GLM", "ZCode", "Z.ai", "OpenCode", "Cursor", "Copilot",
  "Qwen", "Kimi", "Kiro", "Grok", "MiniMax", "DeepSeek", "api.deepseek.com", "Gemini", "Claude", "Antigravity", "Amp", "Droid", "token", "Token",
  "API", "JSON", "CLI", "3D", "Esc", "Escape", "macOS", "Mac", "MIT",
  // D327 resource plugin: the CPU readout ("CPU 96%") and the GB unit stay as written in the Chinese UI.
  "CPU", "GB",
  "Go", "Node.js", "api.z.ai", "z.ai", "open.bigmodel.cn", "bigmodel.cn", "opencode.ai"];
const englishPhrasesAllowed = ["Claude Code", "ModelPlan", "Model Plan", "Intel",
  // environment variable names the user must type exactly (never translated)
  "OPENCODE_API_KEY", "DEEPSEEK_API_KEY",
  // owner 11-22 (D380 follow-up): the GLM pasted-key copy keeps "key" as written
  "API key", "粘贴 key", "获取 key"];
test("LBL-2.2-07 no English inside the Chinese UI except ALERT, model names and units", todo("LBL-2.2-07"), () => {
  const bad = [];
  for (const p of pairs) {
    let s = p.zh;
    for (const phrase of englishPhrasesAllowed) s = s.split(phrase).join(" ");
    const hits = s.match(/[A-Za-z][A-Za-z.]{1,}/g) ?? [];
    for (const h of hits) if (!englishTokensAllowed.includes(h)) bad.push(`${h} in "${p.zh}" (${p.at})`);
  }
  assert.deepEqual(bad, []);
});

test("LBL-2.2-08 product name is ModelPlan, one word", todo("LBL-2.2-08"), () => {
  for (const p of pairs) {
    const hit = p.en.match(/model\s?plan\w*/i) ?? p.zh.match(/model\s?plan\w*/i);
    assert.ok(!hit || hit[0] === "ModelPlan", `${p.at}: "${hit?.[0]}" is not the one-word ModelPlan`);
  }
});

test("LBL-2.2-09 relative times only; no calendar dates for resets or expiries", todo("LBL-2.2-09"), () => {
  const dateish = /(\d{4}\s*年)|(\d{1,2}\s*月\d{1,2}\s*日)|(\d{1,2}\/\d{1,2}\/\d{2,4})|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d/;
  for (const p of pairs) {
    assert.doesNotMatch(p.zh, dateish, `zh "${p.zh}" (${p.at})`);
    assert.doesNotMatch(p.en, dateish, `en "${p.en}" (${p.at})`);
  }
});

// #4470 fixes the exact spoken state of the tucked strip in both languages.
const stripSource = "desktop/native/ModelPlanDock/Native/DockTEStrip.swift:";
const stripState = pairs.find(p => p.at.startsWith(stripSource) &&
  p.en === "Widget (tucked away)" && p.zh === "挂件（已收起）");
product.test("#4470: the tucked strip speaks the state from the widget table", () => {
  const widget = JSON.parse(fs.readFileSync(path.join(root, "desktop/tests/shared/states/widget.json"), "utf8"));
  const row = widget.find(row => row.id === "strip-label");
  assert.deepEqual([stripState?.en, stripState?.zh], [row.en.split(": ")[0], row.zh.split("：")[0]]);
});

test("LBL-2.2-10 one name per concept across surfaces", todo("LBL-2.2-10"), () => {
  // D935 gives just the Glance key its own name. Require the approved pair there and keep
  // the Deck rule for every other label, including other labels in the same file.
  const glance = JSON.parse(fs.readFileSync(path.join(root, "desktop/tests/shared/states/glance.json"), "utf8"));
  const key = glance.find(row => row.id === "top-key-full-panel");
  const source = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEGlanceNativeContent.swift:";
  const panelKeys = pairs.filter(p => p.at.startsWith(source) && p.en === key.en && p.zh === key.zh);
  assert.deepEqual(panelKeys.map(({ en, zh }) => [en, zh]), [["Full panel", "完整面板"]]);
  // D981 names the system Dock command explicitly. Require exactly one approved pair
  // in the menu catalogue and apply the ordinary Deck glossary to every other string.
  const dockSource = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsText.swift:";
  const dockCommand = pairs.filter(p => p.at.startsWith(dockSource) && p.en === "Close Deck");
  assert.deepEqual(dockCommand.map(({ en, zh }) => [en, zh]), [["Close Deck", "收起大面板"]]);
  const deckPairs = pairs.filter(p => p !== panelKeys[0] && p !== dockCommand[0] && p !== stripState);
  // These TE strings are stored in separate locale blocks with matching keys.
  for (const [file, key, literal] of [
    ["tour.ts", "label", single],
  ]) {
    const at = `desktop/cockpit/src/strings/te/${file}`;
    const text = fs.readFileSync(path.join(root, at), "utf8");
    const matches = [...text.matchAll(new RegExp(`^\\s+${key}:\\s*${literal}`, "gm"))];
    assert.equal(matches.length, 2, `expected both languages for ${key} in ${at}`);
    deckPairs.push({ en: matches[0][1], zh: matches[1][1], at });
  }
  const mismatches = deckPairs.filter(({ en, zh }) =>
    /\bDeck\b/.test(en) !== zh.includes("完整面板") ||
    /\bfull panel\b/i.test(en) ||
    (/widget/i.test(en) && !en.includes("Quota Bar")));
  assert.deepEqual(mismatches, []);
});

test("LBL-2.2-11 reset count wording (D428: 额外重置次数 / banked resets); never 重置卡 / reset cards", todo("LBL-2.2-11"), () => {
  for (const p of pairs) {
    assert.doesNotMatch(p.zh, /重置卡/, `${p.at}`);
    assert.doesNotMatch(p.en, /reset cards?/i, `${p.at}`);
  }
});

test("LBL-2.2-12 quota is what is left (额度 · 剩余 / Quota · left)", todo("LBL-2.2-12"), () => {
  assert.ok(
    pairs.some((p) => p.zh.includes("剩余") && /left|remaining/i.test(p.en)),
    "no catalog line frames quota as what is left (剩余/left)",
  );
});

test("LBL-2.2-13 user-visible surface and part names (glossary)", todo("LBL-2.2-13"), () => {
  const glossary = [["额度条", "Quota Bar"], ["完整面板", "Deck"], ["舷窗", "Porthole"], ["公共屏", "Main screen"],
    ["档位推杆", "Effort sliders"], ["告警灯", "Alert lamp"], ["启动键", "Launch button"], ["细条", "Sliver"]];
  const missing = glossary.filter(([z]) => !zh.some((s) => s.includes(z)));
  assert.deepEqual(missing, []);
});

test("LBL-2.2-14 public reset wording, full and narrow", todo("LBL-2.2-14"), () => {
  assert.ok(zh.some((s) => s.includes("已公告")), "announced-reset wording (已公告, D519) missing");
  assert.ok(zh.some((s) => s.includes("已重置")), "confirmed-reset wording (已重置) missing");
});

const internalWords = ["source scope", "read here", "observation", "fixture", "envelope", "观测", "未报告单位", "读数可用", "在设置检查读取权限", "正在显示保留的旧读数在允许时刷新"];
// Owner-approved product terms that contain an internal word: D544 (2026-12-03, confirm item 01-api-accounts-0) approved
// "观测基准" (observed baseline) as the API ring's denominator name. Only that exact term is exempt; a bare "观测" still fails.
const approvedTerms = ["观测基准"];
const internalHits = (list) => list.flatMap((p) => { const zhText = approvedTerms.reduce((s, t) => s.split(t).join(""), p.zh); return internalWords.filter((w) => p.en.toLowerCase().includes(w) || zhText.includes(w)).map((w) => `${w} (${p.at})`); });
test("LBL-2.2-15 avoid internal words in UI", todo("LBL-2.2-15"), () => {
  assert.deepEqual(internalHits(pairs), []);
});

// The scanner itself: each of these once passed unseen.
test("the scanner sees a missing language, an expression title and any case", () => {
  const seen = [];
  collect("control", `SettingsText("Synthetic missing Chinese", "")
SettingsText("", "缺少英文")
.init(.login,LoginSetting.title.english,LoginSetting.title.chinese,"A fixture line","合成行")
SettingsText("Observation details", "合成读取说明")
SettingsText("Plain words", "尚未观测")`, swiftForms, seen);
  assert.equal(seen.filter((p) => !p.en || !p.zh).length, 2);
  assert.ok(seen.some((p) => p.en === "A fixture line"));
  assert.deepEqual(internalHits(seen).map((hit) => hit.split(" ")[0]), ["observation", "观测", "fixture"]);
});

test("LBL-2.2-16 ALERT stays English on the lamp face in both languages", todo("LBL-2.2-16"), () => {
  for (const p of pairs) {
    if (/\bALERT\b/.test(p.en)) assert.match(p.zh, /\bALERT\b/, `${p.at}: zh must keep ALERT`);
    if (/警告/.test(p.zh)) assert.doesNotMatch(p.en, /\bALERT\b/, `${p.at}: en uses ALERT but zh translates it`);
  }
});

test("LBL-2.2-17 speed and today figures name their basis in help", todo("LBL-2.2-17"), () => {
  assert.ok(zh.some((s) => s.includes("近 60 秒")), "last-60s basis caption missing");
  assert.ok(zh.some((s) => s.includes("今天平均")), "today-average basis caption missing");
  assert.ok(zh.some((s) => s.includes("平均")), "session-average basis caption missing");
});

test("LBL-2.2-18 language setting offers Chinese and English", todo("LBL-2.2-18"), () => {
  assert.ok(en.some((s) => /\bEnglish\b/.test(s)) && zh.some((s) => s.includes("中文")),
    "language options (English/中文) missing from the catalogs");
});

test("LBL-2.2-19 default UI language on first launch", { todo: notCatalog("LBL-2.2-19", "M6") }, () => {});
test("LBL-2.2-20 each surface renders in one language with glossary terms", { todo: notCatalog("LBL-2.2-20", "M6") }, () => {});

test("LBL-2.2-21 额度条 / Quota Bar everywhere user-visible", todo("LBL-2.2-21"), () => {
  for (const p of pairs) {
    if (p === stripState) continue;
    if (p.zh.includes("挂件")) assert.match(p.zh, /额度条/, `${p.at}: 挂件 without 额度条`);
    if (/Widget/i.test(p.en)) assert.match(p.en, /Quota Bar/, `${p.at}: widget name not canonical`);
  }
});
