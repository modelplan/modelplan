#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Split the native XCTest suite between the GUI runner and an ordinary runner.

The manifest (native-test-partition.json) lists the test classes that are proven not to need a
window server ("headless"). Everything else, including every new class, stays on the GUI leg, so
the conservative default is the slow leg, never the unsafe one.

  check   static rules for the manifest against the test sources (Linux CI and both Mac legs)
  plan    from `swift test list`, write the exact swift-test arguments and expected test IDs of a leg
  verify  from the leg's XCTest log, require executed IDs == expected IDs and audit every skip
  static-list  the headless share's test IDs read from the sources, in `swift test list` format

`static-list` lets the headless leg skip `swift test list` (one more SwiftPM start, 1-19 minutes on a busy Mac).
It is exact because `check` already forbids conditional compilation in headless class files and requires every
headless class to inherit XCTestCase directly (no inherited tests). It is not trusted blindly: the headless leg runs
`--filter` on the class selector, so it executes every compiled test of those classes, and `verify --static`
requires the executed IDs to equal the static list; any drift between sources and binary is a red job, never a
silently smaller share. The GUI legs keep `swift test list` (their share is "everything else", which only the
built suite can enumerate).

Because `plan` derives both legs from the same listed suite (headless = listed & manifest,
gui = listed - headless) and `verify` requires each leg to execute exactly its own set, a green
pair of legs proves the union is the whole suite and nothing ran twice or not at all.

D169: `--only` narrows a leg to the classes gui_test_selection.py picked for a branch dispatch. The
leg still verifies that it ran exactly that narrowed share; trusted-mac.yml passes it only on a branch
dispatch, so the merge queue and the nightly main run always run and verify the whole share.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MANIFEST = Path(__file__).with_name("native-test-partition.json")
LEGS = ("gui", "headless", "hosted-gui", "owner-gui", "rocket-report")
# D62: the GUI share splits further into "hosted-gui" (a hosted Mac's real WindowServer session) and
# "owner-gui" (the manifest's ownerGui classes, which need the owner's GUI Mac). gui = hosted-gui + owner-gui.
CLASS_RE = re.compile(r"\bclass\s+(\w+)\s*:\s*XCTestCase\b")
CASE_RE = re.compile(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' (passed|failed|skipped)")


class PartitionError(Exception):
    pass


STRING_RE = re.compile(r'#+"""[\s\S]*?"""#+|"""[\s\S]*?"""|#+"(?:[^"\n]|"(?!#))*"#+|"(?:\\.|[^"\\\n])*"')
TEST_FUNC_RE = re.compile(r"(?:^|[;\n{}])\s*((?:@[\w.]+(?:\([^)]*\))?\s*)*)((?:\w+[ \t]+)*)func\s+(test\w*)\s*\(\s*\)")


def hosted_disabled(manifest: dict) -> bool:
    """Manifest switch: "hostedGuiLeg": "disabled" means the owner GUI leg carries the whole GUI share."""
    value = manifest.get("hostedGuiLeg")
    if value not in (None, "disabled"):
        raise PartitionError(f'hostedGuiLeg must be absent or "disabled", not {value!r}')
    return value == "disabled"


def load_manifest(path: Path = MANIFEST) -> dict:
    manifest = json.loads(path.read_text())
    if manifest.get("schemaVersion") != 1:
        raise PartitionError("unsupported partition manifest schemaVersion")
    return manifest


FROZEN_PATH = "desktop/tests/cockpit/rocket-frozen.json"
DEFAULT_FROZEN_REF = "origin/main"


def trusted_frozen(root: Path, ref: str | None = None) -> dict:
    """The Rocket-only exclusions, read from the trusted base ref and never from the checkout under test.

    A PR that adds an entry to rocket-frozen.json must not exempt its own tests: the entry takes effect only after it
    merges. The ref is --rocket-frozen-ref, else ROCKET_FROZEN_BASE_REF, else origin/main. When the ref cannot be read
    nothing is excluded, so every test stays required (never the other way round).
    """
    ref = ref or os.environ.get("ROCKET_FROZEN_BASE_REF") or DEFAULT_FROZEN_REF
    shown = subprocess.run(["git", "-C", str(root), "show", f"{ref}:{FROZEN_PATH}"], capture_output=True, text=True)
    return json.loads(shown.stdout) if shown.returncode == 0 else {}


def load_rocket_report(manifest: dict, frozen: dict, require_reasons: bool = False) -> None:
    """Reasons are enforced where an entry is written (check, on the checkout); the trusted base is only trusted for its names."""
    reasons = frozen.get("nativeGuiReasons", {})
    if require_reasons:
        # A typo in the package key would silently exclude nothing; name it instead.
        for name in [*frozen.get("nativeGuiClasses", []), *frozen.get("nativeGuiCases", {})]:
            key = name.partition(":")[0] if ":" in name else ""
            if key not in manifest["packages"]:
                raise PartitionError(f"unknown package key {key!r} in rocket-frozen.json entry {name}")
    for key, pkg in manifest["packages"].items():
        prefix = key + ":"
        classes = [name.removeprefix(prefix) for name in frozen.get("nativeGuiClasses", []) if name.startswith(prefix)]
        cases = {name.removeprefix(prefix): reason for name, reason in frozen.get("nativeGuiCases", {}).items()
                 if name.startswith(prefix)}
        for name in classes:
            if not re.fullmatch(r"\w+", name) or (require_reasons and not reasons.get(prefix + name, "").strip()):
                raise PartitionError(f"invalid Rocket report class or missing reason: {name}")
        for name, reason in cases.items():
            if not re.fullmatch(r"\w+/test\w+", name) or (require_reasons and not reason.strip()):
                raise PartitionError(f"invalid Rocket report test or missing reason: {name}")
        pkg["rocketReport"] = classes + sorted(cases)


def rocket_report_filters(pkg: dict) -> list[str]:
    module = re.escape(pkg["testModule"])
    return ["^" + module + r"\." + re.escape(name) + ("$" if "/" in name else "/")
            for name in pkg.get("rocketReport", [])]


def package(manifest: dict, key: str) -> dict:
    try:
        return manifest["packages"][key]
    except KeyError:
        raise PartitionError(f"unknown package {key!r}") from None


def strip_comments(text: str) -> str:
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"//[^\n]*", "", text)


