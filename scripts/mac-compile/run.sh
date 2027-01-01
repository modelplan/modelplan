#!/bin/bash
# SPDX-License-Identifier: MIT
# Mac compile check (mac-compile.yml), run on the compile Mac in a checkout of the PR merge commit.
# Usage: run.sh <plan.tsv> <scratch root> <sha>
# Optional SEED_ROOT: a per-runner build seed. PR jobs only READ it (a clone of the matching seed becomes the job's own
# scratch, thrown away with the job); with SEED_WRITE=1 (trusted main runs only) a successful build is published to it.
# For each plan row (from plan.mjs): one `swift build --build-tests` (product and test targets, one compile), then `swift test --skip-build` on the selected classes (or the whole package
# minus the never-run classes, or only --build-tests; ModelPlanAppIntegration is never run whole, see plan.mjs). Each package gets at most PACKAGE_MINUTES (default 25) for
# build and test together. Writes the summary to $GITHUB_STEP_SUMMARY (first line "COMPILE ok|fail @ <sha8>"; each row carries its wall time: build seconds, whole row seconds, to measure warm-seed cost per row)
# and exits non-zero on any failure.
# #3032, the pull request job (mac-compile-pr-job.yml): PHASE=build builds every row and runs no test ("COMPILE ok|fail");
# a later PHASE=test runs the rows' tests on those products ("TESTS ok|fail"). Rows may name one scratch: it is cleared
# once, and its rows test without --skip-build, because SwiftPM's build manifest there belongs to the last package built.
set -u
PLAN=$1; SCRATCH_ROOT=$2; SHA=$3
LIMIT=$(( ${PACKAGE_MINUTES:-25} * 60 ))
LOGS=${RUNNER_TEMP:-/tmp}/mac-compile-logs; mkdir -p "$SCRATCH_ROOT"
SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/null}
ok=1; rows=; failed_tests=; errors=
PHASE=${PHASE:-all}
case $PHASE in all|build|test) ;; *) echo "::error::unknown PHASE '$PHASE'"; exit 1;; esac

SEED_ROOT=${SEED_ROOT:-}; SEED_WRITE=${SEED_WRITE:-0}
script_dir=$(dirname "${BASH_SOURCE[0]}")
# The hosted job takes one snapshot before its separate build and test steps.
# Standalone runs read the trusted file before invoking any PR code. Seed
# jobs only build tests and their sparse checkout contains no partition.
if [ "$SEED_WRITE" = 0 ] && [ -z "${MAC_COMPILE_PARTITION+x}" ]; then
  # PR code runs between separate phases and could write that file: a phase without the job's snapshot (a job
  # definition older than the snapshot) reads nothing and allows no skip.
  if [ "$PHASE" = all ]; then MAC_COMPILE_PARTITION=$(<"$script_dir/../../desktop/native/tools/ci/native-test-partition.json") || exit 1
  else MAC_COMPILE_PARTITION='{"packages":{"app-integration":{"packagePath":""}}}'; fi
fi
readonly MAC_COMPILE_PARTITION
. "$script_dir/seedlib.sh"
wipe "$LOGS"; mkdir -p "$LOGS" || exit 1
deck_package=
deck_verified=0
if [ "$PHASE" = test ] && [ -n "${MAC_PR_BASE+x}${MAC_PR_PLAN+x}" ]; then
  # The build's TSV is writable by PR code. Use the fresh Actions input for
  # both the proof and the rows actually executed.
  shared=$(cut -f2 <<<"$MAC_PR_PLAN" | sort | uniq -d)
  deck_package=$(node --input-type=module - "$script_dir/pr.mjs" "$SHA" <<'JS'
    const { hostedDeckPackage } = await import(process.argv[2]);
    process.stdout.write(hostedDeckPackage(process.env.MAC_PR_BASE, process.argv[3], process.env.MAC_PR_PLAN));
JS
  ) || exit 1
  exec 4<<<"$MAC_PR_PLAN" || exit 1
  unset MAC_PR_PLAN
else
  shared=$(cut -f2 "$PLAN" | sort | uniq -d)
  exec 4<"$PLAN" || exit 1
fi
seed_lock || exit 1

