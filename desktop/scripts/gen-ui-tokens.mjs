// SPDX-License-Identifier: MIT
// Generates the web and native colour tokens from desktop/shared/ui-tokens.json (D516/D519, STANDARD section 3).
//   node desktop/scripts/gen-ui-tokens.mjs          write
//   node desktop/scripts/gen-ui-tokens.mjs --check  fail when a generated file differs
import {readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';

const here=dirname(fileURLToPath(import.meta.url));
const desktop=resolve(here,'..');
export const TOKENS=JSON.parse(readFileSync(resolve(desktop,'shared/ui-tokens.json'),'utf8'));
export const CSS_OUT='cockpit/prototype/prototype-tokens.css';
export const TS_OUT='cockpit/src/ui-tokens.ts';
export const SWIFT_OUT=[
 'native/ModelPlanInstruments/Sources/ModelPlanInstruments/UIToken.swift',
 'native/ModelPlanDock/Native/UIToken.swift',
 'native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/UIToken.swift',
 'native/ModelPlanSettings/Sources/ModelPlanSettings/UIToken.swift',
 'native/Sources/ModelPlanPrimitives/UIToken.swift',
];
const colours={...TOKENS.skins.rocket.colours,...TOKENS.colours};
const entries=Object.entries(colours);
const teWordmark=Object.entries(TOKENS.skins.te).map(([finish,tokens])=>[finish,tokens.wordmark]);
const rgb=hex=>[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));
const f=n=>(n/255).toFixed(6).replace(/0+$/,'').replace(/\.$/,'.0');

export function css(){
 const dark=entries.map(([,t])=>`${t.css}:${t.dark}`).join(';');
 const day=entries.filter(([,t])=>t.css!=='--lcd-ink'&&t.css!=='--lcd-muted').map(([,t])=>`${t.css}-day:${t.day}`).join(';');
 const te=teWordmark.map(([finish,colour])=>`--te-wordmark-${finish}:${colour}`).join(';');
 return `/* SPDX-License-Identifier: MIT */
/* GENERATED from desktop/shared/ui-tokens.json by desktop/scripts/gen-ui-tokens.mjs. Do not edit. */
:root{${dark};
 ${day};
 ${te};
 --hint-normal:var(--ink-2);--hint-normal-label:var(--lcd-muted);--hint-notice:var(--trial);--hint-alert:var(--st-crit-text);--hint-alert-mark:var(--st-low)}
`;
}
// D516 hint levels: one token per level, resolved from the table's `hints` section (normal / notice / alert).
const swiftOf=name=>{const t=colours[name];if(!t)throw new Error('unknown hint token '+name);return t.swift;};
function hintLines(){const h=TOKENS.hints;return [
 `    /// Hint level normal: value ink.\n    static var hintNormal: NSColor { ${swiftOf(h.normal.value)} }`,
 `    /// Hint level normal: label ink.\n    static var hintNormalLabel: NSColor { ${swiftOf(h.normal.label)} }`,
 `    /// Hint level notice.\n    static var hintNotice: NSColor { ${swiftOf(h.notice.value)} }`,
 `    /// Hint level alert: text.\n    static var hintAlert: NSColor { ${swiftOf(h.alert.text)} }`,
 `    /// Hint level alert: mark.\n    static var hintAlertMark: NSColor { ${swiftOf(h.alert.mark)} }`].join('\n');}
export function swift(){
 const lines=entries.map(([name,t])=>{const [dr,dg,db]=rgb(t.dark),[yr,yg,yb]=rgb(t.day);
  return `    static let ${t.swift}: NSColor = dynamic(dark: (${f(dr)}, ${f(dg)}, ${f(db)}), day: (${f(yr)}, ${f(yg)}, ${f(yb)})) // ${name} ${t.dark} / ${t.day}`;}).join('\n');
 const series=TOKENS.chartSeries.map(h=>{const [r,g,b]=rgb(h);return `NSColor(srgbRed: ${f(r)}, green: ${f(g)}, blue: ${f(b)}, alpha: 1)`;}).join(', ');
 const wordmark=Object.fromEntries(teWordmark.map(([finish,colour])=>[finish,`(${rgb(colour).map(f).join(', ')})`]));
 return `// SPDX-License-Identifier: MIT
// GENERATED from desktop/shared/ui-tokens.json by desktop/scripts/gen-ui-tokens.mjs. Do not edit.
// D516/D519: one colour table for web and native. System colours stay on AppKit controls and window chrome only;
// status, notice and star meaning comes from here, never from systemRed/Orange/Green/Blue/Yellow or controlAccentColor.
import AppKit

enum UIToken {
    private static func dynamic(dark: (CGFloat, CGFloat, CGFloat), day: (CGFloat, CGFloat, CGFloat)) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let c = isDark ? dark : day
            return NSColor(srgbRed: c.0, green: c.1, blue: c.2, alpha: 1)
        }
    }
${lines}
    /// D753: the wordmark and monochrome mark share the surface's TE finish ink.
    static func teWordmark(black: Bool) -> NSColor {
        let rgb: (CGFloat, CGFloat, CGFloat) = black ? ${wordmark.black} : ${wordmark.silver}
        return NSColor(srgbRed: rgb.0, green: rgb.1, blue: rgb.2, alpha: 1)
    }
${hintLines()}
    /// Chart series: maker accents and neutral hues, never status hues (STANDARD 3, rule 2).
    static let chartSeries: [NSColor] = [${series}]
}
`;
}
export function ts(){
 const lines=entries.map(([name,t])=>` /** ${name}: dark ${t.dark}, day ${t.day} */\n ${t.swift}:'${t.dark}',`).join('\n');
 return `// SPDX-License-Identifier: MIT
// GENERATED from desktop/shared/ui-tokens.json by desktop/scripts/gen-ui-tokens.mjs. Do not edit.
// Dark values for canvas, SVG attributes and inline styles that cannot take a CSS variable (D516/D519).
export const UI_TOKEN={\n${lines}\n} as const;\n`;
}
const outputs=()=>[[CSS_OUT,css()],[TS_OUT,ts()],...SWIFT_OUT.map(p=>[p,swift()])];
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const check=process.argv.includes('--check');let bad=0;
 for(const [rel,text] of outputs()){const p=resolve(desktop,rel);
  if(check){if(!existsSync(p)||readFileSync(p,'utf8')!==text){console.error('stale: '+rel);bad++;}}
  else writeFileSync(p,text);}
 if(bad){console.error('run: node desktop/scripts/gen-ui-tokens.mjs');process.exit(1);}
}
