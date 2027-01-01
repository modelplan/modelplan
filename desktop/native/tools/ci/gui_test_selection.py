#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Pick the GUI-leg XCTest classes a change is related to (owner D169).

A pull request's GUI leg runs only the app-integration GUI classes related to the files the branch
changed; the merge queue and the nightly main run always run the whole GUI share (trusted-mac.yml
forces it for every event except a branch dispatch). This is a speed-up for the PR round, not the
merge gate: anything this selector misses is still caught before the change reaches main.

The selection is conservative. Any path it cannot place is a reason to run the full GUI share:

  full   CI/workflow files, any Package.swift/Package.resolved, the partition and this selector,
         the test target's fixtures, a deleted Swift file, a non-Swift file inside the Swift package
         graph (resources, data), a Swift file whose declarations no GUI class names (a headless
         class does not count), or a
         selection that would cover most of the GUI share anyway, an empty change
  classes  the GUI classes declared in (or extended by) a changed test file, the GUI classes whose
         test files name a top-level declaration of a changed Swift file, and the GUI classes whose
         test files spell a repository path or file name that a changed path matches
  none   only paths outside the Swift package graph that no GUI test file names, Markdown inside
         it, tests of other targets and the verification/tooling scripts (they run in their own
         steps, whole, on every leg)