def call_spans(text: str, start: int) -> str:
    """Return the argument text of the call whose '(' is at text[start - 1]."""
    depth, i = 1, start
    while i < len(text) and depth:
        if text[i] == "(":
            depth += 1
        elif text[i] == ")":
            depth -= 1
        i += 1
    return text[start:i - 1]


def source_classes(root: Path, pkg: dict) -> dict[str, Path]:
    found: dict[str, Path] = {}
    for file in sorted((root / pkg["testSources"]).rglob("*.swift")):
        for name in CLASS_RE.findall(file.read_text()):
            if name in found:
                raise PartitionError(f"test class {name} is declared twice ({found[name]} and {file})")
            found[name] = file
    return found


def file_problems(text: str, manifest: dict) -> list[str]:
    code = strip_comments(text)
    problems = [f"window-server API {m.group(0)!r}" for marker in manifest["windowServerMarkers"]
                for m in [re.search(marker, code)] if m]
    for factory in manifest["panelFactories"]:
        for m in re.finditer(factory, code):
            args = call_spans(code, m.end())
            if not re.search(r"createsNativePanels\s*:\s*false\b", args):
                problems.append(f"{m.group(0)!r} without createsNativePanels: false")
    return problems


def check(root: Path, manifest: dict) -> list[str]:
    errors: list[str] = []
    try:
        hosted_disabled(manifest)
    except PartitionError as error:
        errors.append(str(error))
    for key, pkg in manifest["packages"].items():
        classes = source_classes(root, pkg)
        headless = pkg["headless"]
        if len(set(headless)) != len(headless):
            errors.append(f"{key}: duplicate headless class")
        if headless != sorted(headless):
            errors.append(f"{key}: keep the headless list sorted")
        for name in headless:
            file = classes.get(name)
            if file is None:
                errors.append(f"{key}: headless class {name} has no XCTestCase declaration")
                continue
            text = file.read_text()
            if re.search(r"^\s*#if\b", text, flags=re.M):
                errors.append(f"{key}: headless class {name} is conditionally compiled; it would vanish from the listed suite")
            errors += [f"{key}: {name} ({file.relative_to(root)}): {p}" for p in file_problems(text, manifest)]
        for selector in pkg.get("rocketReport", []):
            name, _, case = selector.partition("/")
            if name not in classes or (not case and name in headless):
                errors.append(f"{key}: Rocket report entry {selector} must name a declared case or a GUI class")
            elif case and not re.search(r"\bfunc\s+" + re.escape(case) + r"\s*\(", classes[name].read_text()):
                errors.append(f"{key}: Rocket report entry {selector} must name a declared test")
        owner = pkg.get("ownerGui", [])
        if owner != sorted(owner) or len(set(owner)) != len(owner):
            errors.append(f"{key}: keep the ownerGui list sorted and unique")
        for name in owner:
            if name in headless:
                errors.append(f"{key}: {name} is both headless and ownerGui")
            if name not in classes:
                errors.append(f"{key}: ownerGui class {name} has no XCTestCase declaration")
        for test_id, rule in pkg.get("allowedSkips", {}).items():
            name = test_id.split("/")[0]
            if name not in classes:
                errors.append(f"{key}: allowed skip {test_id} names no test class")
            leg = "headless" if name in headless else "gui"
            if rule.get("leg") != leg:
                errors.append(f"{key}: allowed skip {test_id} must name its own leg {leg!r}")
            if not rule.get("reason"):
                errors.append(f"{key}: allowed skip {test_id} needs a reason")
    return errors


