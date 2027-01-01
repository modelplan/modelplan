#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Split the native XCTest suite between the GUI runner and an ordinary runner.

The manifest (native-test-partition.json) lists the test classes that are proven not to need a
window server ("headless"). Everything else, including every new class, stays on the GUI leg, so
the conservative default is the slow leg, never the unsafe one.

  check   static rules for the manifest, including XCTest skips (Linux CI and both Mac legs)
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
The pull request's own Mac job narrows with `--only` too (#3053, pr-gui-classes.sh) and adds `--require-selected`: a
selected class that the source declares but the built suite lacks is an error there, not a class to pass over.
"""
from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import subprocess
import sys
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

MANIFEST = Path(__file__).with_name("native-test-partition.json")
MANIFEST_PATH = "desktop/native/tools/ci/native-test-partition.json"
LEGS = ("gui", "headless", "hosted-gui", "owner-gui")
# D62: the GUI share splits further into "hosted-gui" (a hosted Mac's real WindowServer session) and
# "owner-gui" (the manifest's ownerGui classes, which need the owner's GUI Mac). gui = hosted-gui + owner-gui.
XCTEST_CASE = r"(?:XCTest\s*\.\s*)?XCTestCase\b"
CLASS_RE = re.compile(r"\bclass\s+(\w+)\s*:\s*" + XCTEST_CASE)
CASE_RE = re.compile(r"Test Case '-\[(\w+)\.(\w+) (\w+)\]' (passed|failed|skipped)")


class PartitionError(Exception):
    pass


STRING_RE = re.compile(r'#+"""[\s\S]*?"""#+|"""[\s\S]*?"""|#+"(?:[^"\n]|"(?!#))*"#+|"(?:\\.|[^"\\\n])*"')
TEST_FUNC_RE = re.compile(r"(?:^|[;\n{}])\s*((?:@[\w.]+(?:\([^)]*\))?\s*)*)((?:\w+[ \t]+)*)func\s+(test\w*)\s*\(\s*\)")
TYPE_BODY_RE = re.compile(
    r"\b(?:class|extension|struct|enum|actor|protocol)\s+(?!func\b|var\b|subscript\b)"
    r"(\w+)\b[\w\s.,:<>?&]*\{"
)
FUNC_RE = re.compile(r"\bfunc\s+(\w+)\s*(?:<[^{}]*?>\s*)?\(")
FUNC_BODY_RE = re.compile(r"[\w\s.?<>,:()\[\]&=\-]*\{")
CALL_RE = re.compile(r"(?<![\w.])(?:(\w+)\s*\.\s*)?(\w+)\s*\(")
MEMBER_CALL_RE = re.compile(r"\.\s*(\w+)\s*\(")  # also the calls CALL_RE cannot see: self.a.b(), A().b(), a?.b()
SKIP_APIS = {"XCTSkip", "XCTSkipIf", "XCTSkipUnless"}
# Matched against the text before `func`: the declaration is invisible outside its own file.
FILE_PRIVATE_RE = re.compile(
    r"\b(?:private|fileprivate)\s+(?:(?:static|class|final|override|mutating|nonmutating|nonisolated|@\w+)\s+)*$")
# The instance methods XCTest itself calls before each test. Only a throwing override can skip.
SETUP_METHODS = {"setUp", "setUpWithError"}
INSTANCE_OVERRIDE_RE = re.compile(r"\boverride\s+(?:(?:public|open|internal|final|nonisolated|@\w+)\s+)*$")


# The only reasons for which a GUI class may stay on the owner's Mac (#3024). Such a class is NOT RUN on a hosted Mac and its
# evidence is owed before a public release.
OWNER_REASONS = (
    "second display",
    "real sleep and unlock",
    "signature, Keychain or a system permission of the signed app",
    "an installed vendor app",
    "frame cost on a known GPU",
)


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


UNSTABLE_PATH = "desktop/native/tools/ci/gui-unstable.json"


def unstable_entries(data: object) -> dict[str, dict]:
    """The GUI classes that are unstable on hosted Macs and so do not block a pull request (#3053). Every entry names an issue,
    an end date and its evidence; one bad entry makes the whole list invalid. After the end date the class blocks again."""
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 or not isinstance(data.get("classes"), dict):
        raise PartitionError(f"{UNSTABLE_PATH}: needs schemaVersion 1 and a classes object")
    for name, rule in data["classes"].items():
        rule = rule if isinstance(rule, dict) else {}
        until, evidence = rule.get("until"), rule.get("evidence")
        if type(rule.get("issue")) is not int or rule["issue"] < 1:
            raise PartitionError(f"{UNSTABLE_PATH}: {name} needs an issue number")
        try:
            if not re.fullmatch(r"\d{4}-\d\d-\d\d", until):
                raise ValueError
            datetime.date.fromisoformat(until)
        except (TypeError, ValueError):
            raise PartitionError(f"{UNSTABLE_PATH}: {name} needs an end date, until: YYYY-MM-DD") from None
        if not isinstance(evidence, str) or not re.search(r"/actions/runs/\d+", evidence):
            raise PartitionError(f"{UNSTABLE_PATH}: {name} needs evidence, the link of a run where it was unstable")
        if set(rule) != {"issue", "until", "evidence"}:
            raise PartitionError(f"{UNSTABLE_PATH}: {name} holds an unknown key")
    return data["classes"]


def unstable_problems(root: Path, manifest: dict) -> list[str]:
    if not (root / UNSTABLE_PATH).exists():
        return []  # no list excuses no class
    try:
        entries = unstable_entries(json.loads((root / UNSTABLE_PATH).read_text()))
    except (PartitionError, OSError, ValueError) as error:
        return [str(error) if isinstance(error, PartitionError) else f"{UNSTABLE_PATH}: unreadable ({type(error).__name__})"]
    pkg = package(manifest, "app-integration")
    gui = set(source_classes(root, pkg)) - set(pkg["headless"])
    return [f"{UNSTABLE_PATH}: {name} is no GUI class of app-integration" for name in sorted(set(entries) - gui)]


LEFT_OUT_PATH = "desktop/native/tools/ci/gui-left-out.json"


def left_out_entries(data: object) -> dict[str, dict[str, str]]:
    """What the pull request Mac job may leave out (#3053): skips by test, classes by build flag, a reason each."""
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 or set(data) - {"_comment"} != {"schemaVersion", "skips", "buildFlags"}:
        raise PartitionError(f"{LEFT_OUT_PATH}: needs schemaVersion 1, skips and buildFlags, and nothing else")
    for key, shape in (("skips", r"\w+/test\w*"), ("buildFlags", r"MODELPLAN_\w+")):
        entries = data[key]
        if not isinstance(entries, dict):
            raise PartitionError(f"{LEFT_OUT_PATH}: {key} is no object")
        for name, reason in entries.items():
            if not re.fullmatch(shape, name) or not isinstance(reason, str) or not reason.strip():
                raise PartitionError(f"{LEFT_OUT_PATH}: {key}: {name} is no valid name or has no reason")
    return {"skips": data["skips"], "buildFlags": data["buildFlags"]}


def trusted_left_out(root: Path, ref: str) -> dict[str, dict[str, str]]:
    """The list of the trusted ref, never of the checkout under test. An unreadable or invalid one allows nothing."""
    def git(*args: str) -> subprocess.CompletedProcess:
        return subprocess.run(["git", "-C", str(root), *args], capture_output=True, text=True)
    shown = git("show", f"{ref}:{LEFT_OUT_PATH}")
    try:
        if shown.returncode == 0:
            return left_out_entries(json.loads(shown.stdout))
        # Bootstrap only: until the change that adds this list is on main, it comes from the head.
        if git("rev-parse", "-q", "--verify", f"{ref}^{{commit}}").returncode == 0:
            return left_out_entries(json.loads((root / LEFT_OUT_PATH).read_text()))
        raise PartitionError(f"{ref} cannot be read")
    except (PartitionError, OSError, ValueError) as error:
        print(f"partition: nothing may be left out: {error}", file=sys.stderr)
        return {"skips": {}, "buildFlags": {}}


def trusted_package(root: Path, ref: str, key: str) -> dict:
    """A package of the manifest at the trusted ref; empty when it cannot be read, so it gives no reason for anything."""
    shown = subprocess.run(["git", "-C", str(root), "show", f"{ref}:{MANIFEST_PATH}"], capture_output=True, text=True)
    try:
        return package(json.loads(shown.stdout), key) if shown.returncode == 0 else {}
    except (PartitionError, ValueError, KeyError):
        return {}


def left_out_problems(root: Path) -> list[str]:
    if not (root / LEFT_OUT_PATH).exists():
        return []  # no list allows nothing
    try:
        left_out_entries(json.loads((root / LEFT_OUT_PATH).read_text()))
    except (PartitionError, OSError, ValueError) as error:
        return [str(error) if isinstance(error, PartitionError) else f"{LEFT_OUT_PATH}: unreadable ({type(error).__name__})"]
    return []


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


def required_exclusion_filters(pkg: dict) -> list[str]:
    return pkg.get("preexistingSkip", []) + rocket_report_filters(pkg)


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


def check(root: Path, manifest: dict, *, proposed_rocket: dict[str, list[str]] | None = None) -> list[str]:
    errors: list[str] = []
    if "hostedGuiLeg" in manifest:
        errors.append("hostedGuiLeg: the hosted GUI leg has no off switch (#3053); name a class that cannot run there in ownerGui")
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
        rocket_entries = pkg.get("rocketReport", []) if proposed_rocket is None else proposed_rocket[key]
        for selector in rocket_entries:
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
        reasons = pkg.get("ownerGuiReasons", {})
        for name in owner:
            if reasons.get(name) not in OWNER_REASONS:
                errors.append(f"{key}: ownerGui class {name} needs a reason in ownerGuiReasons, one of: " + "; ".join(OWNER_REASONS))
        for name in sorted(set(reasons) - set(owner)):
            errors.append(f"{key}: ownerGuiReasons names {name}, which is not an ownerGui class")
        for test_id, rule in pkg.get("allowedSkips", {}).items():
            name = test_id.split("/")[0]
            if name not in classes:
                errors.append(f"{key}: allowed skip {test_id} names no test class")
            leg = "headless" if name in headless else "gui"
            if rule.get("leg") != leg:
                errors.append(f"{key}: allowed skip {test_id} must name its own leg {leg!r}")
            if not rule.get("reason"):
                errors.append(f"{key}: allowed skip {test_id} needs a reason")
            if rule.get("ownMacSkipsToo", True) is not True or ("ownMacSkipsToo" in rule and leg != "gui"):
                errors.append(f"{key}: allowed skip {test_id}: ownMacSkipsToo is true or absent, and only for a GUI class")
            if "ownMacSkipsToo" in rule and test_id in pkg.get("hostedOnly", []):
                errors.append(f"{key}: hostedOnly test {test_id} must run on the hosted leg")
        errors.extend(f"{key}: {problem}" for problem in skip_problems(root, pkg, classes))
        for file in sorted((root / pkg["testSources"]).rglob("*.swift")):
            if re.search(r"\baddTeardownBlock\s*\{\s*(@MainActor\b|await\s+MainActor\.run\b)", strip_comments(file.read_text())):
                errors.append(f"{key}: {file.relative_to(root)}: write tearDownOnMain {{ ... }} for a teardown block of the main actor; "
                              "XCTest lets go of its own on any thread, and a window that dies there ends the process (#4465)")
    return errors


def _strip_code(text: str, *, keep_official_path: bool = False) -> str:
    """Mask comments and strings without moving offsets. The page audit keeps only the path marker."""
    trivia = re.compile(STRING_RE.pattern + r"|//[^\n]*|/\*")
    comment_delimiter = re.compile(r"/\*|\*/")
    parts, end = [], 0
    while match := trivia.search(text, end):
        parts.append(text[end:match.start()])
        end = match.end()
        if match.group() == "/*":
            depth = 1
            while depth and (delimiter := comment_delimiter.search(text, end)):
                depth += 1 if delimiter.group() == "/*" else -1
                end = delimiter.end()
            if depth:
                end = len(text)
        blank = re.sub(r"[^\n]", " ", text[match.start():end])
        if keep_official_path and not match.group().startswith("/"):
            path = ".tmp/official"
            offset = match.group().find(path)
            if offset >= 0:
                blank = blank[:offset] + path + blank[offset + len(path):]
        parts.append(blank)
    parts.append(text[end:])
    return "".join(parts)


def _body_end(code: str, start: int) -> int:
    depth = 1
    for i in range(start, len(code)):
        depth += {"{": 1, "}": -1}.get(code[i], 0)
        if depth == 0:
            return i
    line = code.count("\n", 0, start) + 1
    raise PartitionError(f"unbalanced braces at line {line}")


def _bodies(code: str, header: re.Pattern) -> list[str]:
    """The text between the braces of each declaration that `header` matches (header ends at its '{')."""
    out = []
    for m in header.finditer(code):
        out.append(code[m.end():_body_end(code, m.end())])
    return out


def _top_level(body: str) -> str:
    """The body with every nested block emptied: only the declaration's own members remain."""
    out, depth = [], 0
    for ch in body:
        if ch == "}":
            depth -= 1
        out.append(ch if depth == 0 or ch == "\n" else " ")
        if ch == "{":
            depth += 1
    return "".join(out)


def _is_test(match: re.Match) -> bool:
    return not {"static", "class", "private", "fileprivate"} & set(match.group(2).split())


@dataclass
class SwiftFunction:
    scope: str | tuple[Path, int] | None
    name: str
    test_id: str | None
    calls: list[tuple[str | None, str]]
    skips: set[str]
    file_private: bool
    test_setup: bool
    reads_official: bool


def _swift_functions(file: Path, root: Path, code: str, classes: dict[str, Path]) -> dict[tuple[Path, int], SwiftFunction]:
    """Index named function bodies, retaining lexical scope and source locations."""
    functions = {}
    relative = file.relative_to(root)

    def scan(start: int, end: int, scope: str | tuple[Path, int] | None, test_class: str | None = None):
        body = code[start:end]
        top = _top_level(body)
        tests = {m.end(3) for m in TEST_FUNC_RE.finditer(top) if _is_test(m)} if test_class else set()
        # Mask nested declarations so an uncalled helper cannot taint its enclosing function.
        code_without_declarations = list(body)
        for declaration in TYPE_BODY_RE.finditer(top):
            name = declaration.group(1)
            content = start + declaration.end()
            close = _body_end(code, content)
            scan(content, close, name, name if name in classes else None)
            first, last = declaration.start(), close - start + 1
            code_without_declarations[first:last] = " " * (last - first)
        for declaration in FUNC_RE.finditer(top):
            name = declaration.group(1)
            args = call_spans(top, declaration.end())
            header = FUNC_BODY_RE.match(top, declaration.end() + len(args) + 1)
            if header is None:
                continue
            content = start + header.end()
            close = _body_end(code, content)
            function_id = (file, content)
            test_id = f"{test_class}/{name}" if declaration.end(1) in tests else None
            function_calls, skips, reads_official = scan(content, close, function_id)
            file_private = bool(FILE_PRIVATE_RE.search(top[:declaration.start()]))
            test_setup = bool(test_class and name in SETUP_METHODS and not args.strip()
                              and re.search(r"\bthrows\b", header.group())
                              and INSTANCE_OVERRIDE_RE.search(top[:declaration.start()]))
            functions[function_id] = SwiftFunction(scope, name, test_id, function_calls, skips, file_private,
                                                   test_setup, reads_official)
            first, last = declaration.start(), close - start + 1
            code_without_declarations[first:last] = " " * (last - first)
        calls, skips, seen = [], set(), set()
        text = "".join(code_without_declarations)
        for match in CALL_RE.finditer(text):
            seen.add(match.start(2))
            if match[2] in SKIP_APIS:
                skips.add(_location(relative, code, start + match.start()))
            else:
                calls.append((match[1], match[2]))
        # "?" stands for a receiver that is an expression, not a name.
        calls += [("?", match[1]) for match in MEMBER_CALL_RE.finditer(text) if match.start(1) not in seen]
        return calls, skips, ".tmp/official" in text

    scan(0, len(code), None)
    return functions


def _location(file: Path, code: str, offset: int) -> str:
    line = code.count("\n", 0, offset) + 1
    return f"{file}:{line}"


def _partition_condition(condition: str) -> bool | None:
    """Evaluate the absent SPI flag and leave platform or other build conditions unknown."""
    condition = re.sub(r"\b[A-Za-z_]\w*\s*\([^()]*\)", "?", condition)
    while group := re.search(r"\(([^()]*)\)", condition):
        value = _partition_condition(group[1])
        condition = condition[:group.start()] + {True: "true", False: "false", None: "?"}[value] + condition[group.end():]

    unknown = False
    for alternative in condition.split("||"):
        terms = []
        for term in alternative.split("&&"):
            literal = re.fullmatch(r"(!\s*)*(MODELPLAN_TEST_ONLY_SPI|true|false)", term.strip())
            if literal is None:
                terms.append(None)
            else:
                value = literal[2] == "true"
                terms.append(value != (term.count("!") % 2 == 1))
        if all(value is True for value in terms):
            return True
        if False not in terms:
            unknown = True
    return None if unknown else False


def _partition_code(code: str) -> str:
    """The partitioned SwiftPM build omits MODELPLAN_TEST_ONLY_SPI (the SPI jobs build separately)."""
    if "#" not in code:
        return code
    output, branches = [], []
    active = True
    for line in code.splitlines(keepends=True):
        directive = re.fullmatch(r"[ \t]*#(if|elseif|else|endif)\b([^\n]*)\n?", line)
        if directive:
            kind, condition = directive[1], directive[2].strip()
            if kind == "if":
                branches.append((active, True))
            if kind == "endif":
                active, _ = branches.pop()
            else:
                parent, remaining = branches[-1]
                value = True if kind == "else" else _partition_condition(condition)
                active = parent and remaining and value is not False
                branches[-1] = (parent, remaining and value is not True)
        output.append(re.sub(r"[^\n]", " ", line) if directive or not active else line)
    return "".join(output)


def skip_problems(root: Path, pkg: dict, classes: dict[str, Path], *,
                  official_tests: set[str] | None = None) -> list[str]:
    """Trace syntactically named calls within the test target; Swift still decides reachability at runtime."""
    sources = {file: _partition_code(_strip_code(file.read_text(), keep_official_path=official_tests is not None))
               for file in sorted((root / pkg["testSources"]).rglob("*.swift"))}
    if official_tests is None and not any(any(api in code for api in SKIP_APIS) for code in sources.values()):
        return []
    functions = {}
    for file, code in sources.items():
        functions.update(_swift_functions(file, root, code, classes))
    index = defaultdict(list)
    members = defaultdict(list)
    setups = defaultdict(list)
    for function_id, function in functions.items():
        index[function.scope, function.name].append(function_id)
        if isinstance(function.scope, str):
            members[function.name].append(function_id)
        if function.test_setup:
            setups[function.scope].append(function_id)

    def type_of(function_id):
        scope = functions[function_id].scope
        while isinstance(scope, tuple):
            scope = functions[scope].scope
        return scope

    def callees(function_id, qualifier, name):
        # Prefer lexical members over free functions, as Swift does for unqualified calls.
        if qualifier and qualifier not in ("self", "Self"):
            return index.get((qualifier, name), [])
        scope = functions[function_id].scope
        if not qualifier:
            local = index.get((function_id, name))
            if local:
                return local
        while isinstance(scope, tuple):
            local = index.get((scope, name))
            if local and not qualifier:
                return local
            scope = functions[scope].scope
        return index.get((scope, name)) or ([] if qualifier else index.get((None, name), []))

    excluded = [re.compile(pattern) for pattern in required_exclusion_filters(pkg)]
    allowed = pkg.get("allowedSkips", {})
    placed = set()
    errors = []
    for function_id, function in functions.items():
        if function.test_id is None:
            continue
        # XCTest runs the class's setup before the test, so a skip there skips this test (#2278).
        pending = [(entry_point, False, False) for entry_point in (function_id, *setups.get(function.scope, []))]
        visited = set()
        certain, ambiguous, guessed = set(), set(), set()
        while pending:
            current, uncertain, guess = pending.pop()
            if (current, uncertain, guess) in visited:
                continue
            visited.add((current, uncertain, guess))
            target = functions[current]
            # Follow named overloads, but don't attribute an unrelated type's method to a guessed receiver.
            if official_tests is not None and not guess and target.reads_official:
                official_tests.add(function.test_id)
            (guessed if guess else ambiguous if uncertain else certain).update(target.skips)
            for qualifier, name in target.calls:
                # The scanner indexes functions, not initializers. JourneySurfaces.init loads the official Deck.
                if official_tests is not None and not guess and name in ("officialBundle", "JourneySurfaces"):
                    official_tests.add(function.test_id)
                # A test class inherits XCTestCase directly: its `super` is never another class's member.
                if qualifier == "super" and type_of(current) in classes:
                    qualifier = "XCTestCase"
                candidates = callees(current, qualifier, name)
                # A matching name suffices to flag ambiguity, but not to choose a Swift overload.
                pending.extend((candidate, uncertain or len(candidates) != 1, guess) for candidate in candidates)
                if qualifier and not qualifier[0].isupper() and not candidates:
                    # The receiver may be an instance of any type with this member (#2277).
                    pending.extend((candidate, True, True) for candidate in members.get(name, [])
                                   if candidate[0] == current[0] or not functions[candidate].file_private)
        # A guessed receiver reports the test but never places a skip, so it cannot silence the check below.
        placed.update(certain | ambiguous)
        test_id = function.test_id
        full_id = f"{pkg['testModule']}.{test_id}"
        if any(pattern.search(full_id) for pattern in excluded):
            continue
        leg = "headless" if test_id.split("/")[0] in pkg["headless"] else "gui"
        if allowed.get(test_id, {}).get("leg") == leg:
            continue
        entry = f'allowedSkips["{test_id}"] with leg "{leg}" and a reason'
        test_file = function_id[0].relative_to(root)
        if certain:
            errors.append(f"{test_file}: {full_id} can skip on the {leg} leg ({', '.join(sorted(certain))}); add {entry}")
        elif ambiguous or guessed:
            locations = ", ".join(sorted(ambiguous | guessed))
            errors.append(f"{test_file}: cannot resolve the skip helper for {full_id} ({locations}); "
                          f"resolve the call to identify the skipping test; if it is this test, add {entry}")
    unplaced = {_location(file.relative_to(root), code, match.start())
                for file, code in sources.items() for match in CALL_RE.finditer(code) if match[2] in SKIP_APIS} - placed
    for location in sorted(unplaced):
        errors.append(f'{location}: cannot place this XCTest skip; identify its calling test and add '
                      'allowedSkips["Class/testMethod"] with its partition leg and a reason')
    return errors


def static_ids(root: Path, pkg: dict) -> list[str]:
    """Test IDs of the headless classes, from their declarations and every extension of them in the test module.

    A test is what XCTest discovers: an instance method named test*, no parameters, not private, at the top level of
    the class or of an extension of it.
    """
    module = pkg["testModule"]
    codes = [_strip_code(f.read_text()) for f in sorted((root / pkg["testSources"]).rglob("*.swift"))]
    ids: list[str] = []
    for name in pkg["headless"]:
        header = re.compile(r"\b(?:class\s+" + re.escape(name) + r"\s*:\s*" + XCTEST_CASE
                            + r"|extension\s+" + re.escape(name) + r"\b)[^{;]*\{")
        found = []
        for code in codes:
            for body in _bodies(code, header):
                for m in TEST_FUNC_RE.finditer(_top_level(body)):
                    if _is_test(m):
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
    args = [a for s in required_exclusion_filters(pkg) for a in ("--skip", s)] + ["--filter", selector]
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
    narrowed = [a for s in required_exclusion_filters(pkg) for a in ("--skip", s)]
    if names:
        narrowed += ["--filter", class_regex(module, names)]
    for other in others:
        narrowed += ["--filter", "^" + re.escape(other) + r"\."]
    return narrowed, keep, summary


def plan(pkg: dict, listed: list[str], leg: str, only: list[str] | None = None) -> tuple[list[str], list[str], dict]:
    """The leg's arguments and expected tests."""
    if only is not None:
        return narrow(pkg, *plan(pkg, listed, leg), only)
    if leg not in LEGS:
        raise PartitionError(f"unknown leg {leg!r}")
    module, headless = pkg["testModule"], pkg["headless"]
    skips = required_exclusion_filters(pkg)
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
    owner = pkg.get("ownerGui", [])
    # Every GUI leg, the full one of the owner's Mac included: an owner class that vanished must not count as run (#3053).
    missing = [n for n in owner if f"{module}.{n}" not in present]
    if missing and leg != "headless":
        raise PartitionError("ownerGui classes absent from the listed suite: " + ", ".join(missing))
    if leg in ("headless", "gui"):
        args += ["--filter", selector] if leg == "headless" else ["--skip", selector]
        return args, (expected_headless if leg == "headless" else expected_gui), summary
    if not owner:
        if leg == "owner-gui":
            raise PartitionError("the manifest names no ownerGui classes")
        return args + ["--skip", selector], expected_gui, summary
    owner_selector = class_regex(module, owner)
    expected_owner = [i for i in expected_gui if re.search(owner_selector, i)]
    expected_hosted = [i for i in expected_gui if not re.search(owner_selector, i)]
    summary = {**summary, "hosted-gui": len(expected_hosted), "owner-gui": len(expected_owner)}
    if leg == "owner-gui":
        return args + ["--filter", owner_selector], expected_owner, summary
    return args + ["--skip", selector, "--skip", owner_selector], expected_hosted, summary


# "Test skipped - why", and for XCTSkipIf and XCTSkipUnless "Test skipped: required true value but got false - why".
SKIP_REASON_RE = re.compile(r"-\[(\w+\.\w+) (\w+)\] : Test skipped(?: - |: )?(.*)")


def verify(pkg: dict, expected: list[str], log: str, leg: str, skips: dict[str, str] | None = None) -> list[str]:
    """skips: the only skips allowed, instead of the manifest's (the pull request Mac job, trusted_left_out)."""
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
    hosted = leg == "hosted-gui"
    for test_id, status in sorted(executed.items()):
        if status == "failed":
            errors.append(f"failed: {test_id}")
        if status == "skipped" and skips is not None:
            if test_id.split(".", 1)[1] not in skips:
                said = {f"{suite}/{method}": reason for suite, method, reason in SKIP_REASON_RE.findall(log)}.get(test_id) or "no reason given"
                errors.append(f"skipped, and a skipped test is not a passed one: {test_id} ({said})")
        elif status == "skipped":
            rule = allowed.get(test_id.split(".", 1)[1])
            if not rule or rule["leg"] != ("gui" if leg in ("hosted-gui", "owner-gui") else leg):
                errors.append(f"skipped without an allowed-skip entry for the {leg} leg: {test_id}")
            elif hosted and not rule.get("ownMacSkipsToo"):
                # The owner's Mac runs this test, so a skip here is a missing test, not a pass (#3053).
                errors.append(f"skipped on the hosted leg although the owner's Mac runs it: {test_id} ({rule['reason']})")
    return errors


def unlisted_classes(root: Path, pkg: dict, expected: list[str], leg: str = "hosted-gui") -> list[str]:
    """GUI classes with a compiled test in the source that the leg's full share does not contain; only the hosted share leaves
    the ownerGui classes out. The built suite's own list cannot show a class that never reached it. A class behind a MODELPLAN_* build flag belongs to the job that sets the flag."""
    prefix = pkg["testModule"] + "."
    listed = {i[len(prefix):].split("/")[0] for i in expected if i.startswith(prefix)}
    report = set(pkg.get("rocketReport", []))
    owed = pkg.get("ownerGui", []) if leg == "hosted-gui" else []
    elsewhere = {*pkg["headless"], *owed, *pkg.get("preexistingSkip", []), *report}
    missing = []
    for name, file in source_classes(root, pkg).items():
        if name in listed or name in elsewhere:
            continue
        code = re.sub(r"^([ \t]*#(?:if|elseif)\b.*)$", lambda m: re.sub(r"\bMODELPLAN_\w+", "MODELPLAN_TEST_ONLY_SPI", m[1]),
                      _strip_code(file.read_text()), flags=re.M)
        code = _partition_code(code)
        bodies = _bodies(code, re.compile(r"\bclass\s+" + name + r"\b[^{]*\{"))
        if any(_is_test(m) and f"{name}/{m[3]}" not in report for body in bodies for m in TEST_FUNC_RE.finditer(_top_level(body))):
            missing.append(name)
    return missing


def not_run(pkg: dict, log: str) -> list[str]:
    """What the hosted leg did not run, for its summary: the owner classes with their reasons, and the skipped tests."""
    reasons, allowed = pkg.get("ownerGuiReasons", {}), pkg.get("allowedSkips", {})
    lines = [f"NOT RUN {name}: {reasons.get(name, 'no reason recorded')} (owed before a public release)" for name in pkg.get("ownerGui", [])]
    skipped = sorted(f"{name}/{method}" for _, name, method, status in CASE_RE.findall(log) if status == "skipped")
    return lines + [f"NOT RUN {t}: skipped, on the owner's Mac too: {allowed.get(t, {}).get('reason', 'no reason recorded')}" for t in skipped]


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
            p.add_argument("--require-selected", action="store_true", help="#3053: fail when a class of --only has tests in the source but none in the built suite")
        else:
            p.add_argument("--log", required=True, type=Path, help="the leg's swift test output")
            p.add_argument("--left-out-ref", help="#3053: allow only the skips that gui-left-out.json names at this git ref")
        p.add_argument("--only", help="D169: full (default), none, or comma-separated classes of the test module")
        p.add_argument("--static", action="store_true", help="--list is static-list output (headless leg only)")
    for p in sub.choices.values():
        p.add_argument("--rocket-frozen-ref", help="git ref to read rocket-frozen.json from (default origin/main), never the checkout")
    ns = parser.parse_args(argv)
    try:
        manifest = load_manifest()
        repo = ns.root if ns.command in ("check", "static-list") else Path(__file__).resolve().parents[4]
        proposed_rocket = None
        if ns.command == "check":
            # Validate proposals from the checkout before loading the exclusions used by selection.
            head = repo / FROZEN_PATH
            load_rocket_report(manifest, json.loads(head.read_text()) if head.exists() else {}, require_reasons=True)
            proposed_rocket = {key: pkg["rocketReport"] for key, pkg in manifest["packages"].items()}
        load_rocket_report(manifest, trusted_frozen(repo, ns.rocket_frozen_ref))
        if ns.command == "check":
            errors = check(ns.root, manifest, proposed_rocket=proposed_rocket) + unstable_problems(ns.root, manifest) + left_out_problems(ns.root)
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
        if ns.command == "verify" and ns.left_out_ref:
            # #3053: a test that only the checkout under test leaves out is still expected, in the headless leg as well.
            known = trusted_package(repo, ns.left_out_ref, ns.package).get("preexistingSkip", [])
            pkg["preexistingSkip"] = [p for p in pkg.get("preexistingSkip", []) if p in known]
        if ns.static:
            if ns.only not in (None, "full"):
                raise PartitionError("--static takes the whole headless share; --only narrows a swift test list")
            args, expected, summary = plan_static(pkg, listed, ns.leg)
        else:
            args, expected, summary = plan(pkg, listed, ns.leg, parse_only(ns.only))
        if ns.command == "plan":
            only = parse_only(ns.only)
            if ns.require_selected:
                absent = set(unlisted_classes(repo, pkg, expected, ns.leg))
                if only is not None:
                    absent.intersection_update(only)
                if absent:
                    raise PartitionError("selected GUI classes absent from the built suite: " + ", ".join(sorted(absent)))
            ns.args.write_text("".join(a + "\n" for a in args))
            print(json.dumps({"leg": ns.leg, **summary}))
            return 0
        log = ns.log.read_text(errors="replace")
        skips = trusted_left_out(repo, ns.left_out_ref)["skips"] if ns.left_out_ref else None
        errors = verify(pkg, expected, log, ns.leg, skips)
        if ns.leg in ("gui", "hosted-gui") and parse_only(ns.only) is None:
            errors += [f"GUI class {name} has tests in the source but none in the built suite" for name in unlisted_classes(repo, pkg, expected, ns.leg)]
        if errors:
            print("\n".join(errors), file=sys.stderr)
            return 1
        print(f"{ns.leg} leg executed exactly its {len(expected)} of {summary['suite']} tests")
        if ns.leg == "hosted-gui":
            print("\n".join("- " + line for line in not_run(pkg, log)))
        return 0
    except PartitionError as error:
        print(f"partition: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
