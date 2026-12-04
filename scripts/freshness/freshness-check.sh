#!/bin/sh
# SPDX-License-Identifier: MIT
# D507 amendment (owner 2026-12-04, row D563): owner-Mac reading freshness, nightly and after a vendor upgrade.
# Installed by scripts/freshness/install.sh as two launchd agents; it can also be run by hand:
#   MODELPLAN_BIN=/path/to/modelplan FRESHNESS_OUT=/some/dir sh freshness-check.sh nightly|upgrade
#
# What it records (one JSON file per run in $FRESHNESS_OUT): the time, the trigger, ModelPlan's version, each watched
# vendor app's bundle version and each vendor CLI's size and modification time, and the output of
# "modelplan doctor readers --json" (fixed state words, reading ages and failure codes; that output is built to be shared and
# carries no account, e-mail, token or path). It never opens a credential file and never starts a vendor tool itself: the
# nightly run reads ModelPlan's cached state only; the upgrade run adds --refresh, which performs the same admitted reads
# the app performs on its own schedule. scripts/freshness/evaluate.mjs reads the records and raises the alerts.
set -u
trigger=${1:-nightly}
case $trigger in nightly|upgrade) ;; *) echo "usage: freshness-check.sh nightly|upgrade" >&2; exit 2 ;; esac
bin=${MODELPLAN_BIN:-$(command -v modelplan || true)}
out=${FRESHNESS_OUT:?set FRESHNESS_OUT to the directory the records go to}
state=${FRESHNESS_STATE:-$HOME/Library/Application Support/ModelPlan/freshness}
mkdir -p "$out" "$state" || exit 1

# Only these characters survive into a version or fingerprint value.
clean() { printf '%s' "$1" | tr -cd 'A-Za-z0-9.+_-' | cut -c1-64; }

bundle_version() { # bundle_version <app path>
  plist="$1/Contents/Info.plist"
  [ -f "$plist" ] || { printf 'absent'; return; }
  v=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$plist" 2>/dev/null || true)
  clean "${v:-unknown}"
}

fingerprint() { # fingerprint <file>: size and mtime, without running it
  [ -e "$1" ] || { printf 'absent'; return; }
  # GNU stat first: on Linux "stat -f" means file-system status and succeeds; macOS stat has no -c and falls through.
  f=$(stat -L -c '%s-%Y' "$1" 2>/dev/null || stat -L -f '%z-%m' "$1" 2>/dev/null || true)
  clean "${f:-unknown}"
}

# The watched vendors: app bundles, then CLIs found on PATH (the same lists install.sh watches).
apps="${FRESHNESS_APPS:-Codex ChatGPT Claude ZCode Antigravity Cursor Kiro}"
clis="${FRESHNESS_CLIS:-codex claude kiro-cli copilot gemini agy grok}"
apps_dir=${FRESHNESS_APPS_DIR:-/Applications}
vendors=""
for a in $apps; do
  vendors="$vendors\"app:$a\":\"$(bundle_version "$apps_dir/$a.app")\","
done
for c in $clis; do
  p=$(command -v "$c" 2>/dev/null || true)
  if [ -n "$p" ]; then fp=$(fingerprint "$p"); else fp=absent; fi
  vendors="$vendors\"cli:$c\":\"$fp\","
done
vendors="{${vendors%,}}"

# An upgrade run with no vendor change (launchd also fires on unrelated writes) records nothing.
last="$state/vendors.json"
if [ "$trigger" = upgrade ] && [ -f "$last" ] && [ "$(cat "$last")" = "$vendors" ]; then
  exit 0
fi

stamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
if [ -z "$bin" ] || [ ! -x "$bin" ]; then
  doctor='{"error":"modelplan_not_found"}'
  version=absent
else
  version=$(clean "$("$bin" --version 2>/dev/null | head -1)")
  if [ "$trigger" = upgrade ]; then
    doctor=$("$bin" doctor readers --json --refresh 2>/dev/null)
  else
    doctor=$("$bin" doctor readers --json 2>/dev/null)
  fi
  doctor=$(printf '%s' "$doctor" | tr '\n' ' ')
  case $doctor in "{"*"}"*) ;; *) doctor='{"error":"doctor_failed"}' ;; esac
fi

file="$out/freshness-$(printf '%s' "$stamp" | tr -d ':')-$trigger.json"
tmp="$file.tmp"
printf '{"schema":"modelplan-freshness/1","capturedAt":"%s","trigger":"%s","modelplan":"%s","vendors":%s,"doctor":%s}\n' \
  "$stamp" "$trigger" "${version:-unknown}" "$vendors" "$doctor" > "$tmp" && mv "$tmp" "$file"
printf '%s' "$vendors" > "$last"