def _strip_code(text: str) -> str:
    """Comments and string literal contents removed, so braces inside them cannot unbalance a body."""
    return STRING_RE.sub('""', strip_comments(text))


def _bodies(code: str, header: re.Pattern) -> list[str]:
    """The text between the braces of each declaration that `header` matches (header ends at its '{')."""
    out = []
    for m in header.finditer(code):
        depth, i = 1, m.end()
        while i < len(code) and depth:
            depth += {"{": 1, "}": -1}.get(code[i], 0)
            i += 1
        if depth:
            raise PartitionError(f"unbalanced braces after {m.group(0).strip()!r}")
        out.append(code[m.end():i - 1])
    return out


def _top_level(body: str) -> str:
    """The body with every nested block emptied: only the declaration's own members remain."""
    out, depth = [], 0
    for ch in body:
        if ch == "}":
            depth -= 1
        if depth == 0:
            out.append(ch)
        if ch == "{":
            depth += 1
    return "".join(out)


def static_ids(root: Path, pkg: dict) -> list[str]:
    """Test IDs of the headless classes, from their declarations and every extension of them in the test module.

    A test is what XCTest discovers: an instance method named test*, no parameters, not private, at the top level of
    the class or of an extension of it.
    """
    module = pkg["testModule"]
    codes = [_strip_code(f.read_text()) for f in sorted((root / pkg["testSources"]).rglob("*.swift"))]
    ids: list[str] = []
    for name in pkg["headless"]:
        header = re.compile(r"\b(?:class\s+" + re.escape(name) + r"\s*:\s*XCTestCase|extension\s+" + re.escape(name) + r")\b[^{;]*\{")
        found = []
        for code in codes:
            for body in _bodies(code, header):
                for m in TEST_FUNC_RE.finditer(_top_level(body)):
                    modifiers = m.group(2).split()
                    if not {"static", "class", "private", "fileprivate"} & set(modifiers):
                        found.append(f"{module}.{name}/{m.group(3)}")
        if not found:
            raise PartitionError(f"headless class {name} has no statically visible test method")
        ids += found
    duplicates = sorted({i for i in ids if ids.count(i) > 1})
    if duplicates:
        raise PartitionError("test methods declared twice: " + ", ".join(duplicates))
    return [i for i in ids if not any(re.search(pattern, i) for pattern in rocket_report_filters(pkg))]


