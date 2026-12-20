// SPDX-License-Identifier: MIT
/** Keep distinctive families, versions and size words. Retain dates when they distinguish peers. */
export function shortModelName(name: string, peers: readonly string[] = []): string {
  const withoutDate = (value: string) => value.replace(/^(.*\d.*?) (?:\(\d{4}\)|\d{4}|\d{4}-\d{2}-\d{2})$/, '$1');
  const base = withoutDate(name);
  const display = peers.some(peer => peer !== name && withoutDate(peer) === base) ? name : base;
  return display
    .replace(/^GPT-(\d+(?:\.\d+)*) (Terra|Sol|Luna|Astra)(?= |$)/, '$2 $1')
    .replace(/^Claude ((?:Opus|Sonnet|Haiku|Fable) \d+(?:\.\d+)*)(?= |$)/, '$1')
    .replace(/^Gemini (\d+(?:\.\d+)*) (Hydrogen)(?= |$)/, '$2 $1');
}