Usage: gui_test_selection.py select --changed <file with one path per line, or NUL-separated with --nul> [--root <repo>]
prints one line: "full", "none" or a comma-separated class list, and the reasons on stderr.

  types --base <commit> --head <commit>   the pull request's own Mac job (#3053). "whole" requires the entire hosted
         leg for a new GUI class or shared infrastructure (#4477). Otherwise it picks the
         GUI classes that name a type whose declaration the change touches, and the classes of a changed test file. A path
         that declares no type (CI, resources, documents) picks nothing, except a state table: a changed row, or a changed
         scene a row is shown by, picks the GUI classes that read the table, and those that name the row through a helper. "full" means that no selection could be made
         (unreadable diff, no changed file, more than MAX_CHANGED Swift files); it never becomes "none"
  batches --only <that line>              the classes to run, the closest first, a few per line, without the unstable ones
  cut --only <batch> --log <log>          what a batch finished before the time cap stopped it
  report --only <that line> --log <log> --late <file>   one line for the job: how many GUI classes ran, how many were left
         out, and by name those that did not fit into the time cap and those excused as unstable (gui-unstable.json). A
         class that the change names and that did not run for any other reason than one main states is refused: exit 3
"""
from __future__ import annotations

import argparse
import datetime
import json
import re
import subprocess
import sys
from pathlib import Path

import native_test_partition as partition

ROOT = Path(__file__).resolve().parents[4]
PACKAGE_KEY = "app-integration"
# The package whose test target the GUI leg runs; its Package.swift path dependencies span the graph.
GRAPH_ROOT = "desktop/native/ModelPlanAppIntegration"
FULL_PATTERNS = (
    re.compile(r"^\.github/"),
    re.compile(r"(^|/)Package\.(swift|resolved)$"),
    re.compile(r"^desktop/native/tools/ci/"),
    re.compile(r"^desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures/"),
)
# Python/Node/shell tooling inside desktop/native runs in its own steps, not inside the XCTest classes.
SCRIPT = re.compile(r"^desktop/native/(verification|tools)/.*\.(py|mjs|sh)$")
# Above this share of the GUI classes a selection saves little: run the whole share instead.
FULL_SHARE = 0.6
MAX_CHANGED = 300
GUI_HARNESS = {
    partition.MANIFEST_PATH, partition.LEFT_OUT_PATH, partition.UNSTABLE_PATH,
    "desktop/native/tools/ci/gui_test_selection.py",
    "desktop/native/tools/ci/native_test_partition.py",
    "desktop/native/tools/ci/gui-watchdog.pl",
    "desktop/native/tools/ci/pr-gui-classes.sh",
    ".github/workflows/mac-compile-pr-job.yml",
}
WINDOW_INFRASTRUCTURE = re.compile(
    r"(?:App)?LifecycleCoordinator|HostVerifiedWindowAdapter|SettingsWindowHost|"
    r"CockpitWindow(?:Controller(?:\+\w+)?|Types|Layout|Input|Animation)|SettingsWindowController")
TOP_LEVEL_DECL = re.compile(
    r"^(?:@\w+(?:\([^)\n]*\))?\s+)*"
    r"((?:(?:public|internal|package|open|final|private|fileprivate|nonisolated|indirect|static)\s+)*)"
    r"(class|struct|enum|protocol|actor|extension|typealias|func|let|var)\s+([A-Za-z_]\w*)",
    re.M)
STRING_LITERAL = re.compile(r'"([^"\\\n]*)"')


def package_graph(root: Path, start: str = GRAPH_ROOT) -> list[str]:
    """Repository-relative directories of the Swift packages the GUI leg builds (path dependencies only)."""
    seen: list[Path] = []
    todo = [(root / start).resolve()]
    while todo:
        directory = todo.pop()
        if directory in seen:
            continue
        seen.append(directory)
        manifest = directory / "Package.swift"
        if not manifest.is_file():
            raise partition.PartitionError(f"no Package.swift in {directory}")
        # Only whole-line and block comments: a URL's "//" must not hide a remote dependency.
        text = re.sub(r"^\s*//[^\n]*", "", re.sub(r"/\*.*?\*/", "", manifest.read_text(), flags=re.S), flags=re.M)
        for call in re.finditer(r"\.package\(([^)]*)\)", text):
            path = re.search(r'path:\s*"([^"]+)"', call.group(1))
            if path:
                todo.append((directory / path.group(1)).resolve())
            elif "url:" in call.group(1):
                # #1393: a remote package pinned in the committed Package.resolved next to its manifest (Sparkle) has
                # no sources in this repository; a change to either file selects the full suite (FULL_PATTERNS).
                url = re.search(r'url:\s*"([^"]+)"', call.group(1))
                if not url or normalized_url(url.group(1)) not in resolved_locations(directory):
                    raise partition.PartitionError(f"{manifest}: remote package dependency; extend the selector")
    return sorted(str(d.relative_to(root.resolve())) for d in seen)


def normalized_url(url: str) -> str:
    return url.rstrip("/").removesuffix(".git").lower()


def resolved_locations(directory: Path) -> set[str]:
    """Remote locations pinned (with a revision) in the Package.resolved beside a manifest; none without one."""
    lock = directory / "Package.resolved"
    if not lock.is_file():
        return set()
    try:
        data = json.loads(lock.read_text())
        pins = data["object"]["pins"] if data.get("version") == 1 else data["pins"]
        return {normalized_url(pin.get("location") or pin["repositoryURL"]) for pin in pins if pin["state"].get("revision")}
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise partition.PartitionError(f"{lock}: unreadable Package.resolved ({type(error).__name__})") from None


def in_graph(path: str, graph: list[str]) -> bool:
    return any(path == d or path.startswith(d + "/") for d in graph)


def declarations(text: str) -> tuple[set[str], set[str]]:
    """Visible top-level names a file declares, and the types it extends."""
    names, extended = set(), set()
    for modifiers, kind, name in TOP_LEVEL_DECL.findall(partition.strip_comments(text)):
        if kind == "extension":
            extended.add(name)
        elif not re.search(r"\b(private|fileprivate)\b", modifiers):
            names.add(name)
    return names, extended


def path_literals(text: str) -> set[str]:
    """Repository paths and file names a test file spells, normalised (leading ./ and ../ dropped)."""
    found = set()
    for literal in STRING_LITERAL.findall(text):
        literal = re.sub(r"^(?:\.\.?/)+", "", literal).strip("/")
        if not re.fullmatch(r"[A-Za-z0-9_.+-]+(?:/[A-Za-z0-9_.+-]+)*", literal):
            continue
        if "/" in literal or re.fullmatch(r"[A-Za-z0-9_+-]{3,}\.[A-Za-z0-9]{2,5}", literal):
            found.add(literal)
    return found


def literal_matches(literal: str, path: str) -> bool:
    """A file name matches a path's last component; a path matches whole components anywhere in the path."""
    if "/" not in literal:
        return path.rsplit("/", 1)[-1] == literal
    return ("/" + literal + "/") in ("/" + path + "/")


class Suite:
    """The app-integration test sources: classes per file, GUI share, names and paths each file spells."""

    def __init__(self, root: Path, manifest: dict):
        pkg = partition.package(manifest, PACKAGE_KEY)
        self.test_dir = pkg["testSources"]
        classes = partition.source_classes(root, pkg)
        self.gui = sorted(name for name in classes if name not in pkg["headless"])
        self.files: dict[str, dict] = {}
        for file in sorted((root / self.test_dir).rglob("*.swift")):
            text = file.read_text()
            rel = str(file.relative_to(root))
            names, extended = declarations(text)
            self.files[rel] = {
                "classes": [n for n in partition.CLASS_RE.findall(text)],
                "extended": extended,
                "names": names,
                "words": set(re.findall(r"\b[A-Za-z_]\w*\b", partition.strip_comments(text))),
                "literals": path_literals(text),
                "strings": set(STRING_LITERAL.findall(text)),
            }

    def owners(self, rel: str) -> set[str]:
        """Test classes whose tests live in this file (declared or extended here)."""
        info = self.files[rel]
        return set(info["classes"]) | (info["extended"] & self.every_class())

    def every_class(self) -> set[str]:
        return {c for f in self.files.values() for c in f["classes"]}

    def referencing(self, names: set[str], exclude: str = "") -> set[str]:
        return {c for rel, f in self.files.items() if rel != exclude and f["words"] & names for c in self.owners(rel)}

    def spelling(self, path: str) -> set[str]:
        return {c for rel, f in self.files.items() if any(literal_matches(l, path) for l in f["literals"])
                for c in self.owners(rel)}


def is_other_test_dir(path: str) -> bool:
    return any(part == "Tests" or part.endswith("Tests") for part in path.split("/")[:-1])


def select(changed: list[str], root: Path = ROOT, manifest: dict | None = None) -> tuple[str, list[str]]:
    """Return ("full" | "none" | "classes", sorted GUI classes) and print a reason per path to stderr."""
    manifest = manifest or partition.load_manifest()
    suite = Suite(root, manifest)
    graph = package_graph(root)
    gui = set(suite.gui)
    selected: set[str] = set()
    reasons: list[str] = []

    def full(why: str) -> tuple[str, list[str]]:
        print(f"gui-selection: full suite: {why}", file=sys.stderr)
        return "full", []

    # Any control character (CR, LF, tab, ...) in a path means the list cannot be trusted to split the way Git meant.
    if any(any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in p) for p in changed):
        return full("a changed path contains a control character")
    # Paths are compared byte-exact: one with leading or trailing whitespace is an odd name, never trimmed into another.
    if any(p != p.strip() for p in changed if p):
        return full("a changed path has leading or trailing whitespace")
    paths = sorted({p for p in changed if p})
    if not paths:
        return full("no changed path to select from")
    if len(paths) > MAX_CHANGED:
        return full(f"{len(paths)} changed paths")
    for path in paths:
        if any(p.search(path) for p in FULL_PATTERNS):
            return full(f"{path} is CI, package or test infrastructure")
        hits = suite.spelling(path)
        exists = (root / path).is_file()
        if not in_graph(path, graph):
            reasons.append(f"{path}: outside the Swift package graph; named by {len(hits)} GUI-leg classes")
        elif path.endswith(".md"):
            reasons.append(f"{path}: documentation; named by {len(hits)} classes")
        elif SCRIPT.search(path):
            reasons.append(f"{path}: verification/tooling script (run by its own steps); named by {len(hits)} classes")
        elif not path.endswith(".swift"):
            return full(f"{path} is a non-Swift file in the Swift package graph")
        elif not exists:
            return full(f"{path} was deleted or renamed")
        elif path.startswith(suite.test_dir + "/"):
            own = suite.owners(path)
            info, tests = suite.files[path], suite.every_class()
            # Support it declares, and production types it extends for other files (fixtures, helpers).
            users = suite.referencing((info["names"] | info["extended"]) - tests, exclude=path)
            if not own and not users:
                return full(f"{path} is shared test support that no class names")
            hits |= own | users
            reasons.append(f"{path}: test file of {len(own)} classes, support used by {len(users - own)} more")
        elif is_other_test_dir(path):
            reasons.append(f"{path}: tests of another target, not part of the app-integration GUI leg")
        else:
            names, extended = declarations((root / path).read_text())
            # Only GUI classes count: a file named by headless classes alone may still reach the GUI leg indirectly.
            users = suite.referencing(names | extended) & gui
            if not users:
                return full(f"{path} declares nothing a GUI-leg test names (it may be reached indirectly)")
            hits |= users
            reasons.append(f"{path}: {len(users)} classes name its declarations")
        selected |= hits
    for line in reasons:
        print(f"gui-selection: {line}", file=sys.stderr)
    selected &= gui
    if not selected:
        print("gui-selection: no GUI-leg class is related to this change", file=sys.stderr)
        return "none", []
    if len(selected) >= FULL_SHARE * len(gui):
        return full(f"{len(selected)} of {len(gui)} GUI classes are related")
    print(f"gui-selection: {len(selected)} of {len(gui)} GUI classes", file=sys.stderr)
    return "classes", sorted(selected)


