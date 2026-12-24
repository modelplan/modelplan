// SPDX-License-Identifier: MIT
// D696: the short TE key click is opt-in and only runs on a trusted key gesture.
// #2618: no click while the key sound switch is hidden; the stored choice is kept for its return (#2608).
const KEY_SOUND_SWITCH_HIDDEN: boolean = true;
export function createTEKeyClick() {
  let context: AudioContext | undefined;
  return {
    play(enabled: boolean) {
      if (KEY_SOUND_SWITCH_HIDDEN) return;
      if (!enabled || typeof AudioContext !== 'function') return;
      const audio = context ??= new AudioContext();
      const start = audio.currentTime;
      const oscillator = audio.createOscillator(), gain = audio.createGain();
      oscillator.type = 'triangle';
      oscillator.frequency.setValueAtTime(930, start);
      gain.gain.setValueAtTime(.09, start);
      gain.gain.exponentialRampToValueAtTime(.001, start + .025);
      oscillator.connect(gain).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(start + .027);
    },
    dispose() { if (context) void context.close().catch(() => undefined); },
  };
}
