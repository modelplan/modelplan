#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Walk a packaged test app on a disposable hosted Mac and write screenshots plus a manifest.

Contract: WALKTHROUGH.md. Synthetic only: a fresh HOME holds invented readings, so no reader
touches an account. The tool posts real input, so it refuses to run outside a GitHub-hosted
runner; the owner's Macs keep the booked sequence in SKILL.md.
"""
import argparse
import datetime
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import zlib

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tools/distribution"))
import check_cli_pin_consistency as cli_pin
import acceptance_seed
import dogfood_seed
from silhouette_gaps import check_window, plate_luma, read_pixels

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bin"))
import guardian
import process_scan

APP_EXECUTABLE = "ModelPlan"
# D57: a ref from before the rename packages "ModelPlan Community.app" with this executable; the walkthrough
# still launches it, so older test builds stay walkable.
APP_EXECUTABLES = (APP_EXECUTABLE, "ModelPlanCommunity")
DISPLAY_CANDIDATES = ((1920, 1200), (1920, 1080), (1680, 1050), (1600, 1200), (1440, 900), (1280, 1024))
PARK = (0.42, 0.62)  # A screen fraction clear of the widget's edges, the menu bar and the Dock.
TREE_TIMEOUT = 30  # The helper budgets a tree read at 20 s itself; this only catches a hung helper.
WINDOW_ONLY_CHECKS = {"newWindow", "noNewWindow", "windowClosed", "noGaps", "finish"}
# What a page body shows as rows or text in the accessibility tree.
BODY_CONTENT_ROLES = {"AXStaticText", "AXHeading", "AXRow", "AXCell", "AXColumn", "AXLink", "AXButton", "AXCheckBox", "AXTextField"}
WIDGET_KEY = "ax:dock.ignition"
WIDGET_WINDOW = "window-of:" + WIDGET_KEY
WIDGET_TILES = "ax^:dock.subscription."
CARD_NAME = "ax:dock.card.text.name"
DECK_WINDOW = "window:ModelPlan"
SURFACE_TITLES = {
    "settings-window": ("ModelPlan Settings", "Settings", "设置"),
    "subscriptions-window": ("ModelPlan Subscriptions", "Subscriptions", "订阅"),
    "first-run-window": ("Set up ModelPlan", "开始使用 ModelPlan"),
}
# The plate between the first-run page's glass and its footer line: a click there presses nothing and allows nothing.
FIRST_RUN_PLATE = [0.5, 0.902]
MIN_COLOURS = 24  # Coarse 12-bit colours: a blank, black or single-tone render has far fewer.
MAX_DOMINANT = 0.97
# An empty state's own text, measured on its own area: its antialiased glyphs give far more tones than a blank screen
# (recorded on the black desktop: 18 colours, 0.65 dominant; an unpainted area has one).
MIN_TEXT_COLOURS = 8
QUIT_SECONDS = 15
HINT_SECONDS = 15
FRESH_SECONDS = 120  # How long a fresh profile gets to fetch public data by itself.


class WalkthroughError(Exception):
    """A step could not do what it says. The message is the manifest's reason."""


class WalkthroughSkip(Exception):
    """A step that this host cannot walk, such as a display mode it does not offer. Not a failure."""


# Targets: pure functions over the helper's accessibility tree, so they run in tests on any host.

def walk(node, window=None):
    if not isinstance(node, dict):
        return
    yield node, window
    for child in node.get("children") or []:
        yield from walk(child, window)


def nodes(tree):
    for window in tree.get("windows") or []:
        yield from walk(window, window)
    yield from walk(tree.get("extras"), None)


def matcher(target):
    if isinstance(target, list):
        alternatives = [matcher(item) for item in target]
        return lambda node: any(test(node) for test in alternatives)
    kind, _, value = target.partition(":")
    tests = {
        "ax": lambda n: n.get("id") == value,
        "ax^": lambda n: str(n.get("id", "")).startswith(value),
        "label": lambda n: value in (n.get("label"), n.get("title")),
        "label^": lambda n: any(str(n.get(k) or "").startswith(value) for k in ("label", "title")),
        "label~": lambda n: any(value in str(n.get(k) or "") for k in ("label", "title")),
        "title^": lambda n: str(n.get("title", "")).startswith(value),
        "value": lambda n: n.get("value") == value,
        "value~": lambda n: value in str(n.get("value") or ""),
        "dom^": lambda n: str(n.get("dom", "")).startswith(value),
        "role": lambda n: n.get("role") == value,
        "subrole": lambda n: n.get("subrole") == value,
    }
    if kind not in tests:
        raise WalkthroughError("unknown target " + target)
    return tests[kind]


def visible(node):
    frame = node.get("frame")
    return bool(frame) and frame[2] > 0 and frame[3] > 0


def resolve_all(tree, target):
    if isinstance(target, dict):
        test = matcher(target["match"])
        return [node for parent in resolve_all(tree, target["within"]) for node, _ in walk(parent) if test(node)]
    if target == "status-item":
        bar = (tree.get("extras") or {}).get("children") or []
        return [bar[0]] if bar else []
    if target in SURFACE_TITLES:
        windows = [window for window in tree.get("windows", []) if window.get("role") == "AXWindow"]
        # The system title is the selected page, even on reopening. The sidebar identifies Settings.
        def has_sidebar(window):
            return any(node.get("id") == "section-general" for node, _ in walk(window))
        if target == "settings-window":
            return [window for window in windows if window.get("title") in SURFACE_TITLES[target] or has_sidebar(window)]
        return [window for window in windows if window.get("title") in SURFACE_TITLES[target] and not has_sidebar(window)]
    if target.startswith("window-of:"):
        test = matcher(target[len("window-of:"):])
        found = []
        for node, window in nodes(tree):
            if window is not None and test(node) and window not in found:
                found.append(window)
        return found
    if target.startswith("window:"):
        title = target[len("window:"):]
        return [window for window in tree.get("windows", [])
                if window.get("role") == "AXWindow" and window.get("title") == title]
    test = matcher(target)
    return [node for node, _ in nodes(tree) if test(node)]


def resolve(tree, target):
    """The first on-screen match. Closed menu items report an empty frame, so they do not count."""
    for node in resolve_all(tree, target):
        if visible(node):
            return node
    return None


def centre(frame):
    return frame[0] + frame[2] / 2, frame[1] + frame[3] / 2


def inside(frame, bounds, slack=1):
    return (frame[0] >= bounds[0] - slack and frame[1] >= bounds[1] - slack
            and frame[0] + frame[2] <= bounds[0] + bounds[2] + slack and frame[1] + frame[3] <= bounds[1] + bounds[3] + slack)


def visible_area(facts):
    """The main screen's visible area in top-left coordinates, as accessibility frames use.

    The helper reports AppKit frames, which count from the bottom: menu bar above, Dock below.
    """
    screen = facts["screens"][0]
    height = screen["frame"][3]
    x, y, w, h = screen["visible"]
    return [x, height - y - h, w, h]


def tile_order(tree):
    """The order the tiles are read, including when the widget is horizontal."""
    tiles = [node for node in resolve_all(tree, WIDGET_TILES) if visible(node)]
    return sorted(tiles, key=lambda node: (round(node["frame"][1]), round(node["frame"][0])))