def render(mode: str, classes: list[str]) -> str:
    return ",".join(classes) if mode == "classes" else mode


def git(root: Path, *args: str) -> str:
    done = subprocess.run(["git", "-C", str(root), *args], capture_output=True)
    if done.returncode:
        raise partition.PartitionError(f"git {args[0]} failed: {done.stderr.decode(errors='replace').strip()[:200]}")
    return done.stdout.decode("utf-8", "surrogateescape")


HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", re.M)


def touched_names(text: str, lines: set[int], repo_names: set[str]) -> set[str]:
    """The visible top-level declarations of a file that hold one of the lines.

    A test cannot name a private declaration, a member of a type from outside the repository, or a line that belongs to no
    known declaration, so such a line stands for every visible declaration of its file.
    """
    code = partition._strip_code(text)
    rows = code.split("\n")
    found = list(TOP_LEVEL_DECL.finditer(code))
    starts = []
    for m in found:
        # Attributes and blank (or comment) lines above a declaration belong to it.
        start = code.count("\n", 0, m.start()) + 1
        while start > 1 and re.fullmatch(r"\s*(@.*)?", rows[start - 2]):
            start -= 1
        starts.append(start)
    names, whole = set(), False
    visible = {m[3] for m in found if m[3] in repo_names and not re.search(r"\b(private|fileprivate)\b", m[1])}
    for line in lines:
        at = [i for i, start in enumerate(starts) if start <= line]
        if at:
            name = found[at[-1]][3]
            whole |= name not in visible
            names.add(name)
        elif line <= len(rows) and not re.fullmatch(r"\s*((@\w+\s+)?import\b.*|#.*)?", rows[line - 1]):
            whole = True
    return visible if whole else names


