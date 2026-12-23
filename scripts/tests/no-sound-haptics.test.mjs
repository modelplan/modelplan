// SPDX-License-Identifier: MIT
// MOT-2.3-12 prohibits app sound and haptics. D696 allows the TE dial's native alignment detent
// with Reduce Motion off, and only while the web deck drives it: the native deck gives its own. The cockpit web page cannot create audio or vibrate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../..', import.meta.url));

const NATIVE = /\b(NSSound|NSBeep|NSHapticFeedbackManager|NSHapticFeedbackPerformer|CHHapticEngine|CHHapticPattern|AVAudioEngine|AVAudioPlayer|AVAudioSession|AVAudioPlayerNode|AVPlayer|AVQueuePlayer|AVSpeechSynthesizer|AudioServicesPlaySystemSound|AudioServicesPlayAlertSound|AudioToolbox|SystemSoundID|NSUserNotification\.defaultSoundName|UNNotificationSound|\.sound\s*=)/;
const KEY_CLICK_PATH = join('desktop','cockpit','src','skins','te','key-click.ts');
const KEY_CLICK_TYPE = /let context: AudioContext \| undefined;/;
const KEY_CLICK = /if \(!enabled \|\| typeof AudioContext !== 'function'\) return;\n      const audio = context \?\?= new AudioContext\(\);/;
const WEB = /\b(?:new\s+Audio\s*\(|AudioContext|webkitAudioContext|SpeechSynthesisUtterance|speechSynthesis|navigator\.vibrate)|<audio\b/;
const DETENT_PATH = join('desktop', 'native', 'ModelPlanAppIntegration', 'Sources', 'ModelPlanAppIntegration',
  'CommunityCockpitApplicationFactory.swift');
const DETENT_BRANCH = new RegExp([
  String.raw`^([ \t]*)case \.deckDetent:`,
  String.raw`\1    if owner\.currentPage\?\.hasNativeDeck != true && !owner\.appearance\.reduceMotion && owner\.teFeel\.haptics \{`,
  String.raw`\1        NSHapticFeedbackManager\.defaultPerformer\.perform\(\.alignment, performanceTime: \.now\)`,
  String.raw`\1    \}`,
  String.raw`(?=\1case \.)`,
].join('\n'), 'm');
// D803 (merged interaction spec rows 7 and 8, plan row P2-25): the TE feedback layer may play its bundled press samples
// (NSSound) and the three approved haptics (NSHapticFeedbackManager / Performer). Only these two files, only these names.
const FEEDBACK_DIR = join('desktop', 'native', 'ModelPlanTEShell', 'Sources', 'ModelPlanTEShell', 'Feedback');
const FEEDBACK_FILES = new Set(['TEFeedback.swift', 'TEFeedbackAppKit.swift'].map(name => join(FEEDBACK_DIR, name)));
const FEEDBACK_NAMES = /\b(NSSound|NSHapticFeedbackManager|NSHapticFeedbackPerformer)\b/g;
const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

function files(dir, extensions) {
  const found = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.build' || name === '.tmp' || name === '.git') continue;
    const path = join(dir, name), info = statSync(path);
    if (info.isDirectory()) found.push(...files(path, extensions));
    else if (extensions.some(e => name.endsWith(e))) found.push(path);
  }
  return found;
}
const strippedSource = path => strip(readFileSync(path, 'utf8'));
function excludeApprovedFeedback(path, source) {
  return FEEDBACK_FILES.has(path) ? source.replace(FEEDBACK_NAMES, name => ' '.repeat(name.length)) : source;
}
function excludeApprovedDetent(path, source) {
  if (path === DETENT_PATH) return source.replace(DETENT_BRANCH, branch => branch.replace(/[^\n]/g, ' '));
  return excludeApprovedFeedback(path, source);
}
const offenders = (paths, pattern, source = strippedSource) => paths.flatMap(path =>
  source(path).split('\n').flatMap((line, i) => pattern.test(line) ? [`${relative(root, path)}:${i + 1}: ${line.trim()}`] : []));

test('MOT-2.3-12 the scanner recognises every sound, speech and haptic entry point', () => {
  for (const sample of ['NSSound.beep()', 'NSSound(named: "Tink")?.play()', 'NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)', 'AudioServicesPlaySystemSound(1104)', 'let p = AVAudioPlayer()', 'content.sound = .default', 'import AudioToolbox'])
    assert.match(sample, NATIVE, sample);
  for (const sample of ['new Audio("a.mp3").play()', 'new AudioContext()', 'navigator.vibrate(10)', '<audio src="x">'])
    assert.match(sample, WEB, sample);
  // Comments and strings about the rule are not offenders; code is.
  assert.equal(strip('// NSSound is never used\nlet x = 1\n/* AVAudioPlayer */').includes('NSSound'), false);
});