def plan_static(pkg: dict, listed: list[str], leg: str) -> tuple[list[str], list[str], dict]:
    """The headless leg from a static-list: same arguments as plan(), expected = the listed share itself."""
    if leg != "headless":
        raise PartitionError("a static list covers only the headless leg")
    module, headless = pkg["testModule"], pkg["headless"]
    selector = class_regex(module, headless)
    suite = [i for i in listed if not any(re.search(s, i) for s in pkg.get("preexistingSkip", []))]
    stray = [i for i in suite if not re.search(selector, i)]
    if stray:
        raise PartitionError("static list names tests outside the headless share: " + ", ".join(stray[:5]))
    present = {i.split("/")[0] for i in suite}
    missing = [n for n in headless if f"{module}.{n}" not in present]
    if missing:
        raise PartitionError("headless classes absent from the static list: " + ", ".join(missing))
    args = [a for s in pkg.get("preexistingSkip", []) + rocket_report_filters(pkg) for a in ("--skip", s)] + ["--filter", selector]
    return args, suite, {"suite": len(suite), "headless": len(suite), "list": "static"}


def listed_ids(text: str, module: str) -> list[str]:
    ids = [line.strip() for line in text.splitlines() if re.fullmatch(r"\w+\.\w+/\w+", line.strip())]
    if not any(i.startswith(module + ".") for i in ids):
        raise PartitionError(f"`swift test list` output names no {module} tests")
    return ids


def class_regex(module: str, names: list[str]) -> str:
    return "^" + re.escape(module) + r"\.(" + "|".join(map(re.escape, names)) + ")/"


ONLY_RE = re.compile(r"none|[A-Za-z_]\w*(?:,[A-Za-z_]\w*)*")


def parse_only(value: str | None) -> list[str] | None:
    """--only: None/"full" = the leg's whole share; "none" = no class; else a comma-separated class list (D169)."""
    if value is None or value == "full":
        return None
    if not ONLY_RE.fullmatch(value):
        raise PartitionError(f"--only must be full, none or comma-separated class names, got {value[:80]!r}")
    return [] if value == "none" else sorted(set(value.split(",")))


def hosted_only_skips(pkg: dict) -> list[str]:
    """--skip arguments for the manifest's hostedOnly tests (exact ids, anchored)."""
    module = pkg["testModule"]
    return [a for h in pkg.get("hostedOnly", []) for a in ("--skip", "^" + re.escape(f"{module}.{h}") + "$")]


def narrow(pkg: dict, args: list[str], expected: list[str], summary: dict, only: list[str]) -> tuple[list[str], list[str], dict]:
    """Keep the leg's own share of the selected classes (D169). Tests of other modules in the leg stay.

    The share is never widened: a selected class of the other leg, or one absent from the listed suite
    (conditionally compiled out), is ignored. An empty result writes no arguments: the caller runs nothing.
    """
    module = pkg["testModule"]
    keep = [i for i in expected if not i.startswith(module + ".") or i.split("/")[0][len(module) + 1:] in only]
    names = sorted({i.split("/")[0][len(module) + 1:] for i in keep if i.startswith(module + ".")})
    others = sorted({i.split(".")[0] for i in keep if not i.startswith(module + ".")})
    summary = {**summary, "selected": len(keep), "selectedClasses": len(names)}
    if not keep:
        return [], [], summary
    narrowed = [a for s in pkg.get("preexistingSkip", []) + rocket_report_filters(pkg) for a in ("--skip", s)]
    if summary.get("hostedOnlyUnrun"):
        narrowed += hosted_only_skips(pkg)
    if names:
        narrowed += ["--filter", class_regex(module, names)]
    for other in others:
        narrowed += ["--filter", "^" + re.escape(other) + r"\."]
    return narrowed, keep, summary