def check_tile_figures(tree, path, bounds, measures):
    """Check each quota figure in the window capture, using AX points and the PNG's actual scale."""
    tiles = [tile for tile in tile_order(tree) if any(
        re.search(r"[0-9]\s*[%％]", str(tile.get(key, ""))) for key in ("value", "help", "label"))]
    if not tiles:
        raise WalkthroughError("no seeded quota readings on the widget")
    width, height, bpp, rows = read_pixels(path)
    wx, wy, ww, wh = bounds
    sx, sy = width / ww, height / wh
    # TEWidgetTileLayout.readoutRect in points, small, medium and large. The top third can
    # overlap the mark or a caption. The lamp and the bar lie outside the rectangle.
    readouts = {48: (5, 19, 41, 16), 56: (6, 22, 48, 19), 64: (7, 25, 55, 22)}
    # The width of TEWidgetTileLayout.badge and the size of the unit, in points.
    marks = {48: (8, 9), 56: (10, 11), 64: (10, 12)}
    missing = []
    for tile in tiles:
        x, y, side, _ = tile["frame"]
        if round(side) not in readouts:
            raise WalkthroughError("unexpected widget tile size: %s" % side)
        dx, dy, w, h = readouts[round(side)]
        badge, unit = marks[round(side)]
        left = round((x - wx + dx) * sx)
        right = round((x - wx + dx + w) * sx)
        top = round((y - wy + dy + h / 3) * sy)
        bottom = round((y - wy + dy + h) * sy)
        if not (0 <= left < right <= width and 0 <= top < bottom <= height):
            raise WalkthroughError("widget readout outside the window capture")
        # Measure contrast against the local plate. Ignore transparent pixels and isolated highlights.
        def levels_of(row):
            return [sum(row[i:i + 3]) / 3 if bpp == 3 or row[i + 3] >= 128 else None
                    for i in range(left * bpp, right * bpp, bpp)]
        pixels = [levels_of(row) for row in rows[top:bottom]]
        levels = sorted(level for line in pixels for level in line if level is not None)
        plate = levels[len(levels) // 2] if levels else 0

        def bright(level):
            return level is not None and level >= plate + 60
        # The warning badge is a light plate that reaches below the baseline, where no figure does (TEQuotaInk.badge).
        # A run as wide as the plate in the first pixel row under the baseline marks its columns, which are not counted.
        under = [bright(level) for level in levels_of(rows[bottom])] + [False] if bottom < height else []
        plated, start = set(), None
        for column, lit in enumerate(under):
            if lit and start is None:
                start = column
            elif not lit and start is not None:
                if column - start >= (badge - 2) * sx:
                    plated.update(range(start - round(sx), column + round(sx)))
                start = None
        columns = [[i for i, level in enumerate(line) if bright(level) and i not in plated] for line in pixels]
        area = sum(map(len, columns)) / (sx * sy)
        span = sum(bool(line) for line in columns) / sy
        # A figure starts at the left edge of the readout, where a unit that stayed in its place does not.
        # Its ink also reaches further than a unit that moved left would.
        start = min((line[0] for line in columns if line), default=right - left) / sx
        reach = max((line[-1] + 1 for line in columns if line), default=0) / sx
        measures[tile["id"]] = round(area, 1)
        if area < 12 or span < 5 or start > 4 or reach <= unit + 4:
            missing.append(tile["id"])
    if missing:
        raise WalkthroughError("no visible figure on " + ", ".join(missing))


def names_tile(name, label):
    """Whether a card's name is the tile's name. The medium widget's tile says the engine's whole sentence (#3138):
    "Codex, 5-hour quota 15% left, runs out in 30m". Its name is the part before the first separator that follows it,
    so "Unknown plan" does not pass for "Unknown plan · 2, 5-hour quota used up"."""
    return bool(name) and bool(label) and (label == name or label.startswith((name + ", ", name + "，")))


def tile_reading(node):
    """The number a tile reports: its value, or the sentence that it says instead (#3138): "Codex, weekly quota 41% left,
    resets in 2d 18h". An unreadable tile has the number in neither."""
    return str(node.get("value") or node.get("label") or "")


def reading_percents(reading):
    """The percentages of a tile_reading. The English sentence of an empty window has none and says "used up"."""
    return re.findall(r"\d+%", reading) or (["0%"] if "used up" in reading else [])


# What the Deck prints on its model keys and beside the knob (effortMark in the cockpit's dot.ts).
EFFORT_MARKS = {"low": "L", "medium": "M", "high": "H", "xhigh": "XH", "max": "MAX"}


def model_words(text):
    """The words of a model name in any of its forms: "gpt-6.2-sol", "GPT-6.2 Sol" and "Sol 6.2" are one model."""
    return sorted(set(re.split(r"[\s-]+", text.strip().lower())) - {"gpt"})


def published_models(result):
    """The models of `modelplan publication --json --offline`: the public data this run synced and the app shows."""
    try:
        return json.loads(result.stdout)["models"] if result.returncode == 0 else []
    except (ValueError, KeyError, TypeError):
        return []


def published_model(models, session):
    """The published model of a seeded session, when the publication has its effort and another one to turn to."""
    for model in models:
        ids = {model["id"]}.union(*(model.get("harnessIds") or {}).values())
        if session["model"] in ids or model_words(model["name"]) == model_words(session["model"]):
            efforts = {e["effort"] for e in model.get("efforts") or []}
            return model if session.get("effort", "medium") in efforts and len(efforts) > 1 else None
    return None


# The one place the product takes Glance's size from (its Swift tests hold the approved numbers).
GLANCE_GEOMETRY = Path(__file__).resolve().parents[2] / "ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEGlanceGeometry.swift"


def glance_size(source=None):
    """TEGlanceGeometry.size as [width, height], read from the source the app is built from."""
    text = GLANCE_GEOMETRY.read_text(encoding="utf-8") if source is None else source
    found = re.findall(r"^\s*static let size = CGSize\(width: (\d+), height: (\d+)\)\s*$", text, re.M)
    if len(found) != 1:
        raise WalkthroughError("TEGlanceGeometry.swift states its size %d times, expected once" % len(found))
    return [int(n) for n in found[0]]


def window_ids(windows):
    return {w["id"] for w in windows if w.get("onScreen")}


def redact_sample(text, binary, limit=15):
    """Top frames of our own binary from `sample` output: symbol and image only, no paths, offsets or headers."""
    frames = []
    for line in text.splitlines():
        found = re.search(r"([^\s(][^(]*?)\s+\(in ([^)]+)\)", line)
        if not found:
            continue
        symbol, image = re.sub(r"^[\s+!:|]*(\d+\s+)?", "", found.group(1)).strip(), os.path.basename(found.group(2))
        if image.lower() == binary.lower() and symbol not in frames:
            frames.append(symbol[:120])
        if len(frames) >= limit:
            break
    return frames


class HelperTimeout(WalkthroughError):
    """The helper did not answer within its time limit."""


class LaunchServicesProcess:
    """open -W waits for the app. Only the app's registered identity may receive a signal."""

    def __init__(self, launcher, identity):
        self.launcher = launcher
        self.identity = identity
        self.pid = identity["pid"]

    def poll(self):
        return self.launcher.poll()

    def wait(self):
        return self.launcher.wait()

    def send(self, sig):
        if guardian.cleanup.matches(guardian.identity(self.pid), self.identity):
            try:
                os.kill(self.pid, sig)
            except ProcessLookupError:
                pass

    def terminate(self):
        self.send(signal.SIGTERM)

    def kill(self):
        self.send(signal.SIGKILL)


class Host:
    """The real Mac. Tests replace it."""

    def __init__(self, helper):
        self.helper_path = helper

    def helper(self, *arguments):
        limit = TREE_TIMEOUT if arguments[0] == "tree" else 60
        try:
            result = subprocess.run([self.helper_path, *map(str, arguments)], capture_output=True, text=True, timeout=limit)
        except subprocess.TimeoutExpired:
            raise HelperTimeout("helper %s timed out after %ss" % (arguments[0], limit))
        if result.returncode != 0:
            raise WalkthroughError("helper %s failed: %s" % (arguments[0], result.stderr.strip()[:200]))
        return json.loads(result.stdout)

    def capture(self, path, rect=None):
        command = ["screencapture", "-x"]
        if rect is not None:
            command.append("-R%d,%d,%d,%d" % tuple(round(v) for v in rect))
        subprocess.run(command + [str(path)], check=True, timeout=30)

    def capture_window(self, path, window_id):
        """One window by its CGWindow number, without its shadow (-o). The PNG keeps the window's alpha, so a clear
        window shows as transparent and an opaque backing does not; the visual comparison lane reads this."""
        subprocess.run(["screencapture", "-x", "-o", "-l%d" % window_id, str(path)], check=True, timeout=30)

    def sample(self, pid, path):
        """`sample <pid> 3` into `path`; best effort, returns whether a file was written."""
        try:
            subprocess.run(["sample", str(pid), "3", "-file", str(path)], capture_output=True, timeout=30)
        except (subprocess.SubprocessError, OSError):
            return False
        return Path(path).exists()

    def process_table(self):
        """Executable names only. The caller keeps just the first launch and its descendants."""
        result = subprocess.run(["ps", "-A", "-ww", "-o", "pid=,ppid=,state=,comm="],
                                capture_output=True, text=True, timeout=2, check=True)
        processes = {}
        for line in result.stdout.splitlines():
            pid, parent, state, command = line.split(None, 3)
            if not state.startswith("Z"):
                processes[int(pid)] = (int(parent), os.path.basename(command))
        return processes

    def web_content_pids(self, parent):
        """WebContent processes that are children of `parent` (the app under test). Nothing else is ever sampled:
        a process that cannot be attributed to the app by parent PID is left out."""
        try:
            found = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,comm="], capture_output=True, text=True, timeout=10)
        except (subprocess.SubprocessError, OSError):
            return []
        pids = []
        for line in found.stdout.splitlines():
            fields = line.split(None, 2)
            if len(fields) == 3 and fields[0].isdigit() and fields[1] == str(parent) and "WebContent" in fields[2]:
                pids.append(int(fields[0]))
        return pids

    def run(self, command, env, stdin=None, timeout=120):
        return subprocess.run(command, env=env, input=stdin, capture_output=True, text=True, timeout=timeout)

    def launch(self, command, env, log):
        return subprocess.Popen(command, env=env, stdout=log, stderr=log)

    def launch_services(self, app, exe, args, env, log, deadline):
        """Find the newly opened executable within the existing first-window budget."""
        scope = process_scan.scope_for(executable=exe)
        existing = process_scan.scan(scope, guardian.identity)
        output = Path(log.name)
        stderr = output.with_suffix(".stderr.log")
        stderr.touch()
        command = ["/usr/bin/open", "-n", "-W"]
        for key, value in env.items():
            command.extend(["--env", f"{key}={value}"])
        command.extend(["--stdout", str(output), "--stderr", str(stderr), str(app)])
        if args:
            command.extend(["--args", *args])
        with output.with_name("open.log").open("a", encoding="utf-8") as diagnostics:
            launcher = self.launch(command, env, diagnostics)
            print(f"{output.name} open pid={launcher.pid} executable={Path(exe).name}", file=diagnostics, flush=True)
            found = []
            while self.now() < deadline:
                status = launcher.poll()
                if status is not None:
                    raise WalkthroughError(f"open exited ({status}) before the app appeared")
                found = [item for item in process_scan.scan(scope, guardian.identity) if item not in existing]
                if len(found) == 1:
                    return LaunchServicesProcess(launcher, found[0])
                if len(found) > 1:
                    break
                self.sleep(0.25)
            # Only the waiting helper is ours to stop without an unambiguous app identity.
            launcher.terminate()
            launcher.wait()
            if len(found) > 1:
                raise WalkthroughError("ambiguous new Launch Services app")
            raise WalkthroughError("Launch Services app did not appear within the launch deadline")

    def environment_matches(self, pid, env):
        """Compare only the supplied synthetic keys. Never persist the process listing."""
        try:
            result = self.run(["/bin/ps", "eww", "-p", str(pid), "-o", "command="], env, timeout=2)
        except (OSError, subprocess.SubprocessError):
            return None
        if result.returncode or not result.stdout:
            return None
        listing = " " + result.stdout.strip() + " "
        return {key: f" {key}={value} " in listing for key, value in env.items()}

    def cover(self, frame):
        """Start another application with one ordinary window at `frame`; it runs until `stop_stream`."""
        return subprocess.Popen([self.helper_path, "cover", *map(str, frame)], stdout=subprocess.DEVNULL)

    @staticmethod
    def sleep(seconds):
        time.sleep(seconds)

    @staticmethod
    def now():
        return time.time()


class Walkthrough:
    def __init__(self, host, app, out, steps, seed, screen):
        self.host, self.app, self.out = host, Path(app), Path(out)
        self.steps, self.seed, self.screen = steps, seed, screen
        self.pid = None
        self.first_start = {}
        self.remembered = None
        self.window_baseline = set()
        self.results, self.statuses = [], {}
        # D681: ids of steps whose failure is reported, not counted (steps.json "reportOnly"; a step blocked only by such steps joins them).
        self.report_only = {step["id"] for step in steps if step.get("reportOnly")}
        self.after_step = {}  # step id -> callable run once that step has been walked
        self.launch_args = ()  # e.g. -AppleLanguages (zh-Hans) for a zh-Hans walk
        self.finish = None
        self.home = None
        self.crops = {}
        self.measures = {}
        self.expected_card = None
        self.knob_model = None
        self.published = []  # the models of the run's own publication
        self.hover_tree = None
        self.facts = None
        self.ax_events = []  # slow-read events of the step being walked
        self.ax_event_count = 0
        self.targets = {}  # the seed's target replacements for the walk's language (dogfood_seed.targets_for)

    def sample_slow_read(self, why):
        """The helper timed out or returned a truncated tree: sample the app and its WebContent process(es).
        Raw samples hold host paths and headers, so they stay in a local temp dir outside the uploaded output folder
        and are deleted here; the result gets only a redacted summary of the app's own top frames."""
        self.ax_event_count += 1
        event = {"event": why, "sampled": 0, "topFrames": []}
        folder = None
        try:
            folder = Path(tempfile.mkdtemp(prefix="ax-sample-"))
            if folder.resolve().is_relative_to(self.out.resolve()):
                raise RuntimeError("sample dir would be uploaded")
            targets = [("app", self.pid)] + [("webcontent", p) for p in self.host.web_content_pids(self.pid)]
            for kind, pid in targets:
                path = folder / ("%s-%s.txt" % (kind, pid))
                if self.host.sample(pid, path):
                    event["sampled"] += 1
                    if kind == "app":
                        event["topFrames"] = redact_sample(path.read_text(errors="replace"), self.app.stem)
        except Exception as error:  # Evidence is best effort; it never fails the walk.
            event["error"] = type(error).__name__
        finally:
            if folder is not None:
                shutil.rmtree(folder, ignore_errors=True)
        self.ax_events.append(event)

    def full_tree(self):
        """A tree that proves things: absence, collapse and visibility are never concluded from an incomplete one."""
        tree = self.tree()
        if tree.get("truncated"):
            raise WalkthroughError("incomplete tree proves nothing")
        return tree

    def tree(self):
        try:
            tree = self.host.helper("tree", self.pid)
        except HelperTimeout as error:
            self.sample_slow_read(str(error))
            return {"windows": [], "extras": [], "truncated": True}
        if tree.get("truncated"):
            self.sample_slow_read("tree truncated at the time budget")
        return tree

    def windows(self):
        return self.host.helper("windows", self.pid)

    def is_absent(self, target, tree=None):
        """True only when a complete tree lacks the target. A truncated or timed-out tree never proves absence."""
        tree = self.tree() if tree is None else tree
        return not tree.get("truncated") and resolve(tree, target) is None

    def prove_absent(self, target, tree=None):
        tree = self.tree() if tree is None else tree
        if tree.get("truncated"):
            raise WalkthroughError("cannot prove absent on an incomplete tree: %s" % target)
        if resolve(tree, target) is not None:
            raise WalkthroughError("still on screen: %s" % target)

    def localized(self, target):
        """A target the harness names itself (not one from steps.json, which select_steps already retargets) in the
        walk's language: the zh-Hans app has no 'Porthole shutter' or 'Quit ModelPlan'."""
        return self.targets.get(target, target)

    def need(self, target):
        node = resolve(self.tree(), target)
        if node is None:
            raise WalkthroughError("target not on screen: %s" % target)
        return node

    def point(self, fraction):
        return self.screen[0] * fraction[0], self.screen[1] * fraction[1]

    def await_target(self, target, timeout):
        return self.await_observation(target, timeout)[1]

    def await_observation(self, target, timeout, complete=False):
        deadline = self.host.now() + timeout
        while True:
            tree = self.tree()
            node = resolve(tree, target)
            if node is not None and (not complete or not tree.get("truncated")):
                return tree, node
            if self.host.now() >= deadline:
                raise WalkthroughError("timed out waiting for %s" % target)
            self.host.sleep(0.5)

    # Operations named in steps.json.

    def op_await(self, action):
        started = self.host.now()
        self.await_target(action["target"], action.get("timeout", 15))
        if action.get("timed"):
            self.measures["secondsTo:%s" % action["target"]] = round(self.host.now() - started, 2)

    def op_awaitAbsent(self, action):
        """Wait until a target has left the screen, such as a closed window."""
        deadline = self.host.now() + action.get("timeout", 15)
        while not self.is_absent(action["target"]):
            if self.host.now() >= deadline:
                raise WalkthroughError("still on screen after %ss: %s" % (action.get("timeout", 15), action["target"]))
            self.host.sleep(0.5)

    def op_awaitStable(self, action):
        """Wait until every match of a target keeps the same title and frame for "quiet" seconds. A data refresh
        (a seeded reading going stale) rebuilds the fader bank and would clear a view opened meanwhile."""
        quiet, deadline = action.get("quiet", 3), self.host.now() + action.get("timeout", 30)
        last, since = None, self.host.now()
        while True:
            now = self.host.now()
            seen = [(n.get("title"), n.get("label"), n.get("value"), tuple(n.get("frame") or ()))
                    for n in resolve_all(self.tree(), action["target"])]
            if seen != last:
                last, since = seen, now
            elif now - since >= quiet:
                return
            if now >= deadline:
                raise WalkthroughError("not stable after %ss: %s" % (action.get("timeout", 30), action["target"]))
            self.host.sleep(0.5)

    def op_when(self, action):
        """Run nested actions only when a target is on screen ("present"), is not ("absent"), or shows a value
        ("equals": {"target", "value"}), so one walk fits a build with the flow and a build without it (such as
        a widget that starts collapsed)."""
        if "equals" in action:
            node = resolve(self.full_tree(), action["equals"]["target"])
            hit = node is not None and str(node.get("value")) == action["equals"]["value"]
        else:
            target = action.get("present") or action.get("absent")
            tree = self.full_tree()
            hit = (resolve(tree, target) is not None) == ("present" in action)
        if hit:
            for nested in action["then"]:
                getattr(self, "op_" + nested["op"])(nested)

    def op_wait(self, action):
        self.host.sleep(action["seconds"])

    def op_brightDesktop(self, _):
        """Best effort: a light desktop picture, so a see-through pixel in a screenshot is as visible as the owner's.
        The black CI desktop hid the closed-shutter hairline (the noGaps check reads the window's alpha instead)."""
        picture = self.out / "bright-desktop.png"
        width, height = 16, 16
        row = b"\x00" + b"\xee\xee\xe6" * width
        def chunk(kind, body):
            return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)
        picture.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
                            + chunk(b"IDAT", zlib.compress(row * height)) + chunk(b"IEND", b""))
        script = 'tell application "System Events" to tell every desktop to set picture to POSIX file "%s"' % picture
        try:
            done = subprocess.run(["osascript", "-e", script], capture_output=True, timeout=20)
            self.measures["brightDesktop"] = done.returncode == 0
        except (OSError, subprocess.SubprocessError):
            self.measures["brightDesktop"] = False

    def op_freshenSessions(self, action):
        """Write completed turns that start after the app's actual recording boundary, then renew the Codex reading."""
        ledger = self.home / "Library/Caches/modelplan/observed/perf.json"
        deadline = self.host.now() + 60
        while True:
            try:
                since = json.loads(ledger.read_text(encoding="utf-8"))["since"]
                recording_started = datetime.datetime.fromisoformat(since.replace("Z", "+00:00"))
                break
            except FileNotFoundError:
                if self.host.now() >= deadline:
                    raise WalkthroughError("recording ledger did not start before the live-session rewrite")
                self.host.sleep(0.5)
        self.measures["recordingSince"] = since
        ready = recording_started.timestamp() + dogfood_seed.freshen_ready_after(self.seed)
        now = self.host.now()
        if ready > now:
            self.host.sleep(ready - now)
        now = datetime.datetime.fromtimestamp(self.host.now(), datetime.timezone.utc)
        rollouts = dogfood_seed.freshen_sessions(self.home, self.seed, now)
        self.measures["liveSessions"] = len(rollouts)
        effort = action["effort"]
        completed = {}
        for s in dogfood_seed.freshened_seed(self.seed)["sessions"]:
            if s.get("live") and s.get("effort", "medium") == effort:
                completed.setdefault(s["model"], set()).add(dogfood_seed.stamp(now - datetime.timedelta(minutes=s["minutesAgo"])))
        if not completed:
            raise WalkthroughError("no seeded turn at %s" % effort)
        # The engine's observer runs every 30 seconds. Wait for each written turn to become a
        # counted session with a matching live effort before opening the Deck's first snapshot.
        deadline = self.host.now() + 40
        while True:
            saved = json.loads(ledger.read_text(encoding="utf-8"))
            counted = {s["key"] for s in saved.get("sessions", []) if s["source"] == "codex"}
            observed = {record["model"]: record["lastAt"] for record in saved.get("live", [])
                        if record["source"] == "codex" and record["effort"] == effort and record["key"] in counted
                        and record["lastAt"] in completed.get(record["model"], ())}
            if len(observed) == len(completed):
                self.measures["knobSessions"] = {"effort": effort, "lastAt": observed}
                # Last, so the reading's five minutes until the engine's own Codex read start as late as possible.
                self.measures["codexReadingAt"] = dogfood_seed.freshen_codex_reading(
                    self.home, datetime.datetime.fromtimestamp(self.host.now(), datetime.timezone.utc))
                return
            if self.host.now() >= deadline:
                raise WalkthroughError("observer did not count the fresh %s turn with live effort %s"
                                       % (", ".join(sorted(set(completed) - set(observed))), effort))
            self.host.sleep(0.5)

    def op_park(self, _):
        self.host.helper("move", *self.point(PARK))

    def op_press(self, action):
        scope = [action["within"]] if action.get("within") else []
        if not self.host.helper("press", self.pid, action["by"], action["value"], *scope).get("pressed"):
            raise WalkthroughError("could not press " + action["value"])

    def op_click(self, action):
        verb = "rightclick" if action.get("button") == "right" else "click"
        self.host.helper(verb, *centre(self.need(action["target"])["frame"]))

    def op_recordKeyPress(self, action):
        frame = self.need(action["target"])["frame"]
        window = self.window_holding(frame)
        if not window:
            raise WalkthroughError("the Usage key has no Deck window")
        self.measures["usagePress"] = self.host.helper(
            "recordKeyPress", self.pid, window["id"], *frame, self.out)

    def op_clickAlong(self, action):
        """Click the target's row `dx` points right of its left edge, on its vertical centre. A sidebar row's accessibility
        frame is only as wide as its label, so a short label (Chinese) has its centre under the always-on-top Widget."""
        frame = self.need(action["target"])["frame"]
        self.host.helper("click", frame[0] + action["dx"], frame[1] + frame[3] / 2)

    def op_clickFirst(self, action):
        """Click the first of several targets that is on screen; the step fails when none is."""
        tree = self.tree()
        for target in action["targets"]:
            node = resolve(tree, target)
            if node is not None:
                self.host.helper("click", *centre(node["frame"]))
                return
        raise WalkthroughError("none of the targets is on screen: " + ", ".join(action["targets"]))

    def op_hover(self, action):
        self.host.helper("move", *centre(self.need(action["target"])["frame"]), 0.5)
        self.host.sleep(action.get("seconds", 1))

    def hover_tile(self, tile):
        self.op_park(None)
        self.op_awaitAbsent({"target": CARD_NAME, "timeout": 5})
        # Parking can change the layout while the previous card closes. Keep the identity
        # chosen by the step, but hover its current frame and fail if that tile went away.
        frame = self.need("ax:" + tile["id"])["frame"]
        self.host.helper("move", *centre(frame), 0.5)
        tree, card = self.await_observation(CARD_NAME, 5, complete=True)
        self.expected_card = tile["label"]
        return tree, card, frame

    def op_hoverTile(self, action):
        """Use the reported tile frame, the same pointer route as a real hover."""
        tiles = tile_order(self.full_tree())
        target = action.get("target")
        if target:
            tile = self.need(target)
        elif action["index"] < len(tiles):
            tile = tiles[action["index"]]
        else:
            raise WalkthroughError("tile not on screen: %s" % action["index"])
        self.hover_tree, _, _ = self.hover_tile(tile)

    def op_dragStrip(self, action):
        """Use the center of the TE title drag region in CockpitShellLayout (580 × 528)."""
        frame = self.need(action["window"])["frame"]
        start = (frame[0] + frame[2] * 100 / 580, frame[1] + frame[3] * 32 / 528)
        if action.get("toRemembered"):
            if self.remembered is None:
                raise WalkthroughError("no Deck origin remembered before the drag")
            dx, dy = self.remembered[0] - frame[0], self.remembered[1] - frame[1]
        else:
            dx, dy = action["by"]
        self.host.helper("down", *start)
        self.host.helper("held", start[0] + dx, start[1] + dy, action.get("seconds", 1.0))
        self.host.helper("up", start[0] + dx, start[1] + dy)

    def op_setDisplay(self, action):
        """Switch the main display to a size, or skip when this host does not offer it."""
        offered = {(m["width"], m["height"]) for m in self.host.helper("modes")}
        size = tuple(action["size"]) if action["size"] != "largest" else next(
            (c for c in DISPLAY_CANDIDATES if c in offered), None)
        if size not in offered:  # A stand-in with the same height, which is what decides a vertical fit.
            size = next((tuple(f) for f in action.get("fallback", []) if tuple(f) in offered), size)
            if size in offered:
                self.measures["requested"] = "x".join(map(str, action["size"]))
        if size not in offered:
            raise WalkthroughSkip("display %s not offered here; offered: %s" % (
                "x".join(map(str, action["size"])) if size is None else "%dx%d" % size,
                ", ".join("%dx%d" % m for m in sorted(offered, reverse=True)[:12])))
        if not self.host.helper("setmode", *size).get("set"):
            raise WalkthroughError("could not switch the display to %dx%d" % size)
        self.host.sleep(action.get("settle", 3))
        self.facts = self.host.helper("host")
        frame = self.facts["screens"][0]["frame"]
        self.screen = (frame[2], frame[3])
        self.measures["display"] = "%dx%d" % size

    def op_toggleCockpit(self, action):
        """Use the widget or the menu-bar Open Deck item, and the Deck's own Close key."""
        # The cockpit's window, as the checks measure it, not just its page: the app prewarms the next page while the
        # cockpit is closed, and a page caught mid-prewarm once passed for an open cockpit, so the Air 1470x956 step
        # never clicked the icon and found nothing to measure (build 6a084a0e). "Open" must also hold a moment later.
        target = DECK_WINDOW
        shown = resolve(self.full_tree(), target) is not None
        if shown and action["want"] == "open":
            self.host.sleep(1.5)
            shown = resolve(self.full_tree(), target) is not None
        if shown == (action["want"] == "open"):
            return
        if action["want"] == "open":
            if resolve(self.full_tree(), WIDGET_KEY):
                self.op_click({"target": WIDGET_KEY})
            else:
                # A collapsed Widget must not block independently requested Deck captures.
                menu_item = "status.openDeck"
                self.op_click({"target": "status-item", "button": "right"})
                self.await_target("ax:" + menu_item, 12)
                self.op_press({"by": "id", "value": menu_item})
            self.await_target(target, action.get("timeout", 25))
            return
        self.op_click({"target": {"within": target, "match": self.localized("label:Close")}})
        self.op_awaitAbsent({"target": target, "timeout": action.get("timeout", 15)})

    def await_front(self, wanted, what, timeout=10):
        """Wait until the window server's facts satisfy `wanted`; the reason carries the last facts seen."""
        deadline = self.host.now() + timeout
        while True:
            facts = self.host.helper("front", self.pid)
            if wanted(facts):
                return facts
            if self.host.now() >= deadline:
                raise WalkthroughError("%s: frontmost pid %s (ModelPlan is %s), focused window %s, order %s" % (
                    what, facts.get("frontmostPid"), self.pid, facts.get("focused"),
                    [(win["pid"], win["id"]) for win in facts.get("order", [])][:8]))
            self.host.sleep(0.25)

    def op_raiseFromWidget(self, action):
        """#2097: with another application active and its window over part of the detached Deck, a real click on the
        widget's top key makes ModelPlan the frontmost application and the same Deck window the front, key one."""
        def deck():
            node = self.need(DECK_WINDOW)
            window = self.window_holding(node["frame"], match_frame=True)
            if window is None:
                raise WalkthroughError("the window server does not list the Deck")
            return node["frame"], window["id"]

        def position(facts, key, value):
            return next((i for i, win in enumerate(facts.get("order", [])) if win[key] == value), None)

        def is_ahead(first, second):
            return first is not None and second is not None and first < second

        frame, deck_id = deck()
        x, y, width, height = frame
        # Only a part is covered: a fully covered Deck is occluded, which the app recognises without its active state.
        other = self.host.cover([x + width / 4, y + height / 4, width / 2, height / 2])
        try:
            self.await_front(lambda f: position(f, "pid", other.pid) is not None, "the other application's window did not open")
            self.host.helper("click", *centre(frame))  # A real click activates the other application.
            # Without this starting point the click below would prove nothing, so the step fails here instead.
            before = self.await_front(
                lambda f: f.get("frontmostPid") == other.pid
                and is_ahead(position(f, "pid", other.pid), position(f, "id", deck_id)),
                "the other application is not in front of the Deck before the click")
            self.host.capture(self.out / "raise-from-widget-before.png")
            self.op_click({"target": WIDGET_KEY})

            def raised(facts):
                focused = facts.get("focused") or {}
                return (facts.get("frontmostPid") == self.pid
                        and is_ahead(position(facts, "id", deck_id), position(facts, "pid", other.pid))
                        and "window:" + str(focused.get("title")) == DECK_WINDOW
                        and len(focused.get("frame") or ()) == 4
                        and all(abs(a - b) <= 1 for a, b in zip(focused["frame"], frame)))
            after = self.await_front(raised, "the widget click did not bring the Deck to the front with the keyboard focus")
            self.host.capture(self.out / "raise-from-widget-after.png")
            self.measures["raiseFromWidget"] = {
                "deckWindow": deck_id, "otherPid": other.pid, "modelplanPid": self.pid,
                "frontmostBefore": before["frontmostPid"], "frontmostAfter": after["frontmostPid"], "focusedAfter": after["focused"]}
        finally:
            stop_stream(other)

    def op_clickIn(self, action):
        frame = self.need(action["target"])["frame"]
        verb = "rightclick" if action.get("button") == "right" else "click"
        self.host.helper(verb, frame[0] + frame[2] * action["at"][0], frame[1] + frame[3] * action["at"][1])

    def op_chooseDeckRange(self, action):
        slider = {"within": DECK_WINDOW, "match": "ax:range-lever"}
        if resolve(self.full_tree(), slider) is None:
            self.op_click({"target": action["target"]})
            return
        # The native lever maps a click in each third of its track to that detent.
        self.op_clickIn({"target": slider, "at": [(action["index"] + 0.5) / 3, 0.5]})

    def op_chooseWidgetSize(self, action):
        """Select the exposed submenu item without crossing another item on the way there."""
        menu, item = action["menu"], action["item"]
        failure = None
        for _ in range(3):
            try:
                self.op_click({"target": action["widget"], "button": "right"})
                self.await_target(menu, 5)
                self.op_hover({"target": menu})
                self.await_target(item, 5)
                kind, _, value = item.partition(":")
                self.op_press({"by": "id" if kind == "ax" else "title", "value": value})
            except WalkthroughError as error:
                failure = error
                self.op_key({"name": "escape"})
                continue
            self.op_park(None)
            deadline = self.host.now() + 4
            while self.host.now() < deadline:
                tile = resolve(self.tree(), WIDGET_TILES)
                if tile is not None and tile["frame"][2:] == action["size"]:
                    return
                self.host.sleep(0.3)
        raise WalkthroughError("widget did not resize to %s%s" %
                               (action["size"], " (" + str(failure) + ")" if failure else ""))

    def op_key(self, action):
        self.host.helper("key", action["name"])

    def first_start_processes(self):
        """Remember children before the first quit, while their parentage is still visible."""
        try:
            table = self.host.process_table()
        except (OSError, subprocess.SubprocessError, ValueError):
            return None
        live = {pid for pid, command in self.first_start.items() if table.get(pid, (None, None))[1] == command}
        if self.pid in live:
            # Follow the whole tree, independent of the order in which ps lists it.
            while True:
                children = {pid for pid, (parent, _) in table.items() if parent in live} - live
                if not children:
                    break
                for pid in children:
                    self.first_start[pid] = table[pid][1]
                live.update(children)
        return [{"pid": pid, "command": command, "alive": pid in live}
                for pid, command in sorted(self.first_start.items())]

    def focus_snapshot(self):
        try:
            facts = self.host.helper("focusFacts", self.pid)
        except (WalkthroughError, OSError, ValueError):
            facts = {"pid": self.pid, "isActive": None, "activationPolicy": None, "frontmost": None}
        facts["firstStartProcesses"] = self.first_start_processes()
        return facts

    def op_focusWindow(self, action):
        """Click a place of one of the app's windows that has no control, then wait until that window has the keyboard
        focus. A window that opened by itself is in front but does not have it: a key typed then goes to another app.
        One click must give the app and the window focus before the next key is sent."""
        def focused(facts):
            return (facts.get("frontmostPid") == self.pid
                    and (facts.get("focused") or {}).get("title") in SURFACE_TITLES[action["target"]])
        if self.first_start:
            before = self.focus_snapshot()
        self.op_clickIn(action)
        self.measures["focusClicks:%s" % action["target"]] = 1
        if self.first_start:
            record = {"start": "fresh" if self.pid in self.first_start else "walk",
                      "target": action["target"], "click": 1, "before": before, "after": self.focus_snapshot()}
            self.measures.setdefault("focusFacts", []).append(record)
            # Keep the click even if the run ends before the manifest is written.
            try:
                with (self.out / "focus-facts.jsonl").open("a", encoding="utf-8") as log:
                    log.write(json.dumps(record) + "\n")
            except OSError:
                print("could not write focus-facts.jsonl", flush=True)
        self.await_front(focused, "1 click in %s did not give it the keyboard focus" % action["target"], 4)

    def close_first_run(self, timeout):
        """Close the first-run page of a fresh profile. It allows nothing; the profile's own grants stand."""
        self.op_await({"target": "first-run-window", "timeout": timeout})
        self.op_focusWindow({"target": "first-run-window", "at": FIRST_RUN_PLATE})
        self.op_key({"name": "cmd-w"})
        self.op_awaitAbsent({"target": "first-run-window", "timeout": 20})
        self.op_park({})

    def op_pressSeededModel(self, action):
        """Press the key of the first seeded live model that the run's own publication lists with its observed effort.
        The publication gives the name the Deck must show; a model it no longer lists has nothing for the knob to turn."""
        effort, mark = action["effort"], EFFORT_MARKS[action["effort"]]
        seeded = [s for s in self.seed.get("sessions", []) if s.get("live") and s.get("effort", "medium") == effort]
        names = [m["name"] for m in (published_model(self.published, s) for s in seeded) if m]
        if not names:
            raise WalkthroughError("the run's publication (%d models) lists none of %s with %s and another effort"
                                   % (len(self.published), ", ".join(s["model"] for s in seeded), effort))
        keys = [n for n in resolve_all(self.full_tree(), {"within": DECK_WINDOW, "match": "ax^:key-model-"}) if visible(n)]
        for name in names:
            key = next((n for n in keys if model_words(str(n.get("label") or "")) in (model_words(name), model_words(name + " " + mark))), None)
            if key is None:
                continue  # ranked behind the three keys, under More
            if model_words(key["label"]) == model_words(name):
                raise WalkthroughError("the key %r shows no effort, but the publication lists %s at %s" % (key["label"], name, effort))
            self.host.helper("click", *centre(key["frame"]))
            self.knob_model = self.measures["knobModel"] = name
            # The display beside the knob writes the full name; a ★ there would be a recommendation, not an observed effort.
            self.await_target({"within": DECK_WINDOW, "match": "label:" + name + " " + mark}, 5)
            return
        raise WalkthroughError("no model key shows %s at %s: %s" % (" or ".join(names), effort, [n.get("label") for n in keys]))

    def knob_preview(self):
        """The knob's display while it previews another effort of the pressed model."""
        if not self.knob_model:
            raise WalkthroughError("no model was pressed for the knob")
        return {"within": DECK_WINDOW, "match": self.localized("label^:Preview ") + self.knob_model + " "}

    def op_awaitKnobPreview(self, action):
        self.await_target(self.knob_preview(), action.get("timeout", 5))

    def op_turnKnob(self, action):
        self.op_hover({"target": action["target"], "seconds": 0})
        self.host.helper("scroll", action["direction"])

    def op_awaitNewWindow(self, action):
        deadline = self.host.now() + action.get("timeout", 15)
        while not window_ids(self.windows()) - self.window_baseline:
            if self.host.now() >= deadline:
                raise WalkthroughError("no new window within %ss" % action.get("timeout", 15))
            self.host.sleep(0.25)

    def op_assertAbsent(self, action):
        self.prove_absent(action["target"])

    def op_tileCardMap(self, _):
        tiles = tile_order(self.full_tree())
        if not tiles:
            raise WalkthroughError("no quota tiles on screen")
        cards = []
        self.measures["tileCards"] = cards
        for tile in tiles:
            _, name, frame = self.hover_tile(tile)
            card = name.get("value")
            cards.append({"tile": tile["label"], "frame": frame, "card": card})
            if not names_tile(card, tile["label"]):
                raise WalkthroughError("card at tile %r shows %r" % (tile["label"], card))
        self.op_park(None)

    def op_remember(self, action):
        self.remembered = self.need(action["target"])["frame"]

    def op_dragStart(self, action):
        x, y, width, height = self.need(action["target"])["frame"]
        across, down = action.get("offset", (0.5, height / 2))
        self.host.helper("down", x + width * across, y + down)

    def op_dragTo(self, action):
        self.held = self.point(action["point"])
        self.host.helper("held", *self.held, action.get("seconds", 1))

    def op_dragEnd(self, _):
        self.host.helper("up", *self.held)

    def op_dismissHints(self, _):
        # A first-use hint is a card (help.card.<anchor>) with one button; there is no fixed count on purpose.
        for _ in range(3):
            card = resolve(self.tree(), "ax^:help.card.")
            button = next((n for n, _ in walk(card) if n.get("role") == "AXButton" and visible(n)), None) if card else None
            if button is None:
                return
            self.host.helper("click", *centre(button["frame"]))
            self.host.sleep(1.2)

    # Checks named in steps.json. Each raises with the reason it failed.

    def compare(self, step, record):
        """Crop of this step against the crop of an earlier one, as a changed-pixel share."""
        if record.get("crop") is None or step not in self.crops:
            raise WalkthroughError("no crops to compare with " + step)
        share = self.host.helper("diff", self.out / record["crop"], self.out / self.crops[step])["changedShare"]
        record.setdefault("measures", {})["changedShareFrom:" + step] = round(share, 5)
        return share

    def check(self, check, shot_dir, record, observed_tree=None):
        kind, value = next(iter(check.items()))
        tree = None
        if kind not in WINDOW_ONLY_CHECKS:
            tree = self.tree() if observed_tree is None else observed_tree
        if tree is not None and tree.get("truncated"):
            # exists, opened, absent, checked, on, moved, changed, cardNamed, collapsed, allOnScreen, fits, nonblank,
            # differsFrom and matches all read the tree: an incomplete one proves none of them.
            raise WalkthroughError("incomplete tree proves nothing for check " + kind)
        if kind == "differsFrom" and self.compare(value["step"], record) < value["min"]:
            raise WalkthroughError("too close to " + value["step"])
        if kind == "matches" and self.compare(value["step"], record) > value["max"]:
            raise WalkthroughError("differs from " + value["step"])
        if kind == "exists" and resolve(tree, value) is None and not resolve_all(tree, value):
            raise WalkthroughError("missing " + value)
        if kind == "opened" and resolve(tree, value) is None:
            raise WalkthroughError("not on screen: %s" % value)
        if kind == "anyOf":
            # One of several witnesses of the same page, for states the page draws differently (with and without data).
            failures = []
            for alternative in value:
                try:
                    self.check(alternative, shot_dir, record, observed_tree)
                    break
                except WalkthroughError as error:
                    failures.append(str(error))
            else:
                raise WalkthroughError("none of the alternatives holds: " + "; ".join(failures))
        if kind == "emptyBody":
            # A page body that exposes no rows and no text (the effort map with no scored model draws a picture only).
            # Quota rows, usage rows, a project list or any text make it another body: the Quota fallback under this
            # page's title has rows and text, so it fails here.
            node = resolve(tree, value)
            if node is None:
                raise WalkthroughError("not on screen: %s" % value)
            content = [n for n, _ in walk(node) if n is not node and (n.get("role") in BODY_CONTENT_ROLES
                                                                         or any(n.get(k) for k in ("value", "title", "label")))]
            if content:
                raise WalkthroughError("%s holds content, not an empty body: %s" % (value, ", ".join(sorted({str(n.get("role")) for n in content}))))
        if kind == "absent":
            self.prove_absent(value, tree)
        if kind == "checked" and str((resolve(tree, value) or {}).get("value")) != "0":
            raise WalkthroughError("not open: " + value)
        if kind == "on" and str((resolve(tree, value) or {}).get("value")) != "1":
            raise WalkthroughError("not on: %s" % value)
        if kind == "noSelection":
            window = resolve(tree, value)
            areas = [node for node, _ in walk(window) if node.get("role") == "AXWebArea" and visible(node)]
            if not areas:
                raise WalkthroughError("no visible web area for selection check: %s" % value)
            if any(node.get("hasSelection") for area in areas for node, _ in walk(area)):
                raise WalkthroughError("Cmd+A left a text selection in %s" % value)
        if kind == "finish" and self.finish:
            shot = (record.get("window") or {}).get("file")
            if not shot:
                raise WalkthroughError("no window capture for finish check")
            try:
                luma = plate_luma(shot_dir / shot)
            except ValueError as error:
                raise WalkthroughError(str(error)) from error
            record.setdefault("measures", {})["plateLuma"] = luma
            if (self.finish == "silver" and luma < 150) or (self.finish == "black" and luma > 100):
                raise WalkthroughError("captured plate does not look %s (luma %.1f)" % (self.finish, luma))
        if kind == "moved":
            node = resolve(tree, value)
            if node is None or node["frame"] == self.remembered:
                raise WalkthroughError("did not move: " + value)
        if kind == "changed":
            node = resolve(tree, value)
            if node is None or node.get("value") == self.remembered:
                raise WalkthroughError("value did not change: " + value)
        if kind == "cardNamed":
            node = resolve(tree, CARD_NAME)
            name = node.get("value") if node else None
            if not names_tile(name, self.expected_card):
                raise WalkthroughError("card shows %r, expected %r" % (name, self.expected_card))
        if kind == "collapsed":
            node = resolve(tree, value)
            before = self.remembered
            if node is not None and (before is None or node["frame"][2] * node["frame"][3] > 0.5 * before[2] * before[3]):
                raise WalkthroughError("not collapsed: " + value)
        if kind == "allOnScreen":
            found = [n for n in resolve_all(tree, value) if visible(n)]
            screen = [0, 0, self.screen[0], self.screen[1]]
            outside = [n.get("id") or n.get("label") for n in found if not inside(n["frame"], screen)]
            if not found or outside:
                raise WalkthroughError("off screen: %s" % (", ".join(map(str, outside)) or "nothing found for " + value))
        if kind == "fits":
            node = resolve(tree, value)
            area = visible_area(self.facts or self.host.helper("host"))
            if node is None or not inside(node["frame"], area):
                raise WalkthroughError("%s at %s is not inside the visible area %s" % (value, node and node["frame"], area))
            record.setdefault("measures", {})["frame:" + value] = node["frame"]
        if kind in ("sameFrame", "frameSize", "leftEdge"):
            target = value["target"] if kind == "frameSize" else value
            frame = (resolve(tree, target) or {}).get("frame")
            if frame is None:
                raise WalkthroughError("missing " + target)
            record.setdefault("measures", {})["frame:" + target] = frame
            if kind == "sameFrame" and (self.remembered is None or any(abs(a - b) > 1 for a, b in zip(frame, self.remembered))):
                raise WalkthroughError("frame %s differs from %s" % (frame, self.remembered))
            if kind == "frameSize":
                size = glance_size() if value["size"] == "TEGlanceGeometry.size" else value["size"]
                if frame[2:] != size:
                    raise WalkthroughError("%s measures %s, expected %s" % (target, frame[2:], size))
            if kind == "leftEdge" and abs(frame[0]) > 1:
                raise WalkthroughError("the widget did not dock to the left edge: %s" % frame)
        if kind == "valueIs":
            node = resolve(tree, value["target"])
            if node is None or node.get("value") != value["value"]:
                raise WalkthroughError("expected %r at %s, got %r" % (value["value"], value["target"], node and node.get("value")))
        if kind == "valueMatches":
            node = resolve(tree, value["target"])
            if node is None or not re.fullmatch(value["pattern"], str(node.get("value") or "")):
                raise WalkthroughError("expected a match of %r at %s, got %r" % (value["pattern"], value["target"], node and node.get("value")))
        if kind == "knobPreview" and resolve(tree, self.knob_preview()) is None:
            raise WalkthroughError("not on screen: %s" % self.knob_preview())
        if kind == "newWindow" and not window_ids(self.windows()) - self.window_baseline:
            raise WalkthroughError("no new window opened")
        if kind == "noNewWindow" and window_ids(self.windows()) - self.window_baseline:
            raise WalkthroughError("a new window opened")
        if kind == "windowClosed" and not self.window_baseline - window_ids(self.windows()):
            raise WalkthroughError("no window closed")
        if kind == "tileFigures":
            window = record.get("window")
            if not window:
                raise WalkthroughError("no window capture for the widget figures")
            measures = record.setdefault("measures", {}).setdefault("figureStrokeArea", {})
            check_tile_figures(tree, shot_dir / window["file"], window["bounds"], measures)
        if kind == "noGaps":
            # The step's window capture keeps its alpha, so a see-through hairline inside the silhouette shows even on a
            # black desktop (owner test build 6: a 1 px line under the closed cockpit's cap).
            window = (record.get("window") or {}).get("file")
            if not window:
                raise WalkthroughError("no window capture to scan for gaps")
            gaps = check_window(shot_dir / window)
            record.setdefault("measures", {})["silhouetteGapRows"] = [row for row, _ in gaps]
            if gaps:
                raise WalkthroughError("transparent hairline inside the window silhouette at row(s) %s of %s"
                                       % (", ".join("%d (%d%% wide)" % (row, round(f * 100)) for row, f in gaps[:6]), window))
        if kind == "rows":
            node = resolve(tree, value["target"])
            if node is None:
                raise WalkthroughError("page content missing: " + value["target"])
            if len(node.get("children") or []) < value["min"]:
                raise WalkthroughError("page %s has %d rows, expected at least %d" %
                                       (value["target"], len(node.get("children") or []), value["min"]))
        if kind == "nonblank":
            # A string measures that element. {"target", "orText"} lets a page whose empty state is sparse (a black
            # desktop, nothing recorded) pass only when the empty state's own text is on screen and drawn.
            target, empty_text = (value, None) if isinstance(value, str) else (value["target"], value.get("orText"))
            node = resolve(tree, target)
            if node is None:
                raise WalkthroughError("nothing to measure: " + target)
            stats = self.measure(shot_dir, node["frame"])
            if stats["colours"] < MIN_COLOURS or stats["dominantShare"] > MAX_DOMINANT:
                text = resolve(tree, empty_text) if empty_text else None
                if text is None:
                    raise WalkthroughError("blank render: %d colours, %.2f dominant" % (stats["colours"], stats["dominantShare"]))
                ink = self.measure(shot_dir, text["frame"])
                record.setdefault("measures", {})["emptyState:" + target] = {"colours": stats["colours"], "textColours": ink["colours"]}
                if ink["colours"] < MIN_TEXT_COLOURS or ink["dominantShare"] > MAX_DOMINANT:
                    raise WalkthroughError("blank render: %d colours, %.2f dominant, and the empty state's text is not drawn (%d colours, %.2f dominant)"
                                           % (stats["colours"], stats["dominantShare"], ink["colours"], ink["dominantShare"]))

    def measure(self, shot_dir, frame):
        path = shot_dir / "measure.png"
        self.host.capture(path, frame)
        stats = self.host.helper("stats", path)
        path.unlink(missing_ok=True)
        return stats

    def window_holding(self, frame, match_frame=False):
        """The smallest on-screen window of the app whose bounds contain the centre of `frame`."""
        cx, cy = frame[0] + frame[2] / 2, frame[1] + frame[3] / 2
        found = [win for win in self.windows() if win.get("onScreen") and win.get("bounds")
                 and win["bounds"][0] <= cx <= win["bounds"][0] + win["bounds"][2]
                 and win["bounds"][1] <= cy <= win["bounds"][1] + win["bounds"][3]]
        if match_frame:
            return min(found, key=lambda win: sum(abs(a - b) for a, b in zip(win["bounds"], frame)), default=None)
        return min(found, key=lambda win: win["bounds"][2] * win["bounds"][3], default=None)

    def run_step(self, index, step):
        name = "%02d-%s" % (index, step["id"])
        record = {"step": step["id"], "title": step["title"], "expected": step["expected"],
                  "prototype": step.get("prototype"), "file": None, "crop": None, "tree": None}
        if "d766State" in step:
            record["d766State"] = step["d766State"]
        report_only = getattr(self, "report_only", set())
        blocked = [need for need in step.get("requires", []) if self.statuses.get(need) != "pass"]
        if blocked and all(need in report_only for need in blocked):
            report_only.add(step["id"])
        if step["id"] in report_only:
            record["reportOnly"] = True
        if blocked:
            record.update(status="not-run", reason="needs " + ", ".join(blocked))
            return record
        started = self.host.now()
        reasons, skipped = [], None
        self.measures = {}
        self.ax_events = []
        self.hover_tree = None
        self.window_baseline = window_ids(self.windows())
        try:
            for action in step.get("actions", []):
                getattr(self, "op_" + action["op"])(action)
        except WalkthroughSkip as skip:
            skipped = str(skip)
        except WalkthroughError as error:
            reasons.append(str(error))
        except Exception as error:  # A harness fault is this step's failure, not the end of the manifest.
            reasons.append("harness error: %s: %s" % (type(error).__name__, error))
        if self.measures:
            record["measures"] = dict(self.measures)
        if skipped:
            if self.ax_events:
                record["axEvents"] = list(self.ax_events)
            record.update(status="skipped", reason=skipped, seconds=round(self.host.now() - started, 2))
            return record
        # A failed step is photographed too: the picture shows where it stopped.
        self.host.capture(self.out / (name + ".png"))
        record["file"] = name + ".png"
        # The full tree is read only when the shot or a check needs it: a slow read must not stall the others.
        crop_or_window = step.get("shot", {}).get("crop") or step.get("shot", {}).get("window")
        needs_tree = bool(crop_or_window) or any(next(iter(c)) not in WINDOW_ONLY_CHECKS for c in step.get("checks", []))
        tree = (self.hover_tree if self.hover_tree is not None else self.tree()) if needs_tree else {}
        if needs_tree:
            (self.out / (name + ".tree.json")).write_text(json.dumps(tree, indent=1, sort_keys=True), encoding="utf-8")
            record["tree"] = name + ".tree.json"
        crop = step.get("shot", {}).get("crop")
        if crop:
            # "remembered" crops the frame an action remembered, such as where a collapsed widget was.
            node = {"frame": self.remembered} if crop == "remembered" and self.remembered else resolve(tree, crop)
            if node is not None:
                self.host.capture(self.out / (name + ".crop.png"), node["frame"])
                record["crop"] = name + ".crop.png"
                self.crops[step["id"]] = record["crop"]
        window = step.get("shot", {}).get("window")
        if window:
            # The app window that holds the target, captured alone with its alpha (visual comparison evidence).
            node = {"frame": self.remembered} if window == "remembered" and self.remembered else resolve(tree, window)
            shot = node and self.window_holding(node["frame"], match_frame=node.get("role") == "AXWindow")
            if shot is not None:
                path = self.out / (name + ".window.png")
                try:
                    self.host.capture_window(path, shot["id"])
                except (WalkthroughError, subprocess.CalledProcessError) as error:
                    reasons.append("window capture failed: %s" % error)
                if path.is_file() and path.stat().st_size:
                    record["window"] = {"file": path.name, "bounds": shot["bounds"], "target": node["frame"]}
            if "window" not in record:
                reasons.append("missing window capture for %s" % window)
        if not reasons:
            for check in step.get("checks", []):
                try:
                    self.check(check, self.out, record, self.hover_tree)
                except WalkthroughError as error:
                    reasons.append(str(error))
                except Exception as error:
                    reasons.append("harness error in check: %s: %s" % (type(error).__name__, error))
        if self.ax_events:
            record["axEvents"] = list(self.ax_events)
        record.update(status="fail" if reasons else "pass", reason="; ".join(reasons) or None,
                      seconds=round(self.host.now() - started, 2))
        return record

    def walk_steps(self):
        for index, step in enumerate(self.steps, 1):
            record = self.run_step(index, step)
            self.results.append(record)
            self.statuses[step["id"]] = record["status"]
            if step["id"] in self.after_step:
                self.after_step[step["id"]]()
            print("%-20s %s %s" % (step["id"], record["status"], record.get("reason") or ""), flush=True)
        return self.results