test('D696 only exempts the guarded alignment detent in the cockpit intent handler', () => {
  const source = strippedSource(join(root, DETENT_PATH));
  const branch = source.match(DETENT_BRANCH)?.[0];
  assert.ok(branch, 'missing the approved detent and its Reduce Motion guard');
  const example = branch + '        case .close: break';
  assert.doesNotMatch(excludeApprovedDetent(DETENT_PATH, example), NATIVE);
  assert.match(excludeApprovedDetent('Other.swift', example), NATIVE);
  assert.match(excludeApprovedDetent(DETENT_PATH, example.replace('!owner.appearance.reduceMotion', 'true')), NATIVE);
  assert.match(excludeApprovedDetent(DETENT_PATH, example.replace('owner.currentPage?.hasNativeDeck != true && ', '')), NATIVE);
  assert.match(excludeApprovedDetent(DETENT_PATH, example.replace('.alignment,', '.generic,')), NATIVE);
  assert.match(excludeApprovedDetent(DETENT_PATH, example + '\nNSBeep()'), NATIVE);
});

test('D803 exempts only the NSSound and haptic names, only in the two TEFeedback files', () => {
  const sample = 'let s = NSSound(contentsOf: url, byReference: false)\nNSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)';
  const [appKit] = [...FEEDBACK_FILES].filter(p => p.endsWith('TEFeedbackAppKit.swift'));
  assert.doesNotMatch(excludeApprovedDetent(appKit, sample), NATIVE);
  // the same code in any other file stays banned, including a sibling in the Feedback directory
  assert.match(excludeApprovedDetent(join(FEEDBACK_DIR, 'Other.swift'), sample), NATIVE);
  assert.match(excludeApprovedDetent(join('desktop', 'native', 'ModelPlanTEShell', 'Sources', 'ModelPlanTEShell', 'Controls', 'TEPressMachine.swift'), sample), NATIVE);
  // inside the approved files every other sound or haptic entry point stays banned
  for (const banned of ['NSBeep()', 'let p = AVAudioPlayer()', 'CHHapticEngine()', 'AudioServicesPlaySystemSound(1104)'])
    assert.match(excludeApprovedDetent(appKit, sample + '\n' + banned), NATIVE, banned);
});

test('MOT-2.3-12 native sources play no sounds or unapproved haptics', () => {
  const native = [...files(join(root, 'desktop/native'), ['.swift']), ...files(join(root, 'clients/swift'), ['.swift'])];
  assert.ok(native.length > 100, `scanned ${native.length} Swift files`);
  assert.deepEqual(offenders(native, NATIVE, path => excludeApprovedDetent(relative(root, path), strippedSource(path))), []);
});

test('D696 exempts one opt-in TE key click', () => {
  const path = join(root, KEY_CLICK_PATH), source = strippedSource(path);
  assert.match(source, KEY_CLICK);
  assert.doesNotMatch(source.replace(KEY_CLICK, '').replace(KEY_CLICK_TYPE, ''), WEB);
});
const webFiles = () => ['desktop/cockpit/src', 'desktop/cockpit/prototype', 'desktop/cockpit/web', 'desktop/cockpit/study', 'desktop/cockpit/shared'].flatMap(dir => files(join(root, dir), ['.ts', '.js', '.mjs', '.html']));

test('MOT-2.3-12 the web scan includes the shared runtime the cockpit build packages', () => {
  const scanned = new Set(webFiles().map(path => relative(root, path)));
  // One module from each level of build.mjs sharedModules, so a shallow or partial walk fails too.
  for (const name of ['i18n.js', 'mfd-pages/fmt.js', 'strings/common.js'])
    assert.ok(scanned.has(join('desktop', 'cockpit', 'shared', 'runtime', name)), `not scanned: shared/runtime/${name}`);
});
test('MOT-2.3-12 the cockpit web page creates no unapproved audio and does not vibrate', () => {
  const web = webFiles();
  assert.ok(web.length > 20, `scanned ${web.length} web files`);
  assert.deepEqual(offenders(web, WEB, path => relative(root, path) === KEY_CLICK_PATH ? strippedSource(path).replace(KEY_CLICK, key => key.replace(/[^\n]/g, ' ')).replace(KEY_CLICK_TYPE, '') : strippedSource(path)), []);
});