def plan(pkg: dict, listed: list[str], leg: str, only: list[str] | None = None,
         hosted_disabled: bool = False) -> tuple[list[str], list[str], dict]:
    """The leg's arguments and expected tests. hosted_disabled (manifest "hostedGuiLeg": "disabled"): the hosted GUI leg
    runs nothing, so the owner-gui leg takes the WHOLE GUI share (ownerGui plus the window-server classes the hosted leg
    used to run) and no class is left unrun."""
    if only is not None:
        return narrow(pkg, *plan(pkg, listed, leg, hosted_disabled=hosted_disabled), only)
    if leg not in LEGS:
        raise PartitionError(f"unknown leg {leg!r}")
    module, headless = pkg["testModule"], pkg["headless"]
    report_filters = rocket_report_filters(pkg)
    if leg == "rocket-report":
        report = [i for i in listed if any(re.search(pattern, i) for pattern in report_filters)]
        return [a for pattern in report_filters for a in ("--filter", pattern)], report, {"suite": len(report)}
    skips = pkg.get("preexistingSkip", []) + report_filters
    suite = [i for i in listed if not any(re.search(pattern, i) for pattern in skips)]
    present = {i.split("/")[0] for i in suite}
    missing = [n for n in headless if f"{module}.{n}" not in present]
    if missing:
        raise PartitionError("headless classes absent from the listed suite: " + ", ".join(missing))
    selector = class_regex(module, headless)
    expected_headless = [i for i in suite if re.search(selector, i)]
    expected_gui = [i for i in suite if not re.search(selector, i)]
    assert sorted(expected_headless + expected_gui) == sorted(suite)
    assert not set(expected_headless) & set(expected_gui)
    if not expected_headless or not expected_gui:
        raise PartitionError("both legs must run at least one test")
    args = [a for pattern in skips for a in ("--skip", pattern)]
    summary = {"suite": len(suite), "gui": len(expected_gui), "headless": len(expected_headless)}
    if leg in ("headless", "gui"):
        args += ["--filter", selector] if leg == "headless" else ["--skip", selector]
        return args, (expected_headless if leg == "headless" else expected_gui), summary
    if hosted_disabled:
        if leg == "hosted-gui":
            raise PartitionError("the hosted GUI leg is disabled in the manifest (hostedGuiLeg); it plans no tests")
        # hostedOnly tests (a status-item placement test that only runs on a hosted Mac) are never selected on the owner Mac,
        # where they could only skip and certify green without running. They stay assigned to the hosted leg, which is off:
        # the plan names them as unrun so that gap is explicit, and the partition stays complete (owner + headless + hostedOnly).
        hosted_only = pkg.get("hostedOnly", [])
        absent = [h for h in hosted_only if f"{module}.{h}" not in set(suite)]
        if absent:
            raise PartitionError("hostedOnly tests absent from the listed suite: " + ", ".join(absent))
        unrun = [i for i in expected_gui if i.split(".", 1)[1] in hosted_only]
        owner_share = [i for i in expected_gui if i not in unrun]
        return (args + ["--skip", selector] + hosted_only_skips(pkg), owner_share,
                {**summary, "hosted-gui": 0, "owner-gui": len(owner_share), "hostedOnlyUnrun": unrun})
    owner = pkg.get("ownerGui", [])
    if not owner:
        if leg == "owner-gui":
            raise PartitionError("the manifest names no ownerGui classes")
        return args + ["--skip", selector], expected_gui, summary
    missing = [n for n in owner if f"{module}.{n}" not in present]
    if missing:
        raise PartitionError("ownerGui classes absent from the listed suite: " + ", ".join(missing))
    owner_selector = class_regex(module, owner)
    expected_owner = [i for i in expected_gui if re.search(owner_selector, i)]
    expected_hosted = [i for i in expected_gui if not re.search(owner_selector, i)]
    summary = {**summary, "hosted-gui": len(expected_hosted), "owner-gui": len(expected_owner)}
    if leg == "owner-gui":
        return args + ["--filter", owner_selector], expected_owner, summary
    return args + ["--skip", selector, "--skip", owner_selector], expected_hosted, summary


