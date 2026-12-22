#!/bin/bash
# SPDX-License-Identifier: MIT
# #2720: compile several exact PR heads one after the other on one hosted Mac (mac-compile.yml, job compile-hosted).
# Usage: batch.sh, with BATCH=[{ "pr", "sha", "plan" }] from batch.mjs. Exits 0 only when every head passed.
#
# PR code is untrusted, and here heads share a machine whose runner account has sudo without a password. So:
# - Each head runs under its own new account: no sudo, no shared group, its own home, temporary files, checkout and scratch
#   in a directory (mode 700) nobody else can enter, a fixed system PATH and an environment with nothing of the runner's.
# - The loop, main's run.sh, the plans and the results belong to root. A head's result is its exit status, taken by root.
# - On macOS the loop is a launchd system daemon: outside the runner's login session, whose LaunchServices would start a
#   program as the runner. PR code therefore has no graphical session (docs/mac-ci.md says what that means for tests).
# - After each head all its processes are killed and its files removed. If that fails, no later head runs.
# - Heads share only a copy of the SwiftPM downloads of main's Package.resolved pins, made before any PR code runs; no head can
#   write to it. Everything else a head needs it downloads itself.
# - What a head printed is shown when it is over, with workflow commands disabled, and is never read as a result.
# Three parts, by account: (none) the runner, --root the loop, --member one head.
set -u
umask 022
SYSTEM_PATH=/usr/bin:/bin:/usr/sbin:/sbin
FIRST_UID=4720
minute=${BATCH_MINUTE_SECONDS:-60} # shorter only in tests

mac() { [ "$(uname)" = Darwin ]; }

# ---- one head, as its own account ------------------------------------------------------------------------------------
if [ "${1:-}" = --member ]; then
  root=$2; n=$3; remote=$4
  sha=$(cat "$root/members/$n.sha") && cd "$HOME/.." && mkdir -p pr "$TMPDIR" || exit 1
  if [ -d "$root/downloads" ]; then
    mkdir -p "$HOME/Library/Caches" && cp -R "$root/downloads" "$HOME/Library/Caches/org.swift.swiftpm" || exit 1
  fi
  git init -q pr && cd pr || exit 1
  for try in 1 2 3; do
    git fetch -q --no-tags --depth 1 "$remote" "$sha" && break
    [ "$try" != 3 ] || { echo "::error::could not fetch $sha"; exit 1; }
    sleep 5
  done
  git -c advice.detachedHead=false checkout -q --detach "$sha" || exit 1
  [ "$(git rev-parse HEAD)" = "$sha" ] || { echo "::error::checked out $(git rev-parse HEAD), expected $sha"; exit 1; }
  swift --version
  exec bash "$root/bin/run.sh" "$root/members/$n.plan" "$HOME/../scratch" "$sha"
fi

# ---- the loop, as root -----------------------------------------------------------------------------------------------
say() { echo "$*" >>"$root/progress"; }

add_account() { # name, id
  ! id "$1" >/dev/null 2>&1 && ! id "$2" >/dev/null 2>&1 || return 1
  if mac; then
    dscl . -create "/Groups/$1" && dscl . -create "/Groups/$1" PrimaryGroupID "$2" && dscl . -create "/Users/$1" &&
      dscl . -create "/Users/$1" UniqueID "$2" && dscl . -create "/Users/$1" PrimaryGroupID "$2" &&
      dscl . -create "/Users/$1" UserShell /bin/bash && dscl . -create "/Users/$1" NFSHomeDirectory "$root/$1/home" &&
      dscl . -create "/Users/$1" IsHidden 1 || return 1
  else
    groupadd -g "$2" "$1" && useradd -M -N -u "$2" -g "$2" -d "$root/$1/home" -s /bin/bash "$1" || return 1
  fi
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ "$(id -u "$1" 2>/dev/null)" != "$2" ] || return 0; sleep 1; done
  return 1
}