# The state tables (docs/design-reference.md), the scene that shows each row of the Glance, and the scenes themselves.
STATE_TABLES = re.compile(r"^desktop/tests/shared/(states/[^/]+|glance-scenes)\.json$")
SCENES = "schema/app-cli/surfaces/scenes.json"
SCENE_DIRECTORY = SCENES.removesuffix(".json")
SCENE_FILE = re.compile(re.escape(SCENE_DIRECTORY) + r"/[^/]+\.json$")
SURFACE_FIGURES = {"desktop/tests/shared/surface-figures.json", "desktop/tests/shared/surface-figures.generated.json"}
# Native tests name a Glance row through the list of its scenes, not through its table.
NAMED_THROUGH = {"desktop/tests/shared/states/glance.json": "desktop/tests/shared/glance-scenes.json"}


def changed_rows(old: str, new: str) -> set[str]:
    """The rows of a state table, or the scenes of the scene file, that were added, removed or changed."""
    def rows(text: str) -> dict[str, dict]:
        data = json.loads(text) if text else []
        if isinstance(data, dict) and "name" in data:
            return {data["name"]: data}
        if not isinstance(data, (list, dict)):
            return {}
        listed = data if isinstance(data, list) else [s for group in data.values() if isinstance(group, list) for s in group]
        return {row.get("id") or row["name"]: row for row in listed}
    before, after = rows(old), rows(new)
    return {name for name in before.keys() | after.keys() if before.get(name) != after.get(name)}


def state_classes(suite: Suite, root: Path, tables: dict[str, tuple[str, str]]) -> dict[str, set[str]]:
    """Per changed row: the test classes that read its table, and those that name the row through a helper that does."""
    def readers(path: str) -> list[str]:
        # By the end of its path, or by the bare file name that a test appends to a folder.
        tail, name = "/".join(path.rsplit("/", 2)[-2:]), path.rsplit("/", 1)[-1]
        return [rel for rel, info in suite.files.items() if any(
            l == name or literal_matches(tail, l) or
            (path == SCENES and literal_matches(SCENE_DIRECTORY, l.rstrip("/")))
            for l in info["literals"])]
    found: dict[str, set[str]] = {}
    tests = suite.every_class()
    changes = [(SCENES if SCENE_FILE.fullmatch(path) else path, changed_rows(old, new))
               for path, (old, new) in tables.items()]
    scenes = {scene for path, rows in changes if path == SCENES for scene in rows}
    if scenes:  # a scene stands for the rows it shows, in each table that shows it
        for table in sorted((root / "desktop/tests/shared").rglob("*.json")):
            rel = str(table.relative_to(root))
            if STATE_TABLES.match(rel):
                shown = {r["id"] for r in json.loads(table.read_text())
                         if scenes & set(r["scene"] if isinstance(r.get("scene"), list) else [r.get("scene")])}
                changes += [(rel, shown), (SCENES, shown)]
    for path, rows in changes:
        files = readers(path)
        direct = {c for rel in files for c in suite.owners(rel)}
        helpers = {n for rel in files for n in suite.files[rel]["names"]} - tests
        through = readers(NAMED_THROUGH[path]) if path in NAMED_THROUGH else []
        for row in rows:
            named = {c for rel, info in suite.files.items() if (info["words"] & helpers or rel in through) and row in info["strings"] for c in suite.owners(rel)}
            found[row] = found.get(row, set()) | direct | named
    return found