allowed_skips() {
  python3 -I - "$dir" "$tlog" 3<<<"$MAC_COMPILE_PARTITION" <<'PY'
import json, re, sys

package, log = sys.argv[1:]
with open(3) as f:
    app = json.load(f)["packages"]["app-integration"]
if package != app["packagePath"]:
    sys.exit(1)
count = 0
with open(log) as f:
    for line in f:
        if not line.startswith("Test Case '") or "' skipped" not in line:
            continue
        case = re.match(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' skipped\b", line)
        if not case or case[1] != app["testModule"] or f"{case[2]}/{case[3]}" not in app["allowedSkips"]:
            sys.exit(1)
        count += 1
if not count:
    sys.exit(1)
print(count)
PY
}

# Run "$@" until it exits or the package deadline passes (macOS has no timeout(1)); SwiftPM stops its children on TERM.
limited() {
  local left=$(( deadline - $(date +%s) ))
  [ "$left" -gt 0 ] || { echo "time limit reached before: $*"; return 124; }
  "$@" </dev/null & local pid=$!
  ( sleep "$left"; kill -TERM "$pid" 2>/dev/null && { echo "::error::$(basename "$dir"): over ${PACKAGE_MINUTES:-25} minutes, stopped"; sleep 15; kill -KILL "$pid" 2>/dev/null; } ) &
  local watch=$!
  wait "$pid"; local rc=$?
  kill "$watch" 2>/dev/null; wait "$watch" 2>/dev/null
  return "$rc"
}

# Older plans end at the compiler flags. New rows carry the changed files
# separately from the package filter, including on whole-package runs.
check_evidence() {
  python3 -I - "$tlog" 3<<<"$evidence" <<'PY'
import json, re, sys

log = sys.argv[1]
with open(3) as f:
    files = json.load(f)
# A skip proves the test started. B20 separately decides whether the row can pass.
passed = set()
skipped = set()
with open(log) as f:
    for line in f:
        case = re.match(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' (passed|skipped)\b", line)
        if not case:
            continue
        _, name, method, outcome = case.groups()
        results = passed if outcome == "passed" else skipped
        results.update((name, f"{name}/{method}"))
missing = False
for item in files:
    if "warning" in item:
        print(f"::warning::{item['file']} {item['warning']}")
        continue
    if "excluded" in item:
        print(f"{item['file']}: {item['excluded']}")
        continue
    expected = item.get("cases", item["classes"])
    if passed.intersection(expected):
        continue
    if skipped.intersection(expected):
        print(f"::warning::All reported tests for {item['file']} were skipped")
    else:
        print(f"::error::No test result for {item['file']} ({', '.join(item['classes'])})")
        missing = True
sys.exit(missing)
PY
}

while IFS=$'\t' read -r dir scratch mode filter skip flags evidence; do
  [ -n "$dir" ] || continue
  fl=(); [ -z "${flags:-}" ] || [ "$flags" = - ] || fl=(-Xswiftc "$flags") # only the fixed flags plan.mjs names
  sp="$SCRATCH_ROOT/$scratch"; blog="$LOGS/$scratch-build.log"; tlog="$LOGS/$scratch-test.log"
  row_start=$(date +%s); deadline=$(( row_start + LIMIT ))
  resolve=(--skip-build); ! grep -qxF -- "$scratch" <<<"$shared" || resolve=()
  if [ "$PHASE" != test ] && ! grep -qxF -- "$scratch" <<<"${built:-}"; then
    clear_path "$sp" || { echo "::error::could not clear or move aside $sp"; exit 1; }
  fi
  built="${built:-}$scratch"$'\n'
  cold=
  if [ -n "$SEED_ROOT" ] && [ "$SEED_WRITE" != 1 ]; then
    seed_restore "$dir" "$scratch" "$sp"
    case $? in
      0) ;;
      1) cold=1 ;;
      *) echo "::error::could not clear or move aside $sp"; exit 1 ;;
    esac
  fi
  build=ok; test="not run"; brc=0; build_secs=0; : >"$tlog"
  if [ "$PHASE" != test ]; then
    echo "::group::$dir: swift build --build-tests"
    build_start=$(date +%s)
    limited swift build --build-tests --package-path "$dir" --scratch-path "$sp" ${fl[@]+"${fl[@]}"} >"$blog" 2>&1; brc=$?
    build_secs=$(( $(date +%s) - build_start ))
    if [ -n "$cold" ]; then
      cold=$(awk -v seconds="$build_secs" 'BEGIN { printf "; cold build %.2f min", seconds / 60 }')
    fi
    tail -40 "$blog"; echo "::endgroup::"
  else
    : >"$blog"
  fi
  if [ "$brc" != 0 ]; then
    build=fail; ok=0
  elif [ "$PHASE" != build ]; then
    echo "::group::$dir: tests ($mode)"
    case $mode in
      filter) limited swift test ${resolve[@]+"${resolve[@]}"} --package-path "$dir" --scratch-path "$sp" --filter "$filter" --skip "$skip" ${fl[@]+"${fl[@]}"} >"$tlog" 2>&1; trc=$? ;;
      skip) limited swift test ${resolve[@]+"${resolve[@]}"} --package-path "$dir" --scratch-path "$sp" --skip "$skip" ${fl[@]+"${fl[@]}"} >"$tlog" 2>&1; trc=$? ;;
      *) trc=0 ;; # the one build above already built the test targets
    esac
    # Show every XCTest outcome once, even when it falls outside the diagnostic tail.
    results="^Test Case '.*' (passed|failed|skipped)"
    grep -E "$results" "$tlog"
    grep -vE "$results" "$tlog" | tail -60
    echo "::endgroup::"
    if [ "$dir" = "$deck_package" ]; then
      if node --input-type=module - "$script_dir/pr.mjs" "$tlog" <<'JS'
        import { readFileSync } from "node:fs";
        const { checkDeckResults } = await import(process.argv[2]);
        checkDeckResults(readFileSync(process.argv[3], "utf8"));