# Run "$@" as the current head's account. env -i: the head sees these variables and no others.
as_head() {
  sudo -n -H -u "$user" -- /usr/bin/env -i HOME="$dir/home" USER="$user" LOGNAME="$user" SHELL=/bin/bash \
    PATH="$head_path" LANG=en_US.UTF-8 TMPDIR="$dir/tmp" RUNNER_TEMP="$dir/tmp" CI=true GITHUB_ACTIONS=true \
    GITHUB_STEP_SUMMARY="$dir/summary" PACKAGE_MINUTES="$package_minutes" SEED_ROOT= SEED_WRITE=0 "$@" </dev/null
}

# Kill everything the account runs, scheduled work included, until nothing is left.
stop_head() {
  crontab -u "$user" -r >/dev/null 2>&1
  if mac; then launchctl bootout "user/$uid" >/dev/null 2>&1; fi
  for _ in $(seq 1 60); do
    pkill -KILL -u "$uid"; pkill -KILL -U "$uid"
    pgrep -u "$uid" >/dev/null || pgrep -U "$uid" >/dev/null || return 0
    sleep 0.5
  done
  return 1
}

# Remove what the account left where every account can write, so that no later head finds it.
clear_head() {
  local place
  for place in /tmp /var/tmp /dev/shm /Users/Shared /Library/Caches /var/folders; do
    [ -d "$place" ] || continue
    find "$place/" -mindepth 1 -user "$uid" -prune -exec rm -rf {} + 2>/dev/null
    [ -z "$(find "$place/" -mindepth 1 -user "$uid" -print 2>/dev/null | head -1)" ] || return 1
  done
  rm -rf "$dir" && [ ! -e "$dir" ]
}

# The boundary is checked, not assumed: this account must not get root and must not be able to change what other heads use.
isolated() {
  local path
  if as_head sudo -n true >/dev/null 2>&1; then say "$user can use sudo"; return 1; fi
  for path in "$root" "$root/bin" "$root/bin/run.sh" "$root/members" "$root/results" "$root/downloads" $toolchain; do
    while [ "$path" != / ]; do
      if as_head test -w "$path"; then say "$user can write to $path"; return 1; fi
      path=$(dirname "$path")
    done
  done
}

run_head() { # sets result
  local limit=$1 watch rc
  result="FAIL (could not set up its account)"; blocked="an account could not be set up"
  add_account "$user" "$uid" && mkdir "$dir" && mkdir "$dir/home" && chown -R "$uid:$uid" "$dir" && chmod 700 "$dir" || return
  result="FAIL (not isolated)"; blocked="the accounts are not isolated on this machine"
  isolated || return
  blocked=
  ( sleep "$limit" && : >"$root/late.$n" && stop_head ) >/dev/null 2>&1 & watch=$!
  as_head bash "$root/bin/batch.sh" --member "$root" "$n" "$remote" >"$root/logs/$n" 2>&1; rc=$?
  pkill -P "$watch"; kill "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
  if [ -e "$root/late.$n" ]; then result="FAIL (over its time limit)"; elif [ "$rc" = 0 ]; then result=ok; else result=FAIL; fi
  if ! stop_head; then result="FAIL (left processes behind)"; blocked="processes of an earlier head could not be stopped"; return; fi
  # Read as the head's own account: the path may be a link. No process of the account is left to swap it.
  as_head bash -c '[ ! -f "$1" ] || head -c 60000 "$1"' - "$dir/summary" >"$root/logs/$n.summary" 2>/dev/null
  if ! stop_head || ! clear_head; then result="FAIL (left files behind)"; blocked="files of an earlier head could not be removed"; fi
}