def changed_unknown_class(old: str, new: str) -> bool:
    """Compare class headers, including multiline ones. Only direct XCTest declarations have a known kind."""
    def headers(text: str) -> list[str]:
        code = partition._strip_code(text)
        unknown = []
        for match in re.finditer(r"\bclass\b(?!\s+(?:func|var|subscript)\b)[^{};]*", code):
            if partition.CLASS_RE.fullmatch(match.group().strip()):
                continue
            start = code.rfind("\n", 0, match.start()) + 1
            unknown.append(" ".join(code[start:match.end()].split()))
        return unknown

    return headers(old) != headers(new)


def listing_requires_whole(root: Path, listing: Path) -> bool:
    """Swift can discover classes through inheritance, aliases and generated code."""
    pkg = partition.package(partition.load_manifest(), PACKAGE_KEY)
    prefix = pkg["testModule"] + "."
    ids = partition.listed_ids(listing.read_text(), pkg["testModule"])
    listed = {test[len(prefix):].split("/")[0] for test in ids if test.startswith(prefix)}
    unknown = listed - partition.source_classes(root, pkg).keys()
    if unknown:
        print(f"gui-selection: classes known only to Swift: {', '.join(sorted(unknown))}", file=sys.stderr)
    return bool(unknown)


def select_types(base: str, head: str, root: Path = ROOT, manifest: dict | None = None) -> tuple[str, list[str]]:
    """The GUI classes that name a type changed between two commits; `root` is a checkout of `head`."""
    def full(why: str) -> tuple[str, list[str]]:
        print(f"gui-selection: no selection could be made, whole share: {why}", file=sys.stderr)
        return "full", []

    changed = [p for p in git(root, "diff", "--no-renames", "--name-only", "-z", base, head).split("\0") if p]
    if not changed:
        return full("the diff names no changed file")
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F or 0xD800 <= ord(ch) <= 0xDFFF for p in changed for ch in p):
        return full("a changed path is not plain text")
    if GUI_HARNESS.intersection(changed):
        return "whole", []
    graph = package_graph(root)
    native_tests = {p for p in changed
                    if p.startswith("desktop/native/") and p.endswith(".swift") and is_other_test_dir(p)}
    swift = [p for p in changed if p.endswith(".swift") and (in_graph(p, graph) or p in native_tests)]
    suite = Suite(root, manifest or partition.load_manifest())
    tests = suite.every_class()
    before = set(git(root, "ls-tree", "-r", "-z", "--name-only", base, "--", *graph, *sorted(native_tests)).split("\0"))
    texts: dict[str, tuple[str, str]] = {}
    for path in swift:
        new = (root / path).read_text() if (root / path).is_file() else ""
        texts[path] = (git(root, "show", f"{base}:{path}") if path in before else "", new)
    # Compare declarations across the target, including both ends of a file move.
    previous = {name for path, info in suite.files.items() if path not in texts for name in info["classes"]}
    for path, (old, new) in texts.items():
        if path in native_tests and changed_unknown_class(old, new):
            print(f"gui-selection: changed class of unknown kind in {path}", file=sys.stderr)
            return "whole", []
        stem = Path(path).stem
        if path.startswith(suite.test_dir + "/"):
            previous.update(partition.CLASS_RE.findall(old))
            if stem in {"MainTeardown", "HostedRunnerTiming"} or stem.endswith(("TestHarness", "WindowObserver")):
                return "whole", []
        elif not is_other_test_dir(path) and WINDOW_INFRASTRUCTURE.fullmatch(stem):
            return "whole", []
    added = set(suite.gui) - previous
    if added:
        print(f"gui-selection: new GUI classes: {', '.join(sorted(added))}", file=sys.stderr)
        return "whole", []
    if len(swift) > MAX_CHANGED:
        return full(f"{len(swift)} changed Swift files, more than {MAX_CHANGED}")
    # Names declared here, the removed ones included; an extension of any other type is no type of the change.
    repo_names = {n for texts_ in texts.values() for text in texts_ for n in declarations(text)[0]}
    for directory in graph:
        for file in (root / directory).rglob("*.swift"):
            repo_names |= declarations(file.read_text())[0]
    names: set[str] = set()
    own: set[str] = set()
    for path in swift:
        own_target = path.startswith(suite.test_dir + "/")
        if is_other_test_dir(path) and not own_target or path.endswith("/main.swift"):
            continue  # no test of the app-integration target can name what these declare
        old_lines, new_lines = set(), set()
        diff = git(root, "diff", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--text", "-U0", base, head, "--", path)
        for hunk in HUNK.finditer(diff):
            a, an, b, bn = (int(x) if x else 1 for x in hunk.groups())
            old_lines |= set(range(a, a + an))
            new_lines |= set(range(b, b + bn))
        old, new = texts[path]
        if old != new and not old_lines | new_lines:
            return full(f"the changed lines of {path} cannot be read")
        touched = touched_names(old, old_lines, repo_names) | touched_names(new, new_lines, repo_names)
        if own_target and new:
            own |= suite.owners(path)
        # A test class, including a headless one, can supply a helper to GUI tests.
        names |= touched
        own |= touched & tests
        print(f"gui-selection: {path}: {', '.join(sorted(touched)) or 'no named type'}", file=sys.stderr)
    # SurfaceScenes loads the whole directory. Its callers can iterate over scenes without naming any row.
    if any(path == SCENES or path.startswith(SCENE_DIRECTORY + "/") for path in changed):
        names.add("SurfaceScenes")
    # The closest first, because the step has a time cap: the changed test classes, then a class that names a type few others name.
    if SURFACE_FIGURES.intersection(changed):
        own.add("SurfaceFiguresTests")
    gui = set(suite.gui)
    rank = {name: 0 for name in own & gui}
    groups = [suite.referencing({name}) & gui for name in names]
    tables = {}
    for path in changed:
        if STATE_TABLES.match(path) or path == SCENES or SCENE_FILE.fullmatch(path):
            old = git(root, "show", f"{base}:{path}") if git(root, "ls-tree", "--name-only", base, "--", path) else ""
            tables[path] = (old, (root / path).read_text() if (root / path).is_file() else "")
    try:
        rows = state_classes(suite, root, tables)
    except (ValueError, KeyError, AttributeError, TypeError) as error:
        return full(f"a state table cannot be read ({type(error).__name__})")
    for row, users in sorted(rows.items()):
        print(f"gui-selection: state row or scene {row}: {', '.join(sorted(users & gui)) or 'no GUI class'}", file=sys.stderr)
    for users in groups + [users & gui for users in rows.values()]:
        for name in users:
            rank[name] = min(rank.get(name, len(users)), len(users))
    print(f"gui-selection: {len(rank)} of {len(gui)} GUI classes name a changed type or state row", file=sys.stderr)
    return ("classes", sorted(rank, key=lambda name: (rank[name], name))) if rank else ("none", [])


def unstable_now(root: Path, ref: str, today: datetime.date) -> dict[str, dict]:
    """The classes that do not block a pull request today. Read from the trusted ref, never from the checkout under test, so a
    pull request cannot excuse its own failure. Without a readable, valid list no class is excused."""
    try:
        listed = partition.unstable_entries(json.loads(git(root, "show", f"{ref}:{partition.UNSTABLE_PATH}")))
    except (partition.PartitionError, ValueError) as error:
        print(f"gui-selection: no class is excused as unstable: {error}", file=sys.stderr)
        return {}
    return {name: rule for name, rule in listed.items() if today <= datetime.date.fromisoformat(rule["until"])}


def batches(only: str, unstable: dict[str, dict], size: int, root: Path = ROOT, manifest: dict | None = None) -> list[str]:
    """The classes to run, in the order of the selection, a few at a time: the time cap falls between or inside batches."""
    manifest = manifest or partition.load_manifest()
    pkg = partition.package(manifest, PACKAGE_KEY)
    if partition.parse_only(only) is None:
        order = sorted(name for name in partition.source_classes(root, pkg) if name not in pkg["headless"])
    else:
        order = [] if only == "none" else list(dict.fromkeys(only.split(",")))
    order = [name for name in order if name not in unstable]
    return [",".join(order[i:i + size]) for i in range(0, len(order), size)]


SUITE_END = re.compile(r"Test Suite '(\w+)' (?:passed|failed) at ")


def cut(only: str, log: str) -> tuple[list[str], str]:
    """A batch the time cap stopped: the classes it finished, and its log without the passed cases of the unfinished ones.
    A failed case stays in the log whatever its class, so the check of the finished classes is red for it."""
    ended = set(SUITE_END.findall(log))
    done = [name for name in only.split(",") if name in ended]
    lines = []
    for line in log.splitlines():
        case = partition.CASE_RE.search(line)
        if not case or case[2] in done or case[4] == "failed":
            lines.append(line)
    return done, "\n".join(lines) + "\n"


def tests_with(codes: list[str], name: str, flags: set[str]) -> set[str]:
    """The tests of the class, by name, when exactly these MODELPLAN_* build flags are set. codes: stripped sources."""
    line = lambda m: re.sub(r"\bMODELPLAN_\w+", lambda f: "true" if f[0] in flags else "false", m[1])
    found = set()
    for code in codes:
        code = partition._partition_code(re.sub(r"^([ \t]*#(?:if|elseif)\b.*)$", line, code, flags=re.M))
        bodies = partition._bodies(code, re.compile(r"\b(?:class|extension)\s+" + name + r"\b[^{;]*\{"))
        found |= {m[3] for body in bodies for m in partition.TEST_FUNC_RE.finditer(partition._top_level(body)) if partition._is_test(m)}
    return found


def class_codes(root: Path, pkg: dict, names: set[str]) -> dict[str, list[str]]:
    """The stripped sources that declare or extend each class: XCTest finds the tests of an extension in another file too."""
    found: dict[str, list[str]] = {name: [] for name in names}
    for file in sorted((root / pkg["testSources"]).rglob("*.swift")):
        text = file.read_text()
        here = names & set(re.findall(r"\b(?:class|extension)\s+(\w+)", text))
        if here:
            code = partition._strip_code(text)
            for name in here:
                found[name].append(code)
    return found


class LeftOut:
    """Why this job does not run a test, by the lists on the trusted ref and never by those of the checkout."""

    def __init__(self, root: Path, ref: str):
        self.pkg = partition.trusted_package(root, ref, PACKAGE_KEY)
        self.frozen = partition.trusted_frozen(root, ref)
        self.flags = partition.trusted_left_out(root, ref)["buildFlags"]

    def reasons(self, name: str, codes: list[str]) -> dict[str, str | None]:
        """Every test of the class with its reason; None: there is none, so the test has to run here."""
        flags = {f for code in codes for line in re.findall(r"^[ \t]*#(?:if|elseif)\b.*$", code, flags=re.M) for f in re.findall(r"\bMODELPLAN_\w+", line)}
        plain, with_all = tests_with(codes, name, set()), tests_with(codes, name, flags)
        single = {f: tests_with(codes, name, {f}) for f in sorted(flags)}
        found: dict[str, str | None] = {}
        for test in sorted(plain.union(with_all, *single.values())):
            if name in self.pkg.get("ownerGui", []):
                found[test] = self.pkg.get("ownerGuiReasons", {}).get(name)
            elif f"{PACKAGE_KEY}:{name}" in self.frozen.get("nativeGuiClasses", []) or f"{PACKAGE_KEY}:{name}/{test}" in self.frozen.get("nativeGuiCases", {}):
                found[test] = "Rocket report"
            elif any(re.search(p, f"{self.pkg.get('testModule')}.{name}/{test}") for p in self.pkg.get("preexistingSkip", [])):
                found[test] = "preexistingSkip"
            elif test in plain:
                found[test] = None
            else:
                needed = [f for f, tests in single.items() if test in tests] or sorted(flags)
                found[test] = "build flag " + ", ".join(needed) if all(f in self.flags for f in needed) else None
        return found


def report(only: str, log: str, root: Path = ROOT, manifest: dict | None = None, *, late: list[str] = (), unstable: dict | None = None,
           ref: str = partition.DEFAULT_FROZEN_REF) -> tuple[str, list[str]]:
    """The line, and the refused classes and tests. late: the classes the time cap left out; unstable: the excused classes of unstable_now."""
    manifest = manifest or partition.load_manifest()
    pkg = partition.package(manifest, PACKAGE_KEY)
    files = partition.source_classes(root, pkg)
    gui = {name for name in files if name not in pkg["headless"]}
    required = only == "whole"
    chosen = partition.parse_only("full" if required else only)
    asked = gui if chosen is None else gui & set(chosen)
    excused = {name: rule for name, rule in (unstable or {}).items() if name in asked}
    late = [name for name in late if name in asked]
    cases = partition.CASE_RE.findall(log)
    ran = {name for module, name, _, status in cases if module == pkg["testModule"] and status != "skipped"} & gui - set(late)
    line = f"GUI classes: {len(ran)} ran, {len(gui) - len(ran)} left out"
    if required:
        line += "; whole hosted share required by #4477"
    elif chosen is None:
        line += "; no selection could be made, so the whole hosted share was asked for"
    elif not chosen:
        line += "; none names a changed type or state row"
    if late:
        outcome = "block the job" if required else "stay in the train"
        line += f"; {len(late)} did not fit into the time cap and {outcome}: {', '.join(late)}"
    if excused:
        line += "; unstable on hosted Macs, not run here: " + ", ".join(f"{n} (#{r['issue']}, until {r['until']})" for n, r in sorted(excused.items()))
    # Test by test, because a class that ran can still lack one. A skipped test did run for this purpose: it is judged by the
    # list of skips (native_test_partition.py verify).
    executed = {}
    for module, name, test, _ in cases:
        if module == pkg["testModule"]:
            executed.setdefault(name, set()).add(test)
    judged = asked - set(late) - set(excused)
    codes, lists = class_codes(root, pkg, judged), LeftOut(root, ref)
    owed, refused = {}, []
    for name in sorted(judged):
        done = executed.get(name, set())
        if done and name not in ran:
            owed.setdefault("its tests skipped", []).append(name)
        missing = {test: why for test, why in lists.reasons(name, codes[name]).items() if test not in done}
        whole = not done and len(set(missing.values())) == 1
        for test, why in missing.items():
            entry = name if whole else f"{name}/{test}"
            held = refused if why is None else owed.setdefault(why, [])
            if entry not in held:
                held.append(entry)
    if owed:
        line += f"; {sum(map(len, owed.values()))} asked for but not run here: " + "; ".join(
            f"{', '.join(names[:5])}{f' and {len(names) - 5} more' if len(names) > 5 else ''} ({why})" for why, names in sorted(owed.items()))
        for why, names in sorted(owed.items()):
            print(f"gui-selection: not run here ({why}): {', '.join(names)}", file=sys.stderr)
    if refused:
        line += f"; REFUSED, left out although the change names their subject: {', '.join(refused)}"
    return line, refused


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    s = sub.add_parser("select")
    s.add_argument("--changed", required=True, type=Path, help="changed paths, NUL-separated with --nul, else one per line")
    s.add_argument("--nul", action="store_true", help="the --changed file is `git diff --name-only -z` output")
    s.add_argument("--root", type=Path, default=ROOT)
    t = sub.add_parser("types")
    t.add_argument("--base", required=True)
    t.add_argument("--head", required=True)
    listing = sub.add_parser("check-list")
    listing.add_argument("--list", required=True, type=Path)
    listing.add_argument("--only", required=True)
    r = sub.add_parser("report")
    r.add_argument("--only", required=True)
    r.add_argument("--log", required=True, type=Path)
    r.add_argument("--late", type=Path, help="a file with the classes the time cap left out, one per line")
    b = sub.add_parser("batches")
    b.add_argument("--only", required=True)
    b.add_argument("--size", type=int, default=20)
    c = sub.add_parser("cut")
    c.add_argument("--only", required=True)
    c.add_argument("--log", required=True, type=Path, help="rewritten in place")
    for p in (t, r, b, c, listing):
        p.add_argument("--root", type=Path, default=ROOT)
        p.add_argument("--unstable-ref", default=partition.DEFAULT_FROZEN_REF, help="git ref to read gui-unstable.json, gui-left-out.json and the owner's list from, never the checkout")
    ns = parser.parse_args(argv)
    if ns.command == "check-list":
        print("whole" if listing_requires_whole(ns.root.resolve(), ns.list) else ns.only)
        return 0
    if ns.command == "cut":
        log = ns.log.read_text(errors="replace")
        # The trimmed log goes to verify, which cannot see skips in unfinished classes.
        skips = partition.trusted_left_out(ns.root.resolve(), ns.unstable_ref)["skips"]
        refused = [f"{module}.{name}/{test}" for module, name, test, status in partition.CASE_RE.findall(log)
                   if status == "skipped" and f"{name}/{test}" not in skips]
        for test_id in refused:
            print(f"gui-selection: skipped without permission on main: {test_id}", file=sys.stderr)
        done, kept = cut(ns.only, log)
        ns.log.write_text(kept)
        print(",".join(done) or "none")
        return 1 if refused else 0
    if ns.command in ("report", "batches"):
        root = ns.root.resolve()
        whole = ns.only == "whole"
        unstable = {} if whole else unstable_now(root, ns.unstable_ref, datetime.datetime.now(datetime.timezone.utc).date())
        if ns.command == "batches":
            # Keep the hosted partition's complete Swift listing for both plan and verify.
            print("full" if whole else "\n".join(batches(ns.only, unstable, ns.size, root)))
            return 0
        text = ns.log.read_text(errors="replace") if ns.log.is_file() else ""
        late = ns.late.read_text().split() if ns.late and ns.late.is_file() else []
        line, refused = report(ns.only, text, root, late=late, unstable=unstable, ref=ns.unstable_ref)
        print(line)
        for name in refused:
            print(f"gui-selection: {name} did not run and main gives no reason for it ({partition.LEFT_OUT_PATH}, ownerGuiReasons)", file=sys.stderr)
        return 3 if refused else 0
    if ns.command == "types":
        try:
            mode, classes = select_types(ns.base, ns.head, ns.root.resolve())
        except (partition.PartitionError, OSError, UnicodeError) as error:
            print(f"gui-selection: no selection could be made, whole share: {error}", file=sys.stderr)
            mode, classes = "full", []
        print(render(mode, classes))
        return 0
    try:
        if ns.nul:
            raw = ns.changed.read_bytes().decode("utf-8", "surrogateescape")
            listed = [p for p in raw.split("\0") if p]
        else:
            listed = ns.changed.read_text().splitlines()
        mode, classes = select(listed, ns.root.resolve())
    except partition.PartitionError as error:
        print(f"gui-selection: full suite: {error}", file=sys.stderr)
        mode, classes = "full", []
    print(render(mode, classes))
    return 0


if __name__ == "__main__":
    sys.exit(main())