# Synthetic profile.

def stamp(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def declared_quota(seed, now):
    """local.json: one five-hour window per plan, or (dogfood seed) a plan's own 'windows' list and 'resetCards'."""
    plans = seed["declared"]
    observed = stamp(now - datetime.timedelta(seconds=15))
    quota = {"schemaVersion": 1, "plans": [{key: plan[key] for key in ("planId", "name") if key in plan}
                                           for plan in plans],
             "windows": [w for p in plans for w in dogfood_seed.declared_windows(p, now, observed)]}
    cards = dogfood_seed.declared_reset_cards(plans, now)
    if cards:
        quota["resetCards"] = cards
    return quota


def admission(consent):
    return {"storeEpoch": consent["storeEpoch"], "generation": consent["generation"], "scope": "codex.runtime_usage"}


def codex_reading(seed, now, consent):
    codex = seed["codex"]
    observed = stamp(now - datetime.timedelta(seconds=codex.get("observedSecondsAgo", 20)))
    return {"schemaVersion": 1, "status": "ok", "observedAt": observed, "plan": codex["plan"],
            "subscriptionRef": codex["subscriptionRef"],
            "admission": admission(consent),
            "windows": [{"kind": w["kind"], "windowMinutes": w["windowMinutes"], "usedPercent": 100 - w["remainingPercent"],
                         "observedAt": observed, "resetsAt": (None if w["resetMinutes"] is None else
                             stamp(now + datetime.timedelta(minutes=w["resetMinutes"]))),
                         "resetMode": w.get("resetMode", "rolling"), "limit": w.get("limit", "main"),
                         **{field: w[field] for field in ("modelIds", "overageAllowed") if field in w}} for w in codex["windows"]],
            **dogfood_seed.codex_extras(codex, now, observed)}


def child_environment(home):
    return {"HOME": str(home), "CFFIXED_USER_HOME": str(home), "TMPDIR": str(home / "tmp") + "/",
            "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"}


def seed_capture_preferences(home, finish, language):
    """Start a capture leg with a saved finish using the app's normal Foundation preferences."""
    style = {"silver": ("teSilver", "day"), "black": ("teBlack", "night")}[finish]
    prefs = home / "Library/Application Support/ModelPlan/settings.json"
    prefs.parent.mkdir(parents=True, exist_ok=True)
    if prefs.exists():
        document = json.loads(prefs.read_text(encoding="utf-8"))
    else:
        document = {"schemaVersion": 1, "sparse": True, "core": {"favouriteModelIDs": []}, "settings": {}}
    settings = document["settings"]
    settings.update(skin=style[0], theme=style[1], language="zh-CN" if language == "zh-Hans" else "en",
                    followsSystemLanguage=False)
    # The official Deck and its auxiliary panels read the nested TE appearance setting.
    te = {"contrast": False, "keySounds": False, "haptics": True, "selfTest": True}
    te.update(settings.get("te", {}))
    te["appearance"] = style[1]
    settings["te"] = te
    prefs.write_text(json.dumps(document), encoding="utf-8")


def consent_call(host, cli, env, arguments, body=None):
    result = host.run([str(cli), "consent", *arguments, "--json"], env, stdin=None if body is None else json.dumps(body))
    if result.returncode != 0:
        raise WalkthroughError("consent %s failed" % " ".join(arguments))
    return json.loads(result.stdout)


def load_profile(path):
    path = Path(path).resolve()
    return dict(json.loads(path.read_text(encoding="utf-8"))["walkthrough"], profile_path=path)


def write_profile(path, home, now):
    cli = Path(__file__).resolve().parents[4] / "cli"
    subprocess.run(["go", "run", "./internal/usedprofile/cmd/walkthrough", str(path), str(home.resolve()), stamp(now)],
                   cwd=cli, check=True)


def seed_profile(host, cli, home, seed, now):
    """Write invented readings through the same files the bundled CLI reads."""
    profile = seed.get("profile_path")
    if profile:
        write_profile(profile, home, now)
    (home / "tmp").mkdir(parents=True, exist_ok=True)
    has_codex = profile or "codex" in seed
    if has_codex:
        (home / ".codex").mkdir(exist_ok=True)
    env = child_environment(home)
    if seed.get("readersOff"):
        env.update(MODELPLAN_READERS="off", MODELPLAN_CODEX_ACCOUNT="off")
    # The tool files first: the grant only accepts a scope whose tool the detector finds (unknown_tool otherwise).
    if not profile:
        dogfood_seed.write_files(home, seed.get("files", []), now)
    consent_call(host, cli, env, ["init"])
    before = consent_call(host, cli, env, [])
    allow = (["codex.runtime_usage"] if has_codex else []) + list(seed.get("consent", {}).get("allow", []))
    if allow:
        consent_call(host, cli, env, ["grant"], {
            "requestId": "00000000-0000-4000-8000-000000000001", "expectStoreEpoch": before["storeEpoch"],
            "expectGeneration": before["generation"], "consentTextVersion": before["consentTextVersion"],
            "allow": allow, "deny": []})
    after = consent_call(host, cli, env, [])
    config = home / ".config/modelplan"
    if not profile:
        config.mkdir(parents=True, exist_ok=True)
        (config / "local.json").write_text(json.dumps(declared_quota(seed, now)), encoding="utf-8")
    observed = home / "Library/Caches/modelplan/observed"
    observed.mkdir(parents=True, exist_ok=True)
    account = observed / "codex-account.json"
    if profile:
        reading = json.loads(account.read_text(encoding="utf-8"))
        reading["admission"] = admission(after)
        account.write_text(json.dumps(reading), encoding="utf-8")
    elif "codex" in seed:
        account.write_text(json.dumps(codex_reading(seed, now, after)), encoding="utf-8")
    # Write the profile's Codex sessions and any history before importing them after sync.
    dogfood_seed.write_sessions(home, seed, now)
    return env


def read_bundle(app):
    with (Path(app) / "Contents/Info.plist").open("rb") as stream:
        return plistlib.load(stream)


def check_bundle(info, expected_sha):
    """Only an owner test package offers the steps this walkthrough walks."""
    problems = []
    if info.get("CFBundleExecutable") not in APP_EXECUTABLES:
        problems.append("executable is not one of " + ", ".join(APP_EXECUTABLES))
    if info.get("ModelPlanCockpitEntryEnabled") is not True:
        problems.append("cockpit entry is closed: not an owner test package")
    if expected_sha and info.get("ModelPlanPublicSource") != expected_sha:
        problems.append("bundle source differs from " + expected_sha)
    return problems


def set_display(host):
    """The hosted default is 1024x768, too short to open the porthole. Take the largest offered."""
    offered = {(m["width"], m["height"]) for m in host.helper("modes")}
    for size in DISPLAY_CANDIDATES:
        if size in offered and host.helper("setmode", *size).get("set"):
            host.sleep(3)
            break
    return host.helper("host")


def doctor(host, cli, env, *flags):
    started = host.now()
    result = host.run([str(cli), "doctor", "readers", "--json", *flags], env, timeout=330)
    seconds = round(host.now() - started, 2)
    try:
        return result.returncode, json.loads(result.stdout), seconds
    except ValueError:
        return result.returncode, {}, seconds


def outcome(check, ok, detail):
    return {"check": check, "status": "pass" if ok else "fail", "detail": detail}


def wait_for_quit(host, process, seconds=QUIT_SECONDS):
    deadline = host.now() + seconds
    while process.poll() is None and host.now() < deadline:
        host.sleep(0.25)
    return process.poll()


def await_reading(host, walkthrough, since, process=None, seconds=45):
    """Seconds from `since` until a widget tile shows a reading, or None."""
    deadline = since + seconds
    while True:
        if resolve(walkthrough.tree(), "ax^:dock.subscription.") is not None:
            return round(host.now() - since, 2)
        if host.now() >= deadline or (process is not None and process.poll() is not None):
            return None
        host.sleep(0.25)


def launch_app(host, walkthrough, exe, env, log, wait_reading=True):
    """Start the app and time the first status item and, unless a first run comes first, the first reading on the widget."""
    started = host.now()
    deadline = started + 45
    process = host.launch_services(walkthrough.app, exe, walkthrough.launch_args, env, log, deadline)
    walkthrough.pid = process.pid
    first_window = first_reading = None
    while host.now() < deadline and process.poll() is None and (first_reading is None and wait_reading or first_window is None):
        if first_window is None and window_ids(walkthrough.windows()):
            first_window = round(host.now() - started, 2)
        if wait_reading and resolve(walkthrough.tree(), "ax^:dock.subscription.") is not None:
            first_reading = round(host.now() - started, 2)
        host.sleep(0.25)
    return process, first_window, first_reading


def launch_details(host, process, exe, env, log):
    """Synthetic evidence only: the app is distinct from the open -W helper."""
    detail = {"mode": "launchservices", "pid": process.pid, "launcherPid": process.launcher.pid,
              "executable": Path(exe).name, "environmentKeys": sorted(env),
              "environmentMatches": host.environment_matches(process.pid, env)}
    with Path(log.name).with_name("open.log").open("a", encoding="utf-8") as diagnostics:
        print(json.dumps({"log": Path(log.name).name, **detail}), file=diagnostics)
    return detail


def append_app_stderr(log):
    """open redirects each stream separately. Append stderr after the app has exited."""
    with Path(log.name).with_suffix(".stderr.log").open(encoding="utf-8", errors="replace") as stderr:
        shutil.copyfileobj(stderr, log)
    log.flush()


def quit_app(host, walkthrough, process):
    """Quit through the real menu item; the app gets no signal unless that fails."""
    try:
        walkthrough.op_click({"target": "status-item", "button": "right"})
        host.sleep(1)
        by, value = walkthrough.localized("title:Quit ModelPlan").split(":", 1)
        walkthrough.op_press({"by": by, "value": value})
    except WalkthroughError:
        pass
    code = wait_for_quit(host, process)
    forced = code is None
    if forced:
        process.terminate()
        code = wait_for_quit(host, process, 5)
    if code is None:
        process.kill()
        code = process.wait()
    return code, forced


def widget_frame(walkthrough):
    node = resolve(walkthrough.tree(), WIDGET_WINDOW)
    return node["frame"] if node else None


def readable_tiles(host, walkthrough, seconds=45):
    """Wait for a tile per reading the seed lists in walk.readable (the subscriptions its readers can read), so one
    reader that cannot be read may not hide the others (#2587). Returns (tile values, listed readings not shown)."""
    expected = walkthrough.seed.get("walk", {}).get("readable", [])
    deadline = host.now() + seconds
    while True:
        readings = sorted(tile_reading(n) for n in resolve_all(walkthrough.tree(), "ax^:dock.subscription."))
        shown = [percent for reading in readings for percent in reading_percents(reading)]
        missing = []
        for percent in expected:
            if percent in shown:
                shown.remove(percent)
            else:
                missing.append(percent)
        if not missing or host.now() >= deadline:
            return readings, missing
        host.sleep(0.5)


def restart_checks(host, walkthrough, exe, env, log, before):
    """Relaunch on the same profile: nothing the first launch settled may come back or be lost."""
    readings_expected = walkthrough.seed.get("walk", {}).get("readingsExpected", True)
    process, first_window, first_reading = launch_app(host, walkthrough, exe, env, log, wait_reading=readings_expected)
    launched = first_reading is not None if readings_expected else process.poll() is None
    detail = {"firstWindowSeconds": first_window, "firstReadingSeconds": first_reading}
    if walkthrough.first_start:
        detail.update(launch_details(host, process, exe, env, log))
    checks = [outcome("restart-launch", launched, detail)]
    walkthrough.op_park({})  # Off the status item: its tooltip is a window too.
    host.sleep(2)
    baseline = window_ids(walkthrough.windows())
    deadline = host.now() + HINT_SECONDS
    hint = False
    while host.now() < deadline and not hint:
        hint = bool(window_ids(walkthrough.windows()) - baseline)
        host.sleep(0.5)
    checks.append({"check": "restart-first-use-hint", "status": "info", "detail": {"newWindowWithin": HINT_SECONDS, "seen": hint}})
    tree = walkthrough.tree()
    checks.append(outcome("restart-no-first-run", resolve(tree, "first-run-window") is None, {}))
    after = widget_frame(walkthrough)
    # The widget is anchored by its edge and its centre along the edge; its height follows the station count,
    # which can differ right after a relaunch (a reader that is not read yet), so height is not compared here.
    same = before is not None and after is not None and all((
        abs(after[0] - before[0]) <= 2,
        abs(after[2] - before[2]) <= 2,
        abs((after[1] + after[3] / 2) - (before[1] + before[3] / 2)) <= 2,
    ))
    if readings_expected or before is not None or after is not None:
        checks.append(outcome("restart-widget-place", same, {"before": before, "after": after}))
    if before is not None and after is not None and abs(after[3] - before[3]) > 2:
        # Same family as G3-36: a station that was there before the quit shows up late (or not yet).
        checks.append({"check": "restart-station-late", "status": "info",
                       "detail": {"heightBefore": before[3], "heightAfter": after[3]}})
    if readings_expected:
        readings, missing = readable_tiles(host, walkthrough)
        reading_state_matches = bool(readings) and not missing
    else:
        readings, missing = sorted(tile_reading(n) for n in resolve_all(tree, "ax^:dock.subscription.")), []
        reading_state_matches = walkthrough.is_absent("ax^:dock.subscription.", tree)
    detail = {"readings": readings, "expected": readings_expected, **({"missing": missing} if missing else {})}
    checks.append(outcome("restart-readings", reading_state_matches, detail))
    walkthrough.host.capture(walkthrough.out / "restart.png")
    code, forced = quit_app(host, walkthrough, process)
    append_app_stderr(log)
    checks.append(outcome("restart-quit", code == 0 and not forced, {"exit": code, "forced": forced}))
    return checks


def publication_state(home):
    try:
        state = json.loads((home / "Library/Caches/modelplan/state.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return state


def fresh_profile_probe(host, walkthrough, exe, cli, home, seed, out):
    """Does the app alone fetch public data? Run a second profile that nothing syncs."""
    env = seed_profile(host, cli, home, seed, datetime.datetime.now(datetime.timezone.utc))
    with (out / "fresh-app.log").open("w", encoding="utf-8") as log:
        process, _, reading = launch_app(host, walkthrough, exe, env, log)
        if seed.get("walk", {}).get("profile") == "synthetic":
            walkthrough.first_start[process.pid] = Path(exe).name
            launch = launch_details(host, process, exe, env, log)
        try:
            walkthrough.close_first_run(20)
            walkthrough.await_target(WIDGET_KEY, 20)
            walkthrough.op_click({"target": WIDGET_KEY})
        except WalkthroughError as error:
            print("fresh profile: " + str(error), flush=True)
        started = host.now()
        fetched_after = None
        while host.now() - started < FRESH_SECONDS and fetched_after is None:
            if publication_state(home).get("componentHash"):
                fetched_after = round(host.now() - started, 1)
            host.sleep(2)
        host.capture(out / "fresh-profile-cockpit.png")
        tree = walkthrough.tree()
        detail = {"waitedSeconds": FRESH_SECONDS, "fetchedAfterSeconds": fetched_after, "firstReadingSeconds": reading,
                  "stateKeys": sorted(publication_state(home)), "hud": resolve(tree, walkthrough.localized("label:Published models")) is not None,
                  "cockpit": resolve(tree, DECK_WINDOW) is not None,
                  "unavailableAlert": resolve(tree, walkthrough.localized("value:Cockpit unavailable")) is not None}
        (out / "fresh-profile.tree.json").write_text(json.dumps(tree, indent=1, sort_keys=True), encoding="utf-8")
        if walkthrough.first_start:
            walkthrough.first_start_processes()
        process.terminate()
        if wait_for_quit(host, process, 5) is None:
            process.kill()
            process.wait()
        append_app_stderr(log)
    check = {"check": "publication-fresh-profile", "status": "info", "detail": detail}
    if walkthrough.first_start:
        detail["launch"] = launch
        if walkthrough.measures:
            check["measures"] = dict(walkthrough.measures)
    return check


def crash_reports(home):
    reports = home / "Library/Logs/DiagnosticReports"
    return sorted(p.name for p in reports.glob(APP_EXECUTABLE + "*")) if reports.is_dir() else []


PATH_PATTERN = re.compile(r"(?:[A-Za-z]:\\|~?/)(?:[^\s\"'<>:,;()\[\]{}]+/)*[^\s\"'<>:,;()\[\]{}]*")
UUID_PATTERN = re.compile(r"\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b")
LONG_HEX_PATTERN = re.compile(r"\b[0-9A-Fa-f]{16,}\b")


def secret_tokens(secrets):
    """Every known user or host name, whole and split on whitespace, longest first."""
    found = set()
    for secret in secrets:
        secret = str(secret or "").strip()
        if len(secret) > 1:
            found.add(secret)
        found.update(part for part in secret.split() if len(part) > 1)
    return sorted(found, key=len, reverse=True)


def scrub_text(text, secrets=()):
    """Replace anything that names the runner: absolute paths, UUIDs, long hex ids, and known user or host names
    (the whole name and each whitespace-separated part, any script, any case)."""
    text = UUID_PATTERN.sub("<id>", str(text))
    text = PATH_PATTERN.sub("<path>", text)
    text = LONG_HEX_PATTERN.sub("<id>", text)
    for secret in secret_tokens(secrets):
        text = re.sub(re.escape(secret), "<redacted>", text, flags=re.IGNORECASE)
    return text


def scrub_value(value, secrets=()):
    """Scrub every string in a JSON value before it is serialised, so no escaping can hide a name."""
    if isinstance(value, str):
        return scrub_text(value, secrets)
    if isinstance(value, list):
        return [scrub_value(v, secrets) for v in value]
    if isinstance(value, dict):
        return {k: scrub_value(v, secrets) for k, v in value.items()}
    return value


def redact_crash_report(raw, secrets=()):
    """Reduce a macOS .ips crash report (a JSON header line, then a JSON body) to what diagnosis needs: the app
    version, the exception type and code, and the crashed thread's frames as image name, symbol and offset.
    Everything else is dropped, so paths, user and host names, ids, procPath and userID never get through; a
    regex pass then scrubs what remains. Returns None when the report cannot be parsed."""
    head, _, rest = raw.partition("\n")
    try:
        header, body = json.loads(head), json.loads(rest)
    except ValueError:
        try:
            header, body = {}, json.loads(raw)
        except ValueError:
            return None
    if not isinstance(body, dict):
        return None
    header = header if isinstance(header, dict) else {}
    images = body.get("usedImages") or []
    threads = body.get("threads") or []
    index = body.get("faultingThread")
    thread = threads[index] if isinstance(index, int) and 0 <= index < len(threads) else {}
    frames = []
    for frame in thread.get("frames") or []:
        image = images[frame["imageIndex"]] if isinstance(frame.get("imageIndex"), int) and 0 <= frame["imageIndex"] < len(images) else {}
        name = image.get("name") or Path(str(image.get("path", ""))).name
        frames.append({"image": name, "symbol": frame.get("symbol"), "symbolLocation": frame.get("symbolLocation"),
                       "imageOffset": frame.get("imageOffset")})
    exception = body.get("exception") or {}
    kept = {"appVersion": body.get("bundleInfo", {}).get("CFBundleShortVersionString") or header.get("app_version"),
            "build": body.get("bundleInfo", {}).get("CFBundleVersion") or header.get("build_version"),
            "exceptionType": exception.get("type"), "signal": exception.get("signal"),
            "exceptionCodes": exception.get("codes"), "subtype": exception.get("subtype"),
            "terminationReason": (body.get("termination") or {}).get("indicator"),
            "crashedThreadName": thread.get("name") or thread.get("queue"), "frames": frames}
    kept = scrub_value(kept, secrets)
    # Second pass on the serialised text, unescaped, in case a name only appears across fields.
    return json.loads(scrub_text(json.dumps(kept, ensure_ascii=False), secrets))


def keep_crash_reports(home, names, out):
    """Keep a redacted summary of the app's crash reports next to the manifest: without it a crash on a hosted Mac
    leaves no trace. The raw .ips is never copied, because it embeds absolute host paths, the session user name,
    procPath, userID and host identifiers that must stay out of a public artifact (see the sessionUser note in run).
    Each report becomes <name>.redacted.json, built by redact_crash_report from an allow-list of fields."""
    if not names:
        return
    target = out / "crash-reports"
    target.mkdir(exist_ok=True)
    secrets = [home.name, os.environ.get("USER", ""), os.environ.get("LOGNAME", ""), socket.gethostname(),
               socket.gethostname().split(".")[0]]  # scrub_text also splits each on whitespace
    for name in names:
        raw = (home / "Library/Logs/DiagnosticReports" / name).read_text(encoding="utf-8", errors="replace")
        summary = redact_crash_report(raw, secrets) or {"unparsed": True}
        (target / (Path(name).stem + ".redacted.json")).write_text(json.dumps(summary, indent=1, sort_keys=True, ensure_ascii=False), encoding="utf-8")


def reader_rows(report):
    return {row.get("provider"): row for row in report.get("readers", [])}


def run(args, host):
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        raise SystemExit("refusing to post input here: this tool is for GitHub-hosted runners only")
    out, home = Path(args.out), Path(args.home)
    out.mkdir(parents=True, exist_ok=True)
    home.mkdir(parents=True, exist_ok=False)
    Path(str(home) + "-fresh").mkdir(parents=True, exist_ok=False)
    app = Path(args.app)
    info = read_bundle(app)
    problems = check_bundle(info, args.source_sha)
    if problems:
        raise SystemExit("; ".join(problems))
    reported = cli_pin.run_helper_version(app / cli_pin.HELPER)
    if not re.fullmatch(r"modelplan [^\s]+\n", reported):
        raise SystemExit("invalid bundled helper version")
    provenance = cli_pin.cli_provenance(info, info["ModelPlanPublicSource"], reported.split()[1])
    if args.profile:
        seed = load_profile(args.profile)
    else:
        seed = acceptance_seed.load_scenario(json.loads(Path(args.seed).read_text(encoding="utf-8")), args.acceptance_case)
    walk_config = seed.get("walk", {})
    steps = dogfood_seed.select_steps(json.loads(Path(args.steps).read_text(encoding="utf-8"))["steps"], seed, args.language)
    facts = set_display(host)
    frame = facts["screens"][0]["frame"]
    cli, exe = app / "Contents/Helpers/modelplan", app / "Contents/MacOS" / info["CFBundleExecutable"]
    walkthrough = Walkthrough(host, app, out, steps, seed, (frame[2], frame[3]))
    walkthrough.facts = facts
    walkthrough.home = home
    walkthrough.finish = args.finish
    walkthrough.targets = dogfood_seed.targets_for(seed, args.language)
    if args.language != "en":
        walkthrough.launch_args = ("-AppleLanguages", "(%s)" % args.language)
    fresh = ({"check": "publication-fresh-profile", "status": "info", "detail": {"skipped": "walk.skipFreshProfile"}}
             if walk_config.get("skipFreshProfile") else fresh_profile_probe(host, walkthrough, exe, cli, Path(str(home) + "-fresh"), seed, out))
    # Public data only. Without it the cockpit has no faders, no HUD and no enlarged view.
    env = seed_profile(host, cli, home, seed, datetime.datetime.now(datetime.timezone.utc))
    if args.finish:
        seed_capture_preferences(home, args.finish, args.language)
    synced = host.run([str(cli), "sync"], env, timeout=130)
    checks = [fresh, outcome("publication-sync", synced.returncode == 0, {"exit": synced.returncode})]
    if seed.get("history") or seed.get("importSessions"):
        # A successful exit can still mean zero turns. Record what the actual bundled reader imported.
        imported = host.run([str(cli), "history", "--import", "--first-run", "--json", "--offline"], env, timeout=180)
        try:
            sources = json.loads(imported.stdout).get("sources", [])
        except ValueError:
            sources = []
        codex = next((row for row in sources if row["source"] == "codex"), {})
        turns = codex.get("turns", 0)
        checks.append(outcome("dogfood-history-import", imported.returncode == 0 and turns > 0,
                              {"exit": imported.returncode, "status": codex.get("status"), "codexTurns": turns}))
    if seed.get("resetEvents"):
        # Announced and confirmed reset news on top of the real public data (info: a changed publication format skips it).
        detail = dogfood_seed.add_reset_events(home / "Library/Caches/modelplan", seed["resetEvents"], datetime.datetime.now(datetime.timezone.utc))
        checks.append({"check": "dogfood-reset-events", "status": "info", "detail": detail})
    # Read after the reset news is added: this is the publication the app reads.
    walkthrough.published = published_models(host.run([str(cli), "publication", "--json", "--offline"], env, timeout=60))
    if walk_config.get("brightDesktop"):
        walkthrough.op_brightDesktop({})  # the whole walk on a light desktop, like the owner's
    try:
        checks.extend(walk_app(host, walkthrough, exe, cli, env, out))
    except Exception as error:  # Still write the manifest: the pictures so far are the evidence.
        checks.append(outcome("harness", False, {"error": "%s: %s" % (type(error).__name__, error)}))
    crashes = crash_reports(Path.home())
    checks.append(outcome("no-crash-report", not crashes, {"reports": crashes}))
    keep_crash_reports(Path.home(), crashes, out)
    # The session user name stays out of a public artifact even when it is only "runner".
    host_facts = {k: v for k, v in facts.items() if k != "sessionUser"}
    manifest = {"schemaVersion": 1, "profile": walk_config.get("profile", "synthetic"), "language": args.language,
                "finish": args.finish or "default", "sourceSHA": info.get("ModelPlanPublicSource"),
                **provenance, "artifact": args.artifact, "host": host_facts, "steps": walkthrough.results, "checks": checks}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1, sort_keys=True), encoding="utf-8")
    (out / "SUMMARY.md").write_text(summary(manifest), encoding="utf-8")
    shutil.rmtree(home, ignore_errors=True)
    shutil.rmtree(str(home) + "-fresh", ignore_errors=True)
    failed = failures(manifest)
    print("not passed: " + (", ".join(failed) or "none"), flush=True)
    print("report-only, not passed (D681): " + (", ".join(report_only_failures(manifest)) or "none"), flush=True)
    return 1 if failed else 0


def failures(manifest):
    """Steps that did not pass (a host that cannot walk a step skips it) and failed checks."""
    return ([r["step"] for r in manifest["steps"] if r["status"] not in ("pass", "skipped") and not r.get("reportOnly")]
            + [c["check"] for c in manifest["checks"] if c["status"] == "fail"])


def report_only_failures(manifest):
    """D681: rocket-only steps that did not pass. They are listed, never counted by failures()."""
    return [r["step"] for r in manifest["steps"] if r["status"] not in ("pass", "skipped") and r.get("reportOnly")]


def stop_stream(stream):
    if stream is None:
        return
    stream.terminate()
    try:
        stream.wait(timeout=5)
    except subprocess.TimeoutExpired:
        stream.kill()


def walk_app(host, walkthrough, exe, cli, env, out):
    checks = []
    with (out / "app.log").open("a", encoding="utf-8") as log:
        # A fresh profile opens the first-run page over the widget, so the first reading is timed from the step
        # that closes the page, not from launch.
        process, first_window, _ = launch_app(host, walkthrough, exe, env, log, wait_reading=False)
        detail = {"firstWindowSeconds": first_window}
        if walkthrough.first_start:
            detail.update(launch_details(host, process, exe, env, log))
        checks.append(outcome("launch", first_window is not None and process.poll() is None, detail))
        readings_expected = walkthrough.seed.get("walk", {}).get("readingsExpected", True)
        reading = {}
        if readings_expected:
            def time_first_reading():
                reading["seconds"] = await_reading(host, walkthrough, host.now(), process)
            walkthrough.after_step["first-run-done"] = time_first_reading
        walkthrough.walk_steps()
        if readings_expected:
            checks.append(outcome("reader-first-reading", reading.get("seconds") is not None, {"seconds": reading.get("seconds")}))
        else:
            checks.append(outcome("no-subscription-reading", walkthrough.is_absent("ax^:dock.subscription."), {}))
        if walkthrough.seed.get("walk", {}).get("readable"):
            readings, missing = readable_tiles(host, walkthrough)
            checks.append(outcome("readable-tiles", not missing, {"readings": readings, "missing": missing}))
        checks.append(outcome("alive-after-walk", process.poll() is None, {"exit": process.poll()}))
        code, report, seconds = doctor(host, cli, env)
        (out / "doctor-readers.json").write_text(json.dumps(report, indent=1, sort_keys=True), encoding="utf-8")
        checks.append(outcome("doctor-readers", code == 0 and bool(report.get("readers")),
                              {"exit": code, "seconds": seconds, "readers": len(report.get("readers", []))}))
        code, refreshed, seconds = doctor(host, cli, env, "--refresh")
        (out / "doctor-readers-refresh.json").write_text(json.dumps(refreshed, indent=1, sort_keys=True), encoding="utf-8")
        checks.append(outcome("reader-refresh-timing", code == 0 and seconds < 60,
                              {"exit": code, "seconds": seconds, "codex": reader_rows(refreshed).get("codex")}))
        before = widget_frame(walkthrough)
        code, forced = quit_app(host, walkthrough, process)
        checks.append(outcome("quit", code == 0 and not forced, {"exit": code, "forced": forced}))
        append_app_stderr(log)
        # A second open must not truncate the evidence from the first run of this profile.
        with (out / "restart-app.log").open("w", encoding="utf-8") as restart_log:
            checks.extend(restart_checks(host, walkthrough, exe, env, restart_log, before))
    return checks


def summary(manifest):
    lines = ["# Test build walkthrough", "", "Source `%s`, %s profile, %s." % (manifest["sourceSHA"], manifest.get("profile", "synthetic"), manifest.get("language", "en")), "",
             "| Step | Status | Reason |", "|---|---|---|"]
    lines += ["| %s | %s | %s |" % (r["step"], r["status"] + (" (report-only, D681)" if r.get("reportOnly") else ""), (r.get("reason") or "").replace("|", "/")) for r in manifest["steps"]]
    lines += ["", "| Check | Status | Detail |", "|---|---|---|"]
    lines += ["| %s | %s | `%s` |" % (c["check"], c["status"], json.dumps(c["detail"], sort_keys=True)[:300]) for c in manifest["checks"]]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for flag in ("app", "out", "home", "helper", "steps"):
        parser.add_argument("--" + flag, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--profile")
    source.add_argument("--seed", help="acceptance scenarios")
    parser.add_argument("--acceptance-case", help="case from seed-acceptance.json")
    parser.add_argument("--source-sha")
    parser.add_argument("--artifact")
    parser.add_argument("--language", default="en", choices=("en", "zh-Hans"))
    parser.add_argument("--finish", choices=("silver", "black"))
    args = parser.parse_args()
    if bool(args.seed) != bool(args.acceptance_case):
        parser.error("--seed and --acceptance-case must be used together")
    sys.exit(run(args, Host(args.helper)))


if __name__ == "__main__":
    main()