if [ "${1:-}" = --root ]; then
  root=$2; remote=$3; batch_minutes=$4; member_minutes=$5; package_minutes=$6; head_path=$7; minute=$8
  trap ': >"$root/finished"' EXIT # whatever happens: the step below stops waiting, and a head without a result is "not run"
  deadline=$(( $(date +%s) + batch_minutes * minute )); blocked=; toolchain=
  if mac; then
    ulimit -n 10240 # launchd starts daemons with 256
    toolchain=$(cd "$(xcode-select -p)" && pwd -P) || exit 1
    # Tools of the runner image that every account may change would carry code from one head to the next.
    shared_tools() { find "$toolchain/Toolchains" "$toolchain/usr" "$toolchain/Platforms/MacOSX.platform" -perm -0002 ! -type l "$@"; }
    shared_tools -exec chmod o-w {} +
    [ -z "$(shared_tools -print | head -1)" ] || blocked="every account can change the toolchain"
  fi
  for n in 1 2 3 4 5; do
    [ -f "$root/members/$n.sha" ] || break
    user=mcbatch$n; uid=$(( FIRST_UID + n )); dir=$root/$user
    left=$(( deadline - $(date +%s) )); limit=$(( member_minutes * minute )); [ "$limit" -le "$left" ] || limit=$left
    say "head $n: started"
    if [ ! -s "$root/members/$n.plan" ]; then result=ok
    elif [ -n "$blocked" ]; then result="not run ($blocked)"
    elif [ "$left" -le 0 ]; then result="not run (the batch reached its time limit)"
    else run_head "$limit"; fi
    echo "$result" >"$root/results/$n"
    say "head $n: $result"
  done
  exit 0
fi

# ---- the step, as the runner -----------------------------------------------------------------------------------------
fail() { echo "::error::$*"; exit 1; }
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
number() { case $1 in ''|0*|*[!0-9]*) fail "$2 must be a number of minutes, got '$1'";; esac; }
batch_minutes=${BATCH_MINUTES:-240}; member_minutes=${MEMBER_MINUTES:-75}; package_minutes=${PACKAGE_MINUTES:-45}
number "$batch_minutes" BATCH_MINUTES; number "$member_minutes" MEMBER_MINUTES; number "$package_minutes" PACKAGE_MINUTES
jq -e 'type == "array" and length >= 1 and length <= 5 and all(.[]; (.pr | type == "number") and (.sha | test("^[0-9a-f]{40}$")) and (.plan | type == "string"))' \
  <<<"${BATCH:-}" >/dev/null || fail "BATCH is not a list of one to five heads"
count=$(jq length <<<"$BATCH")

root=$(sudo -n mktemp -d /var/mcb.XXXXXX) && sudo -n chmod 755 "$root" && root=$(cd "$root" && pwd -P) || fail "could not create the batch directory"
label=dev.modelplan.mac-compile-batch
finish() {
  if mac; then sudo -n launchctl bootout "system/$label" >/dev/null 2>&1; else sudo -n pkill -KILL -f "$root/bin/batch.sh --root" >/dev/null 2>&1; fi
  for n in 1 2 3 4 5; do
    sudo -n pkill -KILL -u $(( FIRST_UID + n ))
    # A hosted Mac is thrown away with its accounts; the Linux tests are not.
    mac || [ "$(getent passwd "mcbatch$n" | cut -d: -f6)" != "$root/mcbatch$n/home" ] || sudo -n userdel "mcbatch$n" 2>/dev/null
  done
  sudo -n rm -rf "$root"
}
trap finish EXIT
trap 'exit 143' TERM INT
sudo -n mkdir "$root/bin" "$root/members" "$root/results" "$root/logs" &&
  sudo -n cp "$here/batch.sh" "$here/run.sh" "$here/seedlib.sh" "$root/bin/" || fail "could not copy main's scripts"
for n in $(seq 1 "$count"); do
  member=$(jq -c ".[$n - 1]" <<<"$BATCH")
  jq -r .sha <<<"$member" | sudo -n tee "$root/members/$n.sha" >/dev/null &&
    jq -r 'if .plan == "" then empty else .plan end' <<<"$member" | sudo -n tee "$root/members/$n.plan" >/dev/null || fail "could not write the plan"
done