JS
      then
        deck_verified=1
      else
        trc=1
      fi
    fi
    if [ "$mode" = build-tests ]; then
      test="build-tests $([ "$trc" = 0 ] && echo ok || echo fail)"
    else
      pass=$(grep -cE "^Test Case '.*' passed" "$tlog"); fail=$(grep -cE "^Test Case '.*' failed" "$tlog")
      test="pass $pass / fail $fail"
      [ "$trc" = 0 ] || [ "$fail" != 0 ] || test="$test (swift test exit $trc)"
      # B20: an empty selection still fails. Only a filter can account for
      # every selected test through the trusted partition's allowed skips.
      if [ "$trc" = 0 ] && [ "$pass" = 0 ] && [ "$fail" = 0 ]; then
        if [ "$mode" = filter ] && [ "$dir" = desktop/native/ModelPlanAppIntegration ] && skipped=$(allowed_skips); then
          test="all $skipped skipped by rule"
        else
          trc=1; test="$test (no tests ran)"
        fi
      fi
    fi
    if [ -n "$evidence" ] && ! check_evidence; then
      trc=1; test="$test (missing changed-file evidence)"
    fi
    [ "$trc" = 0 ] || ok=0
    while IFS= read -r name; do
      line=$(grep -F -m1 "error: $name" "$tlog")
      failed_tests="$failed_tests- \`$name\`${line:+: \`${line#"$PWD/"}\`}"$'\n'
    done < <(sed -nE "s/^Test Case '(.*)' failed.*/\1/p" "$tlog")
  fi
  if [ "$SEED_WRITE" = 1 ] && [ "$build" = ok ] && [ "$test" != "not run" ] && [ "$trc" = 0 ]; then
    seed_publish "$dir" "$scratch" "$sp" || exit 1
  fi
  built_in="build $build ${build_secs}s; "; [ "$PHASE" != test ] || built_in=
  rows="$rows- \`$dir\`${fl[*]:+ ($flags)}: ${built_in}test $test; row $(( $(date +%s) - row_start ))s$cold"$'\n'
  errors="$errors$(cat "$blog" "$tlog" | grep -E '^[^ :]+:[0-9]+:[0-9]+: error:' | sed "s#^$PWD/##")"$'\n'
# Only the loop reads the plan. Children get neither its descriptor nor its contents.
done <&4 4<&-
exec 4<&-
if [ -n "$deck_package" ] && [ "$deck_verified" != 1 ]; then
  echo "::error::Deck light verification did not complete"
  ok=0
fi

{
  echo "$([ "$PHASE" = test ] && echo TESTS || echo COMPILE) $([ "$ok" = 1 ] && echo ok || echo fail) @ ${SHA:0:8}"
  echo
  printf '%s' "$rows"
  if [ -n "$failed_tests" ]; then echo; echo "Failing tests (first 20):"; printf '%s' "$failed_tests" | head -20; fi
  e=$(printf '%s' "$errors" | grep . | awk '!seen[$0]++' | head -30)
  if [ -n "$e" ]; then echo; echo "Errors (first 30):"; echo '```'; echo "$e"; echo '```'; fi
} | tee -a "$SUMMARY"
[ "$ok" = 1 ]
