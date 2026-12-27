#!/bin/sh
# SPDX-License-Identifier: MIT
# Writes the upgrade fixture: runs a RELEASED modelplan binary against a synthetic home, offline, and keeps
# the config and cache it wrote. Every input below is made up; nothing on this machine is read.
#   sh generate.sh <path to the released modelplan binary> <empty output directory>
# Verify the Linux archive against claude-code/cli-pin.json before extracting the binary.
# The output directory gets config/ (~/.config/modelplan) and cache/ (the store folder).
set -eu
bin=$1 out=$2
[ -x "$bin" ] || { echo "not an executable: $bin" >&2; exit 2; }
mkdir -p "$out"
[ -z "$(ls -A "$out")" ] || { echo "not empty: $out" >&2; exit 2; }
home=$(mktemp -d)
trap 'rm -rf "$home"' EXIT
mp() {
  env -i HOME="$home" PATH=/usr/bin:/bin TZ=UTC LANG=C MODELPLAN_LANG=en NO_COLOR=1 \
    MODELPLAN_CACHE="$home/cache" MODELPLAN_BASE=http://127.0.0.1:1 MODELPLAN_CODEXBAR=off "$bin" "$@"
}
stamp() { date -u -d "$1" +%Y-%m-%dT%H:%M:%S.000Z; }

project="$home/.claude/projects/synthetic"
mkdir -p "$project"
{
  printf '{"type":"user","sessionId":"synthetic","cwd":"/synthetic","message":{"role":"user","content":"x"},"timestamp":"%s"}\n' "$(stamp '-48 hours')"
  printf '{"type":"assistant","sessionId":"synthetic","cwd":"/synthetic","requestId":"synthetic-1","effort":"high","message":{"id":"synthetic-1","model":"claude-opus-5-5","content":[{"type":"text","text":"x"}],"stop_reason":"end_turn","usage":{"input_tokens":3,"output_tokens":200}},"timestamp":"%s"}\n' "$(stamp '-48 hours +3 seconds')"
} > "$project/synthetic.jsonl"

field() { sed -n "s/^ *\"$1\": *\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}$/\1/p" | head -1; }
mp consent init --json > "$home/init.json"
mp consent --json > "$home/consent.json"
printf '{"requestId":"00000000-0000-4000-8000-000000000001","expectStoreEpoch":"%s","expectGeneration":%s,"consentTextVersion":%s,"allow":["claude.local_history"],"deny":["codex.local_history"]}' \
  "$(field storeEpoch < "$home/init.json")" "$(field generation < "$home/init.json")" "$(field consentTextVersion < "$home/consent.json")" |
  mp consent grant --json > "$home/grant.json" || { cat "$home/grant.json" >&2; exit 1; }

mp declare zhipu-global-pro credits > /dev/null
mp project-labels off > /dev/null
mp usage qwen enable > /dev/null
mp history --effort-suggestion on > /dev/null
mp history --import --days 7 --offline > /dev/null
reset=$(( $(date +%s) + 7200 ))
for used in 12 39; do
  printf '{"session_id":"synthetic","model":{"id":"claude-opus-5-5"},"effort":{"level":"high"},"rate_limits":{"five_hour":{"used_percentage":%s,"resets_at":%s},"seven_day":{"used_percentage":%s,"resets_at":%s}}}' \
    "$used" "$reset" "$used" "$((reset + 400000))" | mp statusline > /dev/null
done
mp advise --offline > /dev/null
mp history --json > "$home/history.json"

cp -R "$home/.config/modelplan" "$out/config"
cp -R "$home/cache" "$out/cache"
find "$out" -type f | sort