# The downloads main's pins name, fetched with main's manifests. Only a time saver: without them each head downloads its own.
if [ -d "${PACKAGES:-}" ]; then
  downloads=$(mktemp -d)
  while IFS= read -r pins; do
    swift package --package-path "$(dirname "$pins")" --scratch-path "$downloads/scratch" --cache-path "$downloads/cache" resolve </dev/null >"$downloads/log" 2>&1 ||
      { echo "::warning::could not download the pins of $pins; each head downloads its own"; tail -5 "$downloads/log"; }
    rm -rf "$downloads/scratch"
  done < <(find "$PACKAGES/desktop/native" -name Package.resolved)
  sudo -n mkdir "$root/downloads" || fail "could not create the shared downloads"
  for kind in repositories artifacts; do
    [ ! -d "$downloads/cache/$kind" ] || sudo -n cp -R "$downloads/cache/$kind" "$root/downloads/" || fail "could not copy the shared downloads"
  done
  rm -rf "$downloads"
fi
sudo -n chown -R 0:0 "$root" && sudo -n chmod -R go-w,a+rX "$root" || fail "could not hand the batch directory to root"

set -- "$root/bin/batch.sh" --root "$root" "${BATCH_REMOTE:-https://github.com/modelplan/modelplan}" \
  "$batch_minutes" "$member_minutes" "$package_minutes" "${BATCH_PATH:-$SYSTEM_PATH}" "$minute"
if mac; then
  {
    echo '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>'
    echo "<key>Label</key><string>$label</string><key>RunAtLoad</key><true/><key>ProcessType</key><string>Interactive</string><key>ProgramArguments</key><array><string>/bin/bash</string>"
    printf '<string>%s</string>' "$@"
    echo "</array><key>StandardOutPath</key><string>$root/logs/root</string><key>StandardErrorPath</key><string>$root/logs/root</string></dict></plist>"
  } | sudo -n tee "$root/batch.plist" >/dev/null
  sudo -n launchctl bootstrap system "$root/batch.plist" || fail "could not start the batch"
else
  sudo -n bash "$@" </dev/null >/dev/null 2>&1 &
fi

# The loop stops itself at the batch limit; the extra minutes are for stopping and clearing the last head.
seen=0; until_time=$(( $(date +%s) + batch_minutes * minute + 600 ))
while :; do
  over=; [ ! -e "$root/finished" ] || over=1
  while IFS= read -r line; do seen=$((seen + 1)); echo "$line"; done < <(tail -n "+$((seen + 1))" "$root/progress" 2>/dev/null)
  [ -z "$over" ] || break
  [ "$(date +%s)" -lt "$until_time" ] || { echo "::error::the batch did not finish in time"; break; }
  sleep 1
done
# Show text that PR code wrote or could name (files): no workflow command in it may reach the runner.
show() { # file, bytes
  local word; word=$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')
  echo "::stop-commands::$word"; tail -c "$2" "$1"; echo; echo "::$word::"
}
if [ -s "$root/logs/root" ]; then show "$root/logs/root" 4000; fi

ok=1; table=
for n in $(seq 1 "$count"); do
  pr=$(jq ".[$n - 1].pr" <<<"$BATCH"); sha=$(jq -r ".[$n - 1].sha" <<<"$BATCH")
  result=$(cat "$root/results/$n" 2>/dev/null) && [ -n "$result" ] || result="not run"
  [ "$result" = ok ] || ok=0
  table="$table- PR #$pr @ $sha: $result"$'\n'
  if [ -f "$root/logs/$n" ]; then
    echo "::group::PR #$pr @ $sha"; show "$root/logs/$n" 400000; echo "::endgroup::"
  fi
done
{
  if [ "$ok" = 1 ]; then echo "BATCH ok: every head passed"; else echo "BATCH fail: no head is proven; compile them in single runs"; fi
  echo; printf '%s' "$table"
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
# Only to the summary page: the runner reads even an indented workflow command in a step's output. The log above has it already.
{
  for n in $(seq 1 "$count"); do
    [ -s "$root/logs/$n.summary" ] || continue
    printf '\nReported by the build of PR #%s:\n\n' "$(jq ".[$n - 1].pr" <<<"$BATCH")"
    LC_ALL=C tr -cd '\11\12\40-\176' <"$root/logs/$n.summary" | sed 's/^/    /'; echo
  done
} >>"${GITHUB_STEP_SUMMARY:-/dev/null}"
[ "$ok" = 1 ]