def verify(pkg: dict, expected: list[str], log: str, leg: str) -> list[str]:
    executed: dict[str, str] = {}
    errors: list[str] = []
    for module, name, method, status in CASE_RE.findall(log):
        test_id = f"{module}.{name}/{method}"
        if test_id in executed:
            errors.append(f"{test_id} reported twice")
        executed[test_id] = status
    for test_id in sorted(set(expected) - set(executed)):
        errors.append(f"expected on the {leg} leg but not executed: {test_id}")
    for test_id in sorted(set(executed) - set(expected)):
        errors.append(f"executed on the {leg} leg but belongs to the other leg or is excluded: {test_id}")
    allowed = pkg.get("allowedSkips", {})
    for test_id, status in sorted(executed.items()):
        if status == "failed":
            errors.append(f"failed: {test_id}")
        if status == "skipped":
            rule = allowed.get(test_id.split(".", 1)[1])
            if not rule or rule["leg"] != ("gui" if leg in ("hosted-gui", "owner-gui") else leg):
                errors.append(f"skipped without an allowed-skip entry for the {leg} leg: {test_id}")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    c = sub.add_parser("check")
    c.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[4])
    sl = sub.add_parser("static-list")
    sl.add_argument("--package", required=True)
    sl.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[4])
    for name in ("plan", "verify"):
        p = sub.add_parser(name)
        p.add_argument("--package", required=True)
        p.add_argument("--leg", required=True, choices=LEGS)
        p.add_argument("--list", required=True, type=Path, help="`swift test list` output")
        if name == "plan":
            p.add_argument("--args", required=True, type=Path, help="write swift test arguments, one per line")
        else:
            p.add_argument("--log", required=True, type=Path, help="the leg's swift test output")
        p.add_argument("--only", help="D169: full (default), none, or comma-separated classes of the test module")
        p.add_argument("--static", action="store_true", help="--list is static-list output (headless leg only)")
    for p in sub.choices.values():
        p.add_argument("--rocket-frozen-ref", help="git ref to read rocket-frozen.json from (default origin/main), never the checkout")
    ns = parser.parse_args(argv)
    try:
        manifest = load_manifest()
        repo = ns.root if ns.command in ("check", "static-list") else Path(__file__).resolve().parents[4]
        if ns.command == "check":
            # Static rules look at the checkout's own file, so a malformed or dangling entry fails its PR.
            head = repo / FROZEN_PATH
            load_rocket_report(manifest, json.loads(head.read_text()) if head.exists() else {}, require_reasons=True)
        else:
            load_rocket_report(manifest, trusted_frozen(repo, ns.rocket_frozen_ref))
        if ns.command == "check":
            errors = check(ns.root, manifest)
            if errors:
                print("\n".join(errors), file=sys.stderr)
                return 1
            for key, pkg in manifest["packages"].items():
                total = len(source_classes(ns.root, pkg))
                print(f"{key}: {len(pkg['headless'])} headless classes ({len(static_ids(ns.root, pkg))} tests), "
                      f"{total - len(pkg['headless'])} GUI-leg classes")
            return 0
        pkg = package(manifest, ns.package)
        if ns.command == "static-list":
            print("\n".join(static_ids(ns.root, pkg)))
            return 0
        listed = listed_ids(ns.list.read_text(), pkg["testModule"])
        if ns.static:
            if ns.only not in (None, "full"):
                raise PartitionError("--static takes the whole headless share; --only narrows a swift test list")
            args, expected, summary = plan_static(pkg, listed, ns.leg)
        else:
            args, expected, summary = plan(pkg, listed, ns.leg, parse_only(ns.only),
                                           hosted_disabled=hosted_disabled(manifest))
        if ns.command == "plan":
            ns.args.write_text("".join(a + "\n" for a in args))
            print(json.dumps({"leg": ns.leg, **summary}))
            return 0
        errors = verify(pkg, expected, ns.log.read_text(errors="replace"), ns.leg)
        if errors:
            print("\n".join(errors), file=sys.stderr)
            return 1
        print(f"{ns.leg} leg executed exactly its {len(expected)} of {summary['suite']} tests")
        return 0
    except PartitionError as error:
        print(f"partition: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
