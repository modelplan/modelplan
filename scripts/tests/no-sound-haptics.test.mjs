// SPDX-License-Identifier: MIT
// MOT-2.3-12 prohibits app sound and haptics. D696 allows the TE dial's native alignment detent
// with Reduce Motion off. The cockpit web page cannot create audio or vibrate.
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
  String.raw`\1    if !owner\.appearance\.reduceMotion && owner\.teFeel\.haptics \{`,
  String.raw`\1        NSHapticFeedbackManager\.defaultPerformer\.perform\(\.alignment, performanceTime: \.now\)`,
  String.raw`\1    \}`,
  String.raw`(?=\1case \.)`,
].join('\n'), 'm');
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
function excludeApprovedDetent(path, source) {
  if (path !== DETENT_PATH) return source;
  return source.replace(DETENT_BRANCH, branch => branch.replace(/[^\n]/g, ' '));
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
  assert.match(excludeApprovedDetent(DETENT_PATH, example.replace('.alignment,', '.generic,')), NATIVE);
  assert.match(excludeApprovedDetent(DETENT_PATH, example + '\nNSBeep()'), NATIVE);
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
test('MOT-2.3-12 the cockpit web page creates no unapproved audio and does not vibrate', () => {
  const web = ['desktop/cockpit/src', 'desktop/cockpit/prototype', 'desktop/cockpit/web', 'desktop/cockpit/study'].flatMap(dir => files(join(root, dir), ['.ts', '.js', '.mjs', '.html']));
  assert.ok(web.length > 20, `scanned ${web.length} web files`);
  assert.deepEqual(offenders(web, WEB, path => relative(root, path) === KEY_CLICK_PATH ? strippedSource(path).replace(KEY_CLICK, key => key.replace(/[^\n]/g, ' ')).replace(KEY_CLICK_TYPE, '') : strippedSource(path)), []);
});
