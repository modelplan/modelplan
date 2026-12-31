# SPDX-License-Identifier: MIT
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1] / "walkthrough"
sys.path.insert(0, str(ROOT))
import walkthrough as w  # noqa: E402
import dogfood_seed as d  # noqa: E402

# The train's admitted Mac runner has no Go: there the tests that need it are skipped. The Linux job of ci.yml installs
# Go and is where they prove, so on Linux in GitHub Actions they run without it too, and fail (#3577).
needs_go = unittest.skipUnless(
    shutil.which("go") or (sys.platform == "linux" and os.environ.get("GITHUB_ACTIONS") == "true"),
    "requires Go to build the walkthrough engine")


class AcceptanceSeedTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = json.loads((ROOT / "seed-acceptance.json").read_text())
        cls.now = datetime.datetime.fromisoformat(cls.source["clock"].replace("Z", "+00:00"))

    def reading(self, scenario):
        seed = w.acceptance_seed.load_scenario(self.source, scenario)
        return w.codex_reading(seed, self.now, {"storeEpoch": "synthetic", "generation": 1})

    def test_distinct_reset_times_and_scoped_window(self):
        codex = self.reading("normal")
        self.assertEqual(codex["subscriptionRef"], "0000000000000030")
        self.assertEqual([window["resetsAt"] for window in codex["windows"]],
                         ["2026-11-04T13:00:00Z", "2026-11-08T12:00:00Z", "2026-11-04T18:00:00Z"])
        self.assertEqual(codex["windows"][2]["windowMinutes"], 1440)
        self.assertEqual(codex["windows"][2]["modelIds"], ["model-a"])
        self.assertIsNone(self.reading("unknown-reset")["windows"][0]["resetsAt"])
        reset = self.reading("extra-reset")["credits"]
        self.assertEqual(reset["count"], 1)
        self.assertEqual(reset["items"][0]["expiresAt"], "2026-11-05T12:00:00Z")

    def test_warning_reading_supports_the_shared_run_out_clock(self):
        five = self.reading("warning")["windows"][0]
        observed = datetime.datetime.fromisoformat(five["observedAt"].replace("Z", "+00:00"))
        reset = datetime.datetime.fromisoformat(five["resetsAt"].replace("Z", "+00:00"))
        elapsed = datetime.timedelta(minutes=five["windowMinutes"]) - (reset - observed)
        runs_out = observed + elapsed * (100 - five["usedPercent"]) / five["usedPercent"]
        self.assertEqual(runs_out, self.now + datetime.timedelta(minutes=30))

    def test_gap_and_exhausted_use_distinct_seeds(self):
        self.assertEqual(self.reading("exhausted")["windows"][0]["resetsAt"], "2026-11-04T13:00:00Z")
        self.assertEqual(self.reading("gap")["windows"][0]["resetsAt"], "2026-11-04T15:00:00Z")
        metered = self.reading("pay-as-you-go")["windows"][0]
        self.assertEqual(metered["usedPercent"], 100)
        self.assertTrue(metered["overageAllowed"])

    def test_where_rollouts_keep_the_four_observations_and_project_span(self):
        seed = w.acceptance_seed.load_scenario(self.source, "where")
        with tempfile.TemporaryDirectory() as home:
            paths = d.write_sessions(home, seed, self.now)
            rollouts = [[json.loads(line) for line in path.read_text().splitlines()] for path in paths]
        self.assertEqual(len(set(paths)), 4)
        tokens = [next(line["payload"]["info"]["total_token_usage"]["input_tokens"]
                       for line in rollout if line["payload"].get("type") == "token_count")
                  for rollout in rollouts]
        self.assertEqual(tokens, [8000, 6000, 4000, 2000])
        self.assertEqual(sum(tokens), 20000)
        self.assertEqual({Path(rollout[0]["payload"]["cwd"]).name for rollout in rollouts}, {"Workshop"})
        first = min(datetime.datetime.fromisoformat(rollout[0]["timestamp"].replace("Z", "+00:00")) for rollout in rollouts)
        last = max(datetime.datetime.fromisoformat(rollout[-1]["timestamp"].replace("Z", "+00:00")) for rollout in rollouts)
        self.assertEqual(last - first, datetime.timedelta(minutes=114))
        self.assertEqual(last, self.now - datetime.timedelta(minutes=5))

    def test_where_rollouts_stay_on_the_launch_day_after_midnight(self):
        seed = w.acceptance_seed.load_scenario(self.source, "where")
        self.addCleanup(time.tzset)
        with mock.patch.dict(os.environ):
            for zone in ("UTC", "Asia/Shanghai", "America/Los_Angeles"):
                os.environ["TZ"] = zone
                time.tzset()
                for clock in ("00:03", "00:30", "01:58", "12:00"):
                    now = datetime.datetime.fromisoformat("2026-11-04T" + clock).astimezone(datetime.timezone.utc)
                    for row in seed["sessions"]:
                        start = d.seed_session_start(row, now)
                        end = start + datetime.timedelta(seconds=d.rollout_seconds(row))
                        self.assertEqual({start.astimezone().date(), end.astimezone().date()},
                                         {now.astimezone().date()}, (zone, clock))
                        self.assertLessEqual(end, now, (zone, clock))

    def test_packaged_profiles_derive_count_and_codex_history_from_shared_source(self):
        normal = w.acceptance_seed.load_scenario(self.source, "normal")
        self.assertEqual(len(normal["declared"]), 3)
        self.assertEqual(len(w.acceptance_seed.load_scenario(self.source, "nine")["declared"]), 8)
        self.assertEqual(sum(row["inputTokens"] for row in normal["sessions"]), 9_000_000)
        self.assertEqual(sum(row["inputTokens"] for row in normal["sessions"] if row["localDay"] == 0), 3_000_000)
        off = w.acceptance_seed.load_scenario(self.source, "readers-off")
        self.assertTrue(off["readersOff"])
        self.assertNotIn("codex", off)
        self.assertFalse(off["walk"]["readingsExpected"])
        self.assertFalse(w.acceptance_seed.load_scenario(self.source, "empty")["readersOff"])
        self.addCleanup(time.tzset)
        with mock.patch.dict(os.environ):
            for zone in ("UTC", "Asia/Shanghai", "America/Los_Angeles"):
                os.environ["TZ"] = zone
                time.tzset()
                for clock in ("00:20", "06:00", "12:00", "23:50"):
                    now = datetime.datetime.fromisoformat("2026-11-04T" + clock).astimezone()
                    totals = {}
                    for row in normal["sessions"]:
                        start = d.seed_session_start(row, now)
                        end = start + datetime.timedelta(seconds=d.rollout_seconds(row))
                        self.assertLessEqual(end, now)
                        day = (end.astimezone().date() - now.date()).days
                        self.assertEqual(start.astimezone().date(), end.astimezone().date())
                        totals[day] = totals.get(day, 0) + row["inputTokens"]
                    self.assertEqual(totals, {-5: 4_000_000, -1: 2_000_000, 0: 3_000_000}, (zone, clock))
        hidden = w.acceptance_seed.load_scenario(self.source, "hidden")
        self.assertEqual(hidden["files"][0]["json"]["settings"]["subscriptions"]["hiddenIDs"],
                         [hidden["codex"]["subscriptionRef"]])

    @needs_go
    def test_engine_members_follow_manifest_order(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cli = root / "modelplan"
            subprocess.run(["go", "build", "-buildvcs=false", "-o", str(cli), "./cmd/modelplan"],
                           cwd=ROOT.parents[3] / "cli", check=True, timeout=300)
            for scenario, case in self.source["cases"].items():
                with self.subTest(scenario=scenario):
                    home = root / scenario
                    seed = w.acceptance_seed.load_scenario(self.source, scenario)
                    host = w.Host(None)
                    # Linux uses XDG for the cache; the walkthrough writes the macOS layout.
                    if sys.platform != "darwin":
                        (home / ".cache").mkdir(parents=True)
                        (home / ".cache/modelplan").symlink_to(home / "Library/Caches/modelplan", target_is_directory=True)
                    env = w.seed_profile(host, cli, home, seed, datetime.datetime.now(datetime.timezone.utc))
                    projection = self.engine_projection(cli, env)
                    members = {}
                    for row in projection["rows"]:
                        if "dock" not in row["surfaces"]:
                            continue
                        for account in row["accounts"]:
                            key = account.get("subscriptionRef") or row["id"] + "#" + account["route"]
                            self.assertNotIn(key, members)
                            members[key] = row["name"]["en"]

                    settings_file = home / "Library/Application Support/ModelPlan/settings.json"
                    saved = json.loads(settings_file.read_text())["settings"] if settings_file.exists() else {}
                    preferences = saved.get("subscriptions", {})
                    order = preferences.get("order", [])
                    # D244: saved member keys come first, followed by unlisted members in engine order.
                    ordered = sorted(members, key=lambda key: order.index(key) if key in order else len(order))
                    expected = [] if case.get("pending") else self.source["accounts"][:case["accountCount"]]
                    self.assertEqual([members[key] for key in ordered], [account["name"] for account in expected])
                    hidden = set(preferences.get("hiddenIDs", []))
                    self.assertEqual([members[key] for key in ordered if key not in hidden],
                                     [account["name"] for index, account in enumerate(expected)
                                      if index != case.get("hiddenIndex")])

    @needs_go
    def test_the_walked_homes_agree_with_the_reminder_limit(self):
        """#4347: j-alert-open waits for an unread reminder, so each home that walks it must give one under the engine's own
        limit (projectUnread in cli/internal/appserver/unread.go)."""
        # Each reading of the home's verified account, in percent left, and whether the engine calls it critical.
        readings = {
            "synthetic": {63: False, 41: False, 20: True},  # 41 stays in the Deck's list, read (#4206)
            "dogfood": {15: True, 59: False},
        }
        steps = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
        self.assertEqual({path.stem for path in PROFILES.glob("*.json") if "j-alert-open" in
                          [step["id"] for step in d.select_steps(steps, profile(path.stem), "en")]}, set(readings))
        with tempfile.TemporaryDirectory() as directory:
            cli = Path(directory) / "modelplan"
            subprocess.run(["go", "build", "-buildvcs=false", "-o", str(cli), "./cmd/modelplan"],
                           cwd=ROOT.parents[3] / "cli", check=True, timeout=300)
            for name, expected in readings.items():
                with self.subTest(profile=name):
                    home = Path(directory) / name
                    home.mkdir()
                    env = w.seed_profile(w.Host(None), cli, home, profile(name), datetime.datetime.now(datetime.timezone.utc))
                    env["XDG_CACHE_HOME"] = str(home / "Library/Caches")  # Linux finds the macOS cache layout here
                    projection = self.engine_projection(cli, env, "unreadRecordsV1")
                    critical = {(record["source"], record["subscriptionRef"], record["windowId"])
                                for record in projection["unread"]["records"] if record["severity"] == "critical"}
                    self.assertEqual({window["remainingPercent"]:
                                          (row["id"], account["subscriptionRef"], window["id"]) in critical
                                      for row in projection["rows"] if "dock" in row["surfaces"]
                                      for account in row["accounts"] if account.get("subscriptionRef")
                                      for window in account["windows"] if window["current"]}, expected)

    def engine_projection(self, cli, env, *capabilities):
        with subprocess.Popen([str(cli), "app-server", "--offline"], env=env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as server:
            try:
                requests = [
                    ("initialize", {"sessionId": "acceptance-order", "protocolVersion": "1.0",
                                    "appVersion": "test", "capabilities": ["rows", *capabilities]}),
                    ("rows/subscribe", {}),
                ]
                for index, (method, params) in enumerate(requests, 1):
                    body = json.dumps({"jsonrpc": "2.0", "id": index, "method": method, "params": params})
                    server.stdin.write((body + "\n").encode())
                    deadline = time.monotonic() + 10
                    while True:
                        self.assertTrue(select.select([server.stdout], [], [], max(0, deadline - time.monotonic()))[0],
                                        method)
                        line = server.stdout.readline()
                        self.assertTrue(line, method + " closed stdout")
                        reply = json.loads(line)
                        if reply.get("id") == index:
                            break
                    self.assertIn("result", reply, reply)
                return reply["result"]["data"]["projection"]
            finally:
                server.stdin.close()
                try:
                    server.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    server.kill()


def widget(x=0.0, y=100.0, side=56.0):
    return {
        "role": "AXWindow", "frame": [x, y, side, 26 + 2 * side + 2], "children": [
            {"id": "dock.ignition", "frame": [x + 4, y + 4, side - 8, 18]},
            {"id": "dock.subscription.a", "label": "A", "role": "AXButton", "value": "50%",
             "frame": [x, y + 26, side, side]},
            {"id": "dock.subscription.b", "label": "B", "role": "AXButton", "value": "20%",
             "frame": [x, y + 28 + side, side, side]},
        ],
    }


def widget_png(drawn, side=56, scale=1, badge=False, unit=False, erased=False):
    """Invent two quota tiles with a bright mark, lamp and bar even when the figures are blank.

    A badge stands where TEQuotaInk.badge puts it: after the figure and its unit, or at the figure's place without them.
    `erased` removes only the digits of the drawn tiles: their unit and badge stay in place.
    """
    # The number's left edge and baseline, then the badge's width and height, of TEWidgetTileLayout.
    left, baseline, plate_width, plate_height = {48: (5, 35, 8, 10), 56: (6, 41, 10, 12), 64: (7, 47, 10, 14)}[side]
    width, height = side * scale, (28 + 2 * side) * scale
    rows = []
    for y in range(height):
        line = bytearray()
        for x in range(width):
            px = x // scale
            py = y // scale - 26
            tile, py = divmod(py, side + 2)
            bright = (6 <= px < 24 and 5 <= py < 23 or 48 <= px < 51 and 4 <= py < 7
                      or 6 <= px < side - 6 and baseline + 4 <= py < baseline + 7)
            # Two digits, then a unit of two dots and a slash.
            fx, fy = px - left, py - baseline
            digits = tile in drawn and not erased and -11 <= fy < -1 and (fx in (3, 4, 9, 10) or 7 <= fx < 17 and fy == -7)
            unit_at = 18 if tile in drawn else 1
            percent = unit and 0 <= fx - unit_at < 8 and -8 <= fy < 0 and (
                abs(fx - unit_at + fy + 8) <= 1 or (fx - unit_at < 3 and fy < -5) or (fx - unit_at >= 5 and fy >= -3))
            if digits or percent:
                bright = True
            plate_at = (28 if tile in drawn else 0) if unit else (19 if tile in drawn else 0)
            if badge and 0 <= fx - plate_at < plate_width and 2 - plate_height <= fy < 2:
                # The dark "!" stands on the baseline, inside the light plate.
                bright = not (fx - plate_at in (plate_width // 2 - 1, plate_width // 2) and (-8 <= fy < -3 or -2 <= fy < 0))
            line.extend(b"\xef\xef\xef" if bright else b"\x20\x22\x24")
        rows.append(b"\0" + line)

    def chunk(kind, body):
        return w.struct.pack(">I", len(body)) + kind + body + w.struct.pack(">I", w.zlib.crc32(kind + body))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", w.struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", w.zlib.compress(b"".join(rows))) + chunk(b"IEND", b""))


class DragStripTests(unittest.TestCase):
    """G3-43: the drag starts inside the app's title drag region, whatever the window scale and shape."""
    def start(self, frame):
        window = {"role": "AXWindow", "title": "ModelPlan Cockpit", "frame": frame, "children": []}
        host = FakeHost(tree={"windows": [window]})
        walk = w.Walkthrough.__new__(w.Walkthrough)
        walk.host = host
        walk.need = lambda target: window
        walk.op_dragStrip({"window": "x", "by": [-320, 40]})
        return next(call for call in host.calls if call[0] == "down")[1:]

    def test_point_is_inside_the_te_drag_region_at_any_scale(self):
        for scale in (1.0, 0.85, 0.75):
            x, y = self.start([300, 120, 580 * scale, 528 * scale])
            self.assertAlmostEqual((x - 300) / scale, 100)
            self.assertAlmostEqual((y - 120) / scale, 32)


class FakeHost:
    def __init__(self, tree=None, windows=(), stats=None):
        self.tree, self.windows, self.calls, self.clock = tree or {}, list(windows), [], 0.0
        self.stats = stats or {"colours": 500, "dominantShare": 0.4}
        self.share = 0.0

    def helper(self, *arguments):
        self.calls.append(arguments)
        if arguments[0] == "tree":
            return json.loads(json.dumps(self.tree))
        if arguments[0] == "windows":
            return self.windows
        if arguments[0] == "stats":
            return self.stats
        if arguments[0] == "press":
            return {"pressed": True}
        if arguments[0] == "diff":
            return {"changedShare": self.share}
        return {}

    def capture(self, path, rect=None):
        Path(path).write_bytes(b"png")

    def capture_window(self, path, window_id):
        self.calls.append(("capture_window", window_id))
        Path(path).write_bytes(b"png")

    def sleep(self, seconds):
        self.clock += seconds

    def now(self):
        self.clock += 0.01
        return self.clock


def walker(host, out, steps):
    walk = w.Walkthrough(host, "App.app", out, steps, {}, (1000, 800))
    walk.pid = 42
    return walk


class Targets(unittest.TestCase):
    TREE = {"windows": [{"role": "AXWindow", "frame": [0, 0, 100, 100], "children": [
                {"id": "a", "label": "Close", "frame": [1, 2, 3, 4]},
                {"id": "closed", "frame": [0, 768, 0, 0]}]}],
            "extras": {"children": [{"role": "AXMenuBarItem", "frame": [700, 0, 60, 24]}]}}

    def test_kinds(self):
        self.assertEqual(w.resolve(self.TREE, "ax:a")["id"], "a")
        self.assertEqual(w.resolve(self.TREE, "label:Close")["id"], "a")
        self.assertEqual(w.resolve(self.TREE, "status-item")["frame"], [700, 0, 60, 24])
        self.assertEqual(w.resolve(self.TREE, "window-of:ax:a")["role"], "AXWindow")

    def test_label_prefix_and_contains(self):
        self.assertEqual(w.resolve(self.TREE, "label^:Clo")["id"], "a")
        self.assertEqual(w.resolve(self.TREE, "label~:los")["id"], "a")
        self.assertIsNone(w.resolve(self.TREE, "label^:los"))

    def test_prefix_and_contains_also_match_the_title(self):
        tree = {"windows": [{"role": "AXWindow", "frame": [0, 0, 100, 100], "children": [
            {"id": "all", "label": "All · Shortcut key 0", "title": "Shortcut key 0", "frame": [1, 2, 3, 4]}]}]}
        for target in ("label:Shortcut key 0", "label^:Shortcut", "label~:key 0", "label^:All", "label~:Shortcut key 0"):
            self.assertEqual(w.resolve(tree, target)["id"], "all", target)

    def test_usage_press_records_only_the_walked_window_and_keeps_the_timestamps(self):
        class Recorder(FakeHost):
            def helper(self, *args):
                result = super().helper(*args)
                return {"frames": [0.0, 0.016, 0.032]} if args[0] == "recordKeyPress" else result

        with tempfile.TemporaryDirectory() as out:
            host = Recorder(self.TREE, [{"id": 12, "onScreen": True, "bounds": [0, 0, 100, 100]}])
            run = walker(host, Path(out), [])
            run.op_recordKeyPress({"target": "ax:a"})
            self.assertEqual(host.calls[-1], ("recordKeyPress", 42, 12, 1, 2, 3, 4, Path(out)))
            self.assertEqual(run.measures["usagePress"]["frames"], [0.0, 0.016, 0.032])
            host.windows = []
            with self.assertRaisesRegex(w.WalkthroughError, "no Deck window"):
                run.op_recordKeyPress({"target": "ax:a"})

    def test_click_first_takes_the_first_target_on_screen_and_fails_when_none_is(self):
        run = w.Walkthrough(FakeHost(tree=self.TREE), "App.app", "out", [], {}, (1000, 800))
        run.op_clickFirst({"targets": ["label:Nope", "label:Close"]})
        self.assertEqual(run.host.calls[-1][0], "click")
        with self.assertRaises(w.WalkthroughError):
            run.op_clickFirst({"targets": ["label:Nope"]})

    def test_click_along_clicks_dx_right_of_the_row_edge_on_its_centre(self):
        tree = {"windows": [{"role": "AXWindow", "frame": [0, 0, 900, 900], "children": [
            {"id": "row", "label": "x", "frame": [32, 500, 28, 20]}]}]}
        run = w.Walkthrough(FakeHost(tree=tree), "App.app", "out", [], {}, (1000, 800))
        run.op_clickAlong({"target": "ax:row", "dx": 110})
        self.assertEqual(run.host.calls[-1][:3], ("click", 142, 510))

    def test_a_closed_menu_item_exists_but_is_not_on_screen(self):
        self.assertIsNone(w.resolve(self.TREE, "ax:closed"))
        self.assertEqual(len(w.resolve_all(self.TREE, "ax:closed")), 1)

    def test_unknown_kind_is_an_error_not_a_miss(self):
        with self.assertRaises(w.WalkthroughError):
            w.resolve(self.TREE, "nonsense:x")


class WidgetTargets(unittest.TestCase):
    def test_settings_web_area_cannot_resolve_as_the_deck_window(self):
        web = {"role": "AXWebArea", "label": "ModelPlan Cockpit", "frame": [30, 40, 456, 416]}
        settings = {"role": "AXWindow", "title": "ModelPlan Settings", "frame": web["frame"], "children": [web]}
        deck = {"role": "AXWindow", "title": "ModelPlan", "frame": [700, 40, 580, 528], "children": [web]}
        self.assertIsNone(w.resolve({"windows": [settings]}, w.DECK_WINDOW))
        self.assertIs(w.resolve({"windows": [settings, deck]}, w.DECK_WINDOW), deck)

    def test_settings_ready_target_requires_the_navigation_key_in_settings(self):
        target = next(s for s in DogfoodSeed.STEPS if s["id"] == "settings-window")["actions"][3]["target"]
        key = {"id": "section-subs", "role": "AXButton", "frame": [10, 10, 144, 28]}
        window = {"role": "AXWindow", "title": "Settings", "frame": [0, 0, 200, 240], "children": []}
        other = dict(window, title="ModelPlan", children=[key])
        tree = {"windows": [other, window]}
        self.assertIsNone(w.resolve(tree, target))
        window.update(title="设置", children=[key])
        self.assertIs(w.resolve(tree, target), key)
        window.update(title="Subscriptions", children=[dict(key, id="section-general"), key])
        self.assertIs(w.resolve(tree, target), key)
        self.assertIsNone(w.resolve(tree, "subscriptions-window"))

    def test_te_top_key_resolves_widget_window_and_tiles_in_order(self):
        tree = {"windows": [widget()]}
        self.assertEqual(w.resolve(tree, w.WIDGET_WINDOW)["frame"], [0, 100, 56, 140])
        self.assertEqual([tile["label"] for tile in w.tile_order(tree)], ["A", "B"])

class Bundle(unittest.TestCase):
    INFO = {"CFBundleExecutable": w.APP_EXECUTABLE, "ModelPlanCockpitEntryEnabled": True, "ModelPlanPublicSource": "a" * 40}

    def test_owner_test_package_passes(self):
        self.assertEqual(w.check_bundle(self.INFO, "a" * 40), [])

    def test_release_package_and_wrong_source_are_refused(self):
        self.assertTrue(w.check_bundle({**self.INFO, "ModelPlanCockpitEntryEnabled": False}, None))
        # D57: a pre-rename owner test build is still walkable; any other executable is refused.
        self.assertEqual(w.check_bundle({**self.INFO, "CFBundleExecutable": "ModelPlanCommunity"}, "a" * 40), [])
        self.assertTrue(w.check_bundle({**self.INFO, "CFBundleExecutable": "Other"}, "a" * 40))
        self.assertTrue(w.check_bundle(self.INFO, "b" * 40))


PROFILES = ROOT.parents[2] / "tests/shared/used-profiles/walkthrough"
QUOTA = ".config/modelplan/local.json"
ACCOUNT = "Library/Caches/modelplan/observed/codex-account.json"


def profile(name):
    return w.load_profile(PROFILES / (name + ".json"))


def files(seed):
    document = json.loads(seed["profile_path"].read_text(encoding="utf-8"))
    return {path.removeprefix("home/"): value for path, value in document["files"].items()}


def written_home(test, seed, now):
    directory = tempfile.TemporaryDirectory()
    test.addCleanup(directory.cleanup)
    home = Path(directory.name)

    class Recording(FakeHost):
        def run(self, command, env=None, stdin=None, timeout=None):
            if command[2] == "grant":
                self.present = {path for path in files(seed) if (home / path).exists()}
                self.allow = json.loads(stdin)["allow"]
            return argparse.Namespace(returncode=0, stdout=json.dumps(
                {"storeEpoch": "e", "generation": 3, "consentTextVersion": "v"}), stderr="")

    host = Recording()
    w.seed_profile(host, "cli", home, seed, now)
    return home, host


class Seed(unittest.TestCase):
    NOW = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
    SEED = profile("synthetic")

    @needs_go
    def test_declared_shape(self):
        value = json.loads((written_home(self, self.SEED, self.NOW)[0] / QUOTA).read_text())
        self.assertEqual(len(value["plans"]), len(value["windows"]))
        self.assertTrue(all(p["planId"].startswith("synthetic-") for p in value["plans"]))
        self.assertEqual(value["windows"][0]["observedAt"], "2025-12-31T23:59:45Z")

    @needs_go
    def test_codex_reading_binds_the_granted_consent(self):
        value = json.loads((written_home(self, self.SEED, self.NOW)[0] / ACCOUNT).read_text())
        self.assertEqual(value["admission"], {"storeEpoch": "e", "generation": 3, "scope": "codex.runtime_usage"})
        self.assertEqual(value["windows"][0]["usedPercent"], 37)

    @needs_go
    def test_used_profiles_write_the_old_seed_homes(self):
        # Captured from seed_profile at 71ee8d488 with this clock and consent response; synthetic and keychain have since
        # gained one Codex window (#4347).
        # Compare the entire tree, ignoring JSON serialization and the temporary HOME.
        now = datetime.datetime(2026, 11, 27, 9, tzinfo=datetime.timezone.utc)
        expected = {
            "synthetic": "788b2868c1d33e37989e43e4b474e48c6cdd9b0d233d079421783086e1cd9c5a",
            "dogfood": "c1d769998b04ad084a30fc4029e89f363a23db0dd32dc190161f303a9b550bdf",
            "keychain": "aa6f8c8a987a3d756885bde8ed6624c5cc111c1c29fd691a733c82082e6471b2",
        }
        for name, digest in expected.items():
            with self.subTest(profile=name):
                home, host = written_home(self, profile(name), now)
                self.assertEqual(host.allow, ["codex.runtime_usage"] + ([
                    "codex.local_history", "claude.account_usage.saved_login", "kiro.runtime_usage",
                    "antigravity.runtime_usage"] if name == "dogfood" else []))
                entries = {}
                for path in sorted(home.rglob("*")):
                    relative = str(path.relative_to(home))
                    if path.is_dir():
                        entries[relative] = None
                        continue
                    text = path.read_text(encoding="utf-8").replace(str(home), "{{home}}")
                    if path.suffix == ".jsonl":
                        # The UUID hashes the absolute cwd. Check it before normalizing the path-dependent value.
                        session_id = json.loads(text.splitlines()[0])["payload"]["id"]
                        self.assertTrue(relative.endswith("-" + session_id + ".jsonl"))
                        text = text.replace(session_id, "UUID")
                        # Two sessions can start in the same second.
                        relative = relative.replace(session_id, hashlib.sha256(text.encode()).hexdigest())
                    self.assertNotIn(relative, entries)
                    entries[relative] = [os.access(path, os.X_OK), json.loads(text) if path.suffix == ".json" else text]
                self.assertEqual(hashlib.sha256(json.dumps(entries, sort_keys=True).encode()).hexdigest(), digest)

    def test_child_gets_the_synthetic_home_and_nothing_else_of_the_runner(self):
        env = w.child_environment(Path("profile"))
        self.assertEqual(set(env), {"HOME", "CFFIXED_USER_HOME", "TMPDIR", "PATH", "LANG"})
        self.assertEqual(env["HOME"], env["CFFIXED_USER_HOME"])


class DogfoodSeed(unittest.TestCase):
    """walkthrough/dogfood.json (owner build 6, 2026-11-27): realistic data, a step subset in zh-Hans and en."""
    NOW = datetime.datetime(2026, 11, 27, 9, 0, tzinfo=datetime.timezone.utc)
    SEED = profile("dogfood")
    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
    STRINGS = ROOT.parents[2] / "cockpit/src/strings/te"

    @needs_go
    def test_realistic_shape(self):
        home, _ = written_home(self, self.SEED, self.NOW)
        codex = json.loads((home / ACCOUNT).read_text())
        self.assertEqual(codex["plan"], "prolite")  # Pro 100
        self.assertEqual(codex["credits"]["count"], len(codex["credits"]["items"]))
        self.assertTrue(codex["credits"]["identityObserved"] and all(re.fullmatch("[0-9a-f]{64}", i["id"]) for i in codex["credits"]["items"]))
        self.assertEqual(codex["usageCredits"]["balance"], 1865)
        self.assertEqual({x["resetMode"] for x in codex["windows"]}, {"fixed"})
        quota = json.loads((home / QUOTA).read_text())
        self.assertEqual({x["kind"] for x in quota["windows"]}, {"five_hour", "weekly", "monthly"})
        self.assertEqual(quota["resetCards"][0]["expiresAt"], "2026-11-28T15:00:00Z")
        models = {s["model"] for s in self.SEED["sessions"]} | {m["model"] for m in self.SEED["history"]["models"]}
        self.assertGreaterEqual(len(models - {"codex-auto-review"}), 4)
        self.assertIn("codex-auto-review", models)

    @needs_go
    def test_seed_files_exist_before_the_consent_grant(self):
        """1298-1: the grant answers unknown_tool for a scope whose tool the detector cannot find yet."""
        home, host = written_home(self, self.SEED, self.NOW)
        self.assertEqual(host.present, set(files(self.SEED)))
        self.assertIn("antigravity.runtime_usage", host.allow)
        self.assertTrue((home / ".gemini/antigravity").is_dir())  # the detector's Antigravity signal

    def test_old_seed_shape_is_unchanged(self):
        seed = profile("synthetic")
        self.assertNotIn("resetCards", files(seed)[QUOTA])
        self.assertNotIn("credits", files(seed)[ACCOUNT])
        self.assertEqual([s["id"] for s in d.select_steps(self.STEPS, seed, "en")], [s["id"] for s in self.STEPS if not s.get("profiles")])

    def test_step_subset_keeps_its_requirements_and_order(self):
        chosen = d.select_steps(self.STEPS, self.SEED, "zh-Hans")
        ids = [s["id"] for s in chosen]
        self.assertEqual(set(ids), set(self.SEED["walk"]["only"]))
        for index, step in enumerate(chosen):
            self.assertTrue(set(step.get("requires", [])) <= set(ids[:index]), step["id"])
        self.assertLess(ids.index("d-freshen"), ids.index("cockpit-open"))

    def test_retarget_uses_the_te_page_and_tour_labels(self):
        chosen = {s["id"]: s for s in d.select_steps(self.STEPS, self.SEED, "zh-Hans")}
        heading = {"within": "window:ModelPlan", "match": "role:AXHeading"}
        self.assertEqual(chosen["j-page-breakdown"]["checks"],
                         [{"on": "label:去向"}, {"opened": "label^:去向 · "},
                          {"nonblank": {"target": "label^:去向 · ",
                                        "orText": {"within": "window:ModelPlan", "match": "value:没有项目记录"}}},
                          {"anyOf": [{"opened": {"within": heading, "match": "value~:个会话"}},
                                     {"opened": {"within": "window:ModelPlan", "match": "value:没有项目记录"}}]}])
        self.assertEqual(chosen["j-page-subscription"]["checks"][-2:],
                         [{"opened": {"within": heading, "match": "title^:7天"}},
                          {"absent": {"within": heading, "match": "value~:个会话"}}])
        self.assertEqual(chosen["j-alert-open"]["actions"][0]["target"],
                         {"within": w.DECK_WINDOW, "match": ["ax:key-alert", "label:提醒", "label^:提醒 · "]})
        self.assertEqual(chosen["settings-window"]["checks"][0], {"opened": "settings-window"})
        self.assertEqual(chosen["settings-window"]["actions"][3]["target"],
                         {"within": "settings-window", "match": "ax:section-subs"})
        self.assertEqual(chosen["subscriptions-window"]["actions"][2]["target"],
                         {"within": "settings-window", "match": "label:接入…"})
        self.assertEqual(chosen["deck-range-30d"]["checks"][0], {"anyOf": [
            {"valueIs": {"target": {"within": w.DECK_WINDOW, "match": "ax:range-lever"}, "value": "30天"}},
            {"on": {"within": w.DECK_WINDOW, "match": "label:30天"}},
        ]})
        self.assertIn({"opened": {"within": "ax:te.glance", "match": "label^:提醒"}}, chosen["glance-open"]["checks"])
        self.assertEqual(chosen["subscriptions-window"]["actions"][-2]["target"],
                         {"within": "settings-window", "match": "label:接入…"})
        self.assertEqual(chosen["tour-2"]["actions"][0]["target"], "label:第 1 步，共 5 步")
        self.assertEqual(chosen["tour-done"]["actions"][0]["target"], "label:Enter 完成")
        self.assertIn("重放导览", (self.STRINGS / "tour.ts").read_text(encoding="utf-8"))

    def test_2578_walk_enters_and_finishes_the_current_five_step_tour(self):
        # The product starts directly at Step 1 (#1912, #1975). Model the live AX
        # progress image and buttons, including a single Finish on step 5.
        frame = [250, 100, 580, 528]
        for language, progress, next_label, skip_label, finish_label, quota in (
            ("en", "Step {} of 5", "→ Next", "Esc Skip", "Enter Finish", "Quota"),
            ("zh-Hans", "第 {} 步，共 5 步", "→ 下一步", "Esc 跳过", "Enter 完成", "额度"),
        ):
            with self.subTest(language=language), tempfile.TemporaryDirectory() as out:
                class TourHost(FakeHost):
                    def __init__(self):
                        super().__init__()
                        self.page = 1
                        self.visited = [1]
                        self.windows = [{"id": 7, "onScreen": True, "bounds": frame}]
                        self.render()

                    def render(self):
                        if self.page <= 5:
                            children = [
                                {"role": "AXImage", "label": progress.format(self.page), "frame": [300, 300, 100, 20]},
                                {"role": "AXButton", "label": finish_label if self.page == 5 else next_label,
                                 "frame": [300, 340, 100, 30]},
                            ]
                            if self.page < 5:
                                children.append({"role": "AXButton", "label": skip_label,
                                                 "frame": [420, 340, 100, 30]})
                        else:
                            children = [{"role": "AXButton", "label": quota, "frame": [300, 540, 100, 30]}]
                        self.tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan",
                                                  "frame": frame, "children": children}]}

                    def helper(self, *args):
                        if args[0] == "click" and args[1:] == (350, 355):
                            self.page += 1
                            self.visited.append(self.page)
                            self.render()
                        return super().helper(*args)

                host = TourHost()
                journey = [step for step in d.select_steps(self.STEPS, self.SEED, language)
                           if step["id"] == "cockpit-open" or step["id"].startswith("tour-")]
                records = walker(host, Path(out), journey).walk_steps()
                self.assertEqual([(r["step"], r["status"]) for r in records],
                                 [(step["id"], "pass") for step in journey], records)
                self.assertEqual(host.visited, [1, 2, 3, 4, 5, 6])

    def test_zh_quit_title_is_the_apps_menu_item(self):
        """ghglm-1298-1: the zh-Hans status menu says 退出 ModelPlan (EngineRowsText.quit)."""
        swift = (ROOT.parents[1] / "ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsText.swift").read_text(encoding="utf-8")
        english, chinese = re.search(r'static let quit = SettingsText\("([^"]+)", "([^"]+)"\)', swift).groups()
        self.assertEqual(self.SEED["walk"]["targets"]["zh-Hans"]["title:" + english], "title:" + chinese)

    def zh_walker(self, tree, out):
        walk = walker(FakeHost(tree), out, [])
        walk.targets = d.targets_for(self.SEED, "zh-Hans")
        return walk

    def test_zh_quit_presses_the_localized_menu_item(self):
        """ghglm-1298-1: quit (and the restart's quit) press 退出 ModelPlan in zh-Hans, so the app is not signalled."""
        class Process:
            def poll(self):
                return 0
        tree = {"windows": [], "extras": {"children": [{"id": "status-item", "frame": [800, 0, 20, 20]}]}}
        with tempfile.TemporaryDirectory() as out:
            walk = self.zh_walker(tree, out)
            self.assertEqual(w.quit_app(walk.host, walk, Process()), (0, False))
            presses = [c for c in walk.host.calls if c[0] == "press"]
            self.assertEqual(presses, [("press", 42, "title", "退出 ModelPlan")])
            english = walker(FakeHost(tree), out, [])
            w.quit_app(english.host, english, Process())
            self.assertEqual([c for c in english.host.calls if c[0] == "press"], [("press", 42, "title", "Quit ModelPlan")])

    def test_te_walk_covers_the_widget_and_tour_on_all_legs(self):
        synthetic = profile("synthetic")
        for seed, language in ((synthetic, "en"), (self.SEED, "en"), (self.SEED, "zh-Hans")):
            steps = {s["id"]: s for s in d.select_steps(self.STEPS, seed, language)}
            self.assertTrue({"widget-rest", "widget-hover", "tile-card-map", "popup-card", "card-pointer-away",
                             "widget-collapse", "widget-reveal", "widget-size-S", "widget-size-M", "widget-size-L",
                             "tour-1", "tour-2", "tour-3", "tour-4", "tour-5", "tour-6", "tour-done"} <= steps.keys())
            self.assertFalse({"shutter-closed", "faders", "porthole-open"} & steps.keys())
            rest = steps["widget-rest"]
            self.assertEqual(rest["shot"]["window"], w.WIDGET_WINDOW)
            with tempfile.TemporaryDirectory() as out:
                window = widget()
                host = FakeHost({"windows": [window]}, windows=[{"id": 7, "onScreen": True, "bounds": window["frame"]}])
                host.capture_window = lambda path, _: path.write_bytes(widget_png({0, 1}))
                record = walker(host, Path(out), [rest]).walk_steps()[0]
                self.assertEqual(record["status"], "pass", record)

    def test_widget_rest_requires_strokes_on_each_seeded_quota_tile(self):
        rest = next(s for s in self.STEPS if s["id"] == "widget-rest")
        window = widget(x=12, y=100)
        first = window["children"][1]
        del first["value"]
        first["label"] = "A, 5-hour quota 50% left"
        with tempfile.TemporaryDirectory() as out:
            host = FakeHost({"windows": [window]}, windows=[{"id": 7, "onScreen": True, "bounds": window["frame"]}])
            for drawn, status in ((set(), "fail"), ({0}, "fail"), ({0, 1}, "pass")):
                host.capture_window = lambda path, _: path.write_bytes(widget_png(drawn, scale=2))
                record = walker(host, Path(out), [rest]).walk_steps()[0]
                self.assertEqual(record["status"], status, record)
                self.assertEqual(len(record["measures"]["figureStrokeArea"]), 2)
                if status == "fail":
                    self.assertIn("no visible figure on", record["reason"])
                    self.assertIn("dock.subscription.b", record["reason"])

    def test_widget_rest_does_not_take_a_badge_or_a_unit_for_a_figure(self):
        rest = next(s for s in self.STEPS if s["id"] == "widget-rest")
        with tempfile.TemporaryDirectory() as out:
            for side in (48, 56, 64):
                window = widget(side=float(side))
                host = FakeHost({"windows": [window]}, windows=[{"id": 7, "onScreen": True, "bounds": window["frame"]}])
                for scale in (1, 2):
                    for unit in (False, True):
                        for drawn, status in ((set(), "fail"), ({0, 1}, "pass")):
                            host.capture_window = lambda path, _: path.write_bytes(
                                widget_png(drawn, side, scale, badge=True, unit=unit))
                            record = walker(host, Path(out), [rest]).walk_steps()[0]
                            self.assertEqual(record["status"], status, (side, scale, unit, record))
                            if status == "fail":
                                self.assertIn("no visible figure on", record["reason"])

    def test_widget_rest_does_not_take_a_unit_left_in_its_place_for_a_figure(self):
        rest = next(s for s in self.STEPS if s["id"] == "widget-rest")
        with tempfile.TemporaryDirectory() as out:
            for side in (48, 56, 64):
                window = widget(side=float(side))
                host = FakeHost({"windows": [window]}, windows=[{"id": 7, "onScreen": True, "bounds": window["frame"]}])
                for scale in (1, 2):
                    for badge in (False, True):
                        for erased, status in ((True, "fail"), (False, "pass")):
                            host.capture_window = lambda path, _: path.write_bytes(
                                widget_png({0, 1}, side, scale, badge=badge, unit=True, erased=erased))
                            record = walker(host, Path(out), [rest]).walk_steps()[0]
                            self.assertEqual(record["status"], status, (side, scale, badge, record))
                            if status == "fail":
                                self.assertIn("no visible figure on", record["reason"])

    def test_profile_actions_filter_nested_actions(self):
        actions = [{"op": "a"}, {"op": "when", "then": [{"op": "b", "profiles": ["dogfood"]}, {"op": "c"}]}, {"op": "d", "profiles": ["synthetic"]}]
        self.assertEqual(d.profile_actions(actions, "synthetic"), [{"op": "a"}, {"op": "when", "then": [{"op": "c"}]}, {"op": "d", "profiles": ["synthetic"]}])
        self.assertEqual(d.profile_actions(actions, "dogfood"), [{"op": "a"}, {"op": "when", "then": [{"op": "b", "profiles": ["dogfood"]}, {"op": "c"}]}])

    def test_collapse_remembers_the_current_placement_and_captures_the_localized_edge(self):
        steps = {s["id"]: s for s in d.select_steps(self.STEPS, self.SEED, "zh-Hans")}
        collapsed = steps["widget-collapse"]
        self.assertEqual(collapsed["actions"][0], {"op": "remember", "target": w.WIDGET_WINDOW})
        self.assertEqual(collapsed["shot"]["window"], "window-of:ax:dock.sliver",
                         "the collapsed sliver is found by its identifier, not by wording that can be renamed")
        self.assertIn({"sameFrame": w.WIDGET_WINDOW}, steps["widget-reveal"]["checks"])

    def test_auto_collapse_is_turned_off_after_a_failed_reveal_left_the_sliver(self):
        """Walk 51156662030: widget-reveal failed on an empty widget, the turn-off step was not run, and the widget
        stayed a sliver for the rest of the leg."""
        frame = [0, 516, 56, 90]
        sliver = {"windows": [{"role": "AXWindow", "frame": [0, 516, 4, 90], "children": [
            {"id": "dock.sliver", "frame": [0, 516, 4, 90]}]}]}
        shown = {"windows": [{"role": "AXWindow", "frame": frame, "children": [
            {"id": "dock.ignition", "frame": [3, 519, 50, 20]}, {"id": "dock.empty", "frame": [0, 542, 56, 56]},
            {"id": "dock.menu.autoCollapse", "frame": [60, 530, 120, 20]}]}]}

        class Host(FakeHost):
            def helper(self, *arguments):
                result = super().helper(*arguments)
                if arguments[0] == "move" and self.tree == sliver and arguments[1] < 4:
                    self.tree = shown
                return result

        steps = {s["id"]: s for s in d.select_steps(self.STEPS, self.SEED, "en")}
        earlier = [{"id": "widget-collapse", "title": "t", "expected": "e"},
                   {"id": "widget-reveal", "title": "t", "expected": "e",
                    "actions": [{"op": "assertAbsent", "target": "ax:dock.sliver"}]}]
        with tempfile.TemporaryDirectory() as out:
            host = Host(sliver, windows=[{"id": 7, "onScreen": True, "bounds": frame}])
            records = walker(host, Path(out), earlier + [steps["widget-collapse-off"]]).walk_steps()
        self.assertEqual([r["status"] for r in records[:2]], ["pass", "fail"], records)
        self.assertEqual([c[2:4] for c in host.calls if c[0] == "press"], [("id", "dock.menu.autoCollapse")], records[2])
        self.assertEqual(records[2]["reason"], "not on screen: ax^:dock.subscription.")  # still judged, not excused

    def test_refreshed_live_sessions_end_by_the_refresh_once_each(self):
        """macrevc-1298-3, with a controlled clock: seed, let the original samples expire, refresh, and read the rollouts
        the way the live reader does (live.go setLive: last activity within 5 minutes and not after now)."""
        live_seed = [s for s in self.SEED["sessions"] if s.get("live")]
        window = datetime.timedelta(minutes=5)

        def rollouts(home):
            out = {}
            for path in (Path(home) / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"):
                stamps = [datetime.datetime.strptime(json.loads(l)["timestamp"], "%Y-%m-%dT%H:%M:%S.000Z").replace(tzinfo=datetime.timezone.utc)
                          for l in path.read_text(encoding="utf-8").splitlines()]
                out[path] = max(stamps)
            return out

        def live(found, now):
            return [p for p, last in found.items() if now - window < last <= now]

        with tempfile.TemporaryDirectory() as home:
            d.write_sessions(home, self.SEED, self.NOW)
            first = rollouts(home)
            self.assertEqual(len(live(first, self.NOW)), len(live_seed))      # live at the seeding too
            self.assertFalse([p for p, last in first.items() if last > self.NOW])
            later = self.NOW + datetime.timedelta(minutes=30)
            self.assertEqual(live(first, later), [])                          # the original samples expired
            refreshed = d.write_sessions(home, self.SEED, later, live_only=True)
            found = rollouts(home)
            self.assertEqual(len(refreshed), len(live_seed))
            self.assertEqual(sorted(live(found, later)), sorted(refreshed))   # all of them, read immediately
            self.assertFalse([p for p, last in found.items() if last > later])
            for path in refreshed:
                self.assertGreaterEqual(found[path], later - window)
            # Each seed session is on disk exactly once: the refresh replaced its earlier rollout.
            self.assertEqual(len(found), len(first))
            cwds = [json.loads(p.read_text(encoding="utf-8").splitlines()[0])["payload"]["cwd"] for p in refreshed]
            self.assertEqual(len(cwds), len(set(zip(cwds, [s["model"] for s in live_seed]))))
            # Refreshing again at the same instant is idempotent.
            self.assertEqual(sorted(d.write_sessions(home, self.SEED, later, live_only=True)), sorted(refreshed))
            self.assertEqual(len(rollouts(home)), len(first))

    def test_the_freshen_rewrite_starts_every_turn_after_the_recording_ledger_did(self):
        """The recording ledger drops a turn that started before it, leaving the model without a baseline."""
        launch = self.NOW
        ledger_started = launch + datetime.timedelta(seconds=60)
        at = ledger_started + datetime.timedelta(seconds=d.freshen_ready_after(self.SEED))
        with tempfile.TemporaryDirectory() as home:
            d.write_sessions(home, self.SEED, launch)
            written = d.freshen_sessions(home, self.SEED, at)
            self.assertEqual(len(written), sum(1 for s in self.SEED["sessions"] if s.get("live")))
            for path in written:
                lines = [json.loads(l) for l in path.read_text(encoding="utf-8").splitlines()]
                stamps = [datetime.datetime.strptime(l["timestamp"], "%Y-%m-%dT%H:%M:%S.000Z").replace(tzinfo=datetime.timezone.utc) for l in lines]
                started = [s for l, s in zip(lines, stamps) if l.get("payload", {}).get("type") == "task_started"]
                self.assertEqual(len(started), 1)
                self.assertGreaterEqual(min(started), ledger_started)
                self.assertLessEqual(max(stamps), at)                                   # never after now
                self.assertGreater(max(stamps), at - datetime.timedelta(minutes=5))      # still live
            # Each seed session is on disk once: the rewrite replaced the seeding's rollout of the same session.
            self.assertEqual(len(list((Path(home) / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"))), len(self.SEED["sessions"]) + len(d.history_sessions(self.SEED["history"], launch)))

    def test_freshen_uses_the_recording_boundary_when_the_ledger_starts_late(self):
        recording_started = self.NOW + datetime.timedelta(seconds=150)
        models, effort = {"gpt-6.2-sol", "gpt-6.1-sol"}, "medium"
        late = "gpt-6.1-sol"

        class RecordingHost(FakeHost):
            polls = 0

            def sleep(self, seconds):
                super().sleep(seconds)
                if self.clock < recording_started.timestamp():
                    return
                saved = {"since": d.stamp(recording_started), "live": [], "sessions": []}
                self.polls += any((home / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"))
                for path in (home / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"):
                    lines = [json.loads(line) for line in path.read_text().splitlines()]
                    model = lines[2]["payload"]["model"]
                    if model not in models:
                        continue
                    # One of the two is first seen at an old time, then not yet counted: both must be there.
                    completed = lines[-1]["timestamp"].replace(".000Z", "Z")
                    fresh = model != late or self.polls > 1
                    saved["live"].append({"source": "codex", "model": model, "effort": effort,
                                          "key": model, "lastAt": completed if fresh else saved["since"]})
                    if model != late or self.polls != 2:
                        saved["sessions"].append({"source": "codex", "key": model})
                ledger.write_text(json.dumps(saved), encoding="utf-8")

        with tempfile.TemporaryDirectory() as out:
            home = Path(out)
            ledger = home / "Library/Caches/modelplan/observed/perf.json"
            ledger.parent.mkdir(parents=True)
            (home / ACCOUNT).write_text(json.dumps({"status": "ok", "observedAt": d.stamp(self.NOW), "windows": []}), encoding="utf-8")
            host = RecordingHost()
            host.clock = recording_started.timestamp() - 3
            walk = walker(host, out, [])
            walk.home, walk.seed = home, self.SEED
            walk.op_freshenSessions({"effort": effort})
            self.assertEqual(walk.measures["recordingSince"], d.stamp(recording_started))
            self.assertEqual(host.polls, 3)
            renewed = d.stamp(datetime.datetime.fromtimestamp(host.clock, datetime.timezone.utc))
            self.assertEqual(json.loads((home / ACCOUNT).read_text())["observedAt"], renewed)
            self.assertEqual(walk.measures["codexReadingAt"], renewed)
            self.assertEqual(set(walk.measures["knobSessions"]["lastAt"]), models)
            written = list((home / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"))
            self.assertEqual(len(written), sum(1 for session in self.SEED["sessions"] if session.get("live")))
            for path in written:
                lines = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
                started, = [line["timestamp"] for line in lines if line["payload"].get("type") == "task_started"]
                self.assertGreater(datetime.datetime.fromisoformat(started.replace("Z", "+00:00")), recording_started)
                self.assertLessEqual(datetime.datetime.fromisoformat(lines[-1]["timestamp"].replace("Z", "+00:00")).timestamp(), host.clock)

    @needs_go
    def test_freshen_moves_only_the_observation_times_of_the_codex_reading(self):
        """#4347: the engine's own read, due five minutes after observedAt, ended the reminders before j-alert-open."""
        home, _ = written_home(self, self.SEED, self.NOW)
        account = home / ACCOUNT
        with account.open(encoding="utf-8") as held:  # Held open, so a replaced file cannot get the same inode.
            before = json.load(held)
            old, later = d.stamp(self.NOW - datetime.timedelta(seconds=20)), self.NOW + datetime.timedelta(seconds=200)
            self.assertEqual(json.dumps(before).count(old), 4)  # the reading, its two windows and the points
            self.assertEqual(d.freshen_codex_reading(home, later), d.stamp(later))
            self.assertEqual(json.loads(account.read_text()), json.loads(json.dumps(before).replace(old, d.stamp(later))))
            # Replaced, not written in place: the engine watches the directory.
            self.assertFalse(os.path.samestat(os.fstat(held.fileno()), account.stat()))
        failed = json.dumps({**before, "status": "error"})
        account.write_text(failed, encoding="utf-8")
        with self.assertRaises(ValueError):
            d.freshen_codex_reading(home, later)
        self.assertEqual(account.read_text(), failed)

    @needs_go
    def test_times_and_sessions(self):
        self.assertEqual(d.resolve_times({"a": ["@now-2m", "@now+1d", "x"]}, self.NOW), {"a": ["2026-11-27T08:58:00Z", "2026-11-28T09:00:00Z", "x"]})
        with tempfile.TemporaryDirectory() as home:
            live = d.write_sessions(home, self.SEED, self.NOW, live_only=True)
            self.assertEqual(len(live), sum(1 for s in self.SEED["sessions"] if s.get("live")))
            every = d.write_sessions(home, self.SEED, self.NOW)
            self.assertGreater(len(every), 60)  # sessions plus about four sessions a day for 30 days
            lines = [json.loads(l) for l in live[0].read_text(encoding="utf-8").splitlines()]
            self.assertEqual(lines[0]["type"], "session_meta")
            self.assertTrue(lines[0]["payload"]["cwd"].startswith(home))
            self.assertTrue(all(re.search(r"/\.codex/sessions/\d{4}/\d\d/\d\d/rollout-.*\.jsonl$", str(p)) for p in every))
        with tempfile.TemporaryDirectory() as home:
            w.write_profile(self.SEED["profile_path"], Path(home), self.NOW)
            kiro = Path(home) / ".local/bin/kiro-cli"
            self.assertTrue(os.access(kiro, os.X_OK))
            state = json.loads((Path(home) / "Library/Caches/modelplan/observed/antigravity-v1.json").read_text())
            self.assertEqual(state["nextAt"], "2026-11-27T09:30:00Z")
            with self.assertRaises(ValueError):
                d.write_files(home, [{"path": "../x", "text": ""}], self.NOW)

    def test_codex_rollouts_use_the_timing_readers_compact_headers_and_the_filename_session_id(self):
        with tempfile.TemporaryDirectory() as home:
            rollout = d.write_sessions(home, self.SEED, self.NOW, live_only=True)[0]
            lines = rollout.read_text(encoding="utf-8").splitlines()
            header = re.compile(r'^\{"timestamp":"[^"]+","type":"\w+","payload":\{')
            self.assertTrue(all(header.match(line) for line in lines))
            self.assertTrue(any(',"type":"event_msg","payload":{"type":"task_started"' in line for line in lines))
            session_id = json.loads(lines[0])["payload"]["id"]
            self.assertTrue(session_id and rollout.name.endswith(f"-{session_id}.jsonl"))

    def test_finish_preferences_use_packaged_native_keys_and_preserve_an_existing_profile(self):
        with tempfile.TemporaryDirectory() as home:
            home = Path(home)
            w.seed_capture_preferences(home, "black", "zh-Hans")
            path = home / "Library/Application Support/ModelPlan/settings.json"
            prefs = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(prefs["settings"], {
                "skin": "teBlack", "theme": "night", "language": "zh-CN", "followsSystemLanguage": False,
                "te": {"appearance": "night", "contrast": False, "keySounds": False, "haptics": True, "selfTest": True},
            })
            source = json.loads((ROOT / "seed-acceptance.json").read_text())
            seed = w.acceptance_seed.load_scenario(source, "hidden")
            d.write_files(home, seed["files"], self.NOW)
            original = json.loads(path.read_text(encoding="utf-8"))
            w.seed_capture_preferences(home, "silver", "en")
            prefs = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual(prefs["settings"]["subscriptions"], original["settings"]["subscriptions"])
            self.assertEqual(prefs["settings"]["skin"], "teSilver")
            self.assertEqual(prefs["settings"]["te"]["appearance"], "day")

    def test_reset_events_readdress_the_publication_or_change_nothing(self):
        import hashlib
        with tempfile.TemporaryDirectory() as cache:
            cache = Path(cache)
            client = json.dumps({"schemaVersion": 1, "kind": "client", "data": {"resets": []}}, separators=(",", ":")).encode()
            h = hashlib.sha256(client).hexdigest()
            manifest = {"schemaVersion": 1, "comparisonVersion": "c", "methods": {"index": "i"}, "components": {"client": {"schemaVersion": 1, "hash": h, "bytes": len(client)}}}
            pid = d.identity(manifest)
            manifest["publicationId"] = pid
            (cache / "objects").mkdir()
            (cache / "objects" / (h + ".json")).write_bytes(client)
            (cache / "releases" / pid).mkdir(parents=True)
            (cache / "releases" / pid / "manifest.json").write_text(json.dumps(manifest))
            (cache / "state.json").write_text(json.dumps({"publicationId": pid, "componentHash": h}))
            result = d.add_reset_events(cache, self.SEED["resetEvents"], self.NOW)
            self.assertTrue(result["patched"], result)
            state = json.loads((cache / "state.json").read_text())
            new = json.loads((cache / "releases" / state["publicationId"] / "manifest.json").read_text())
            self.assertEqual(d.identity(new), state["publicationId"])
            body = (cache / "objects" / (state["componentHash"] + ".json")).read_bytes()
            self.assertEqual(hashlib.sha256(body).hexdigest(), new["components"]["client"]["hash"])
            self.assertEqual(len(json.loads(body)["data"]["resets"]), 2)
            self.assertEqual(hashlib.sha256((cache / "releases" / state["publicationId"] / "manifest.json").read_bytes()).hexdigest(), state["manifestHash"])
            # a manifest whose identity this code cannot reproduce is left alone
            (cache / "releases" / state["publicationId"] / "manifest.json").write_text(json.dumps(dict(new, comparisonVersion="other")))
            before = (cache / "state.json").read_text()
            self.assertFalse(d.add_reset_events(cache, self.SEED["resetEvents"], self.NOW)["patched"])
            self.assertEqual((cache / "state.json").read_text(), before)

    def test_reset_events_stay_inside_a_record_packed_client(self):
        # #2753: a schemaVersion 2 client is a record table. A key added beside the table makes the CLI reject the whole
        # publication (record_table.go), and every model then reads Unlisted. The fixtures are one publication, packed
        # by the producer (client-v2.json) and plain (client.json).
        import hashlib
        fixtures = ROOT.parents[3] / "cli/internal/publication/testdata/b8-owner-62"
        packed = (fixtures / "client-v2.json").read_bytes()
        plain = json.loads((fixtures / "client.json").read_bytes())["data"]
        with tempfile.TemporaryDirectory() as cache:
            cache = Path(cache)
            h = hashlib.sha256(packed).hexdigest()
            manifest = json.loads((fixtures / "manifest.json").read_bytes())
            manifest["components"]["client"] = {"schemaVersion": 2, "hash": h, "bytes": len(packed)}
            pid = d.identity(manifest)
            manifest["publicationId"] = pid
            (cache / "objects").mkdir()
            (cache / "objects" / (h + ".json")).write_bytes(packed)
            (cache / "releases" / pid).mkdir(parents=True)
            (cache / "releases" / pid / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
            (cache / "state.json").write_text(json.dumps({"publicationId": pid, "componentHash": h}))
            result = d.add_reset_events(cache, self.SEED["resetEvents"], self.NOW)
            self.assertTrue(result["patched"], result)
            state = json.loads((cache / "state.json").read_text())
            body = json.loads((cache / "objects" / (state["componentHash"] + ".json")).read_bytes())
        self.assertEqual(body["schemaVersion"], 2)
        table = body["data"]
        self.assertEqual(sorted(table), ["data", "format", "records", "shapes", "texts"])

        def expand(node):
            if isinstance(node, list):
                return [expand(v) for v in node]
            if not isinstance(node, dict):
                return node
            if "s" in node:
                return table["texts"][node["s"]]
            if "r" in node:
                return expand(table["records"][node["r"]])
            shape, *values = node["o"]
            self.assertEqual(len(table["shapes"][shape]), len(values))
            return dict(zip(table["shapes"][shape], map(expand, values)))

        self.assertEqual(expand(table["data"]),
                         dict(plain, resets=plain["resets"] + d.resolve_times(self.SEED["resetEvents"], self.NOW)))


class Script(unittest.TestCase):
    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

    def test_shortcuts_release_command_and_check_the_session_modifiers(self):
        source = (ROOT / "walkthrough_input.swift").read_text(encoding="utf-8")
        key = source.split("func key(", 1)[1].split("// MARK: Display", 1)[0]
        self.assertIn("event.flags = flags", key)
        self.assertIn("let shortcut = flags.contains(.maskCommand)", key)
        self.assertIn("let command: CGKeyCode = 55", key)
        self.assertIn("let commandDown = makeEvent(command, down: true, flags: .maskCommand)", key)
        self.assertIn("let commandUp = makeEvent(command, down: false, flags: [])", key)
        for event in ("commandDown", "commandUp"):
            self.assertIn(f"{event}.type = .flagsChanged", key)
        self.assertIn("let letterDown = makeEvent(code, down: true, flags: flags)", key)
        self.assertIn("let letterUp = makeEvent(code, down: false, flags: flags)", key)
        self.assertIn("events = [commandDown, letterDown, letterUp, commandUp]", key)
        self.assertRegex(key, r"for event in events \{\s*event\.post\(tap: \.cghidEventTap\)")
        self.assertIn("CGEventSource.flagsState(.combinedSessionState)", key)
        self.assertIn("isDisjoint(with: [.maskCommand, .maskControl, .maskAlternate, .maskShift])", key)
        self.assertIn('fail("modifier still set after shortcut")', key)

    def test_mouse_events_do_not_inherit_session_modifiers(self):
        source = (ROOT / "walkthrough_input.swift").read_text(encoding="utf-8")
        post = source.split("func post(", 1)[1].split("func glide(", 1)[0]
        scroll = source.split('case ("scroll", 2):', 1)[1].split('case ("move", 3)', 1)[0]
        for action in (post, scroll):
            self.assertRegex(action, r"event\.flags = \[\]\s*event\.post\(tap: \.cghidEventTap\)")

    def test_a_drag_is_released_at_its_end_and_not_at_a_lagging_cursor(self):
        host = FakeHost()
        walk = w.Walkthrough(host, "App.app", "out", [], {}, (1920, 1080))
        walk.op_dragTo({"point": [0.01, 0.5]})
        walk.op_dragEnd({})
        held, up = [c for c in host.calls if c[0] in ("held", "up")]
        self.assertEqual(up, ("up", *held[1:3]))
        source = (ROOT / "walkthrough_input.swift").read_text(encoding="utf-8")
        release = source.split('case ("up", 3):', 1)[1].split("default:", 1)[0]
        self.assertNotIn("cursor()", release)

    def test_settings_targets_follow_the_swift_window_and_its_navigation_layout(self):
        native = ROOT.parents[1]
        shell = native / "ModelPlanTEShell/Sources/ModelPlanTEShell"
        integration = native / "ModelPlanAppIntegration/Sources/ModelPlanAppIntegration"
        frame = (shell / "TEWindowFrame.swift").read_text()
        preview = (integration / "SettingsFramePreview.swift").read_text()
        section = (integration / "TESubscriptionsSection.swift").read_text()
        layout = json.loads((native.parent / "shared/te/layout/windows.layout.json").read_text())
        parts = next(surface["parts"] for surface in layout["surfaces"] if surface["id"] == "settings")
        # TEWindowFrame assigns the layout part's id to each navigation button.
        self.assertIn("button.setAccessibilityIdentifier(part.id)", frame)
        keys = {part["id"] for part in parts if part["kind"] == "key" and part["section"] == "navigation"}
        subscription_key = re.search(r'case "([^"]+)":\s*page = TESubscriptionsSection', preview).group(1)
        self.assertIn(subscription_key, keys)
        english, chinese = re.search(r'makeWindow\(title: english \? "([^"]+)" : "([^"]+)"', preview).groups()
        self.assertIn(english, w.SURFACE_TITLES["settings-window"])
        self.assertIn(chinese, w.SURFACE_TITLES["settings-window"])
        self.assertIn("section-general", keys)
        self.assertIn('window.title = Self.names(english: english)[id]', preview)
        # The accessory uses the same bilingual Add title as the removal warning.
        self.assertIn("TEWindowFrame.makeKey(Self.addKeyTitle(chinese: language == .chinese)", section)
        self.assertIn("manageKey.action = #selector(openManager)", section)
        self.assertIn("else { self?.subscriptionsPane?.toggleAvailableTools() }", preview)
        titles = re.search(r'func addKeyTitle\(chinese: Bool\) -> String \{ chinese \? "([^"]+)" : "([^"]+)" \}', section)
        self.assertIsNotNone(titles, "Missing localized title for the Settings Add control")
        zh, en = titles.groups()
        rows = (native / "ModelPlanSettings/Sources/ModelPlanSettings/SubscriptionRowsView.swift").read_text()
        available = {"within": "settings-window", "match": ["ax:subscriptions.detected.heading",
                                                          "ax:subscriptions.notInstalled.toggle"]}
        for match in available["match"]:
            self.assertIn('id: "' + match.removeprefix("ax:") + '"', rows)
        for language, title in (("en", en), ("zh-Hans", zh)):
            steps = {s["id"]: s for s in d.select_steps(self.STEPS, DogfoodSeed.SEED, language)}
            settings = steps["settings-window"]
            subscriptions = steps["subscriptions-window"]
            key = {"within": "settings-window", "match": "ax:" + subscription_key}
            manage = {"within": "settings-window", "match": "label:" + title}
            self.assertIn({"opened": key}, settings["checks"])
            self.assertEqual(settings["actions"][3]["target"], key)
            self.assertEqual(subscriptions["actions"], [
                {"op": "click", "target": key},
                {"op": "await", "target": manage, "timeout": 20},
                {"op": "click", "target": manage},
                {"op": "await", "target": available, "timeout": 25},
                {"op": "await", "target": manage, "timeout": 20},
                {"op": "park"},
            ])
            self.assertEqual(subscriptions["shot"], {"crop": "settings-window", "window": "settings-window"})
            self.assertIn({"opened": available}, subscriptions["checks"])
            self.assertIn({"absent": "subscriptions-window"}, subscriptions["checks"])
            close = steps["subscriptions-close"]
            self.assertEqual(close["actions"], [{"op": "when", "present": available, "then": [
                {"op": "click", "target": manage},
                {"op": "awaitAbsent", "target": available, "timeout": 12},
            ]}])
            self.assertIn({"opened": "settings-window"}, close["checks"])
            self.assertIn({"absent": available}, close["checks"])
            self.assertIn({"absent": "subscriptions-window"}, close["checks"])

    def test_every_step_has_what_the_manifest_needs_and_only_known_verbs(self):
        ids = [s["id"] for s in self.STEPS]
        self.assertEqual(len(ids), len(set(ids)))
        for index, step in enumerate(self.STEPS):
            self.assertTrue(step["title"] and step["expected"])
            self.assertTrue(set(step.get("requires", [])) <= set(ids[:index]), step["id"])
            actions = list(step.get("actions", []))
            while actions:
                action = actions.pop()
                self.assertTrue(hasattr(w.Walkthrough, "op_" + action["op"]), action["op"])
                actions.extend(action.get("then", []))

    def test_covers_the_te_walkthrough(self):
        ids = {s["id"] for s in self.STEPS}
        self.assertTrue({"first-run-window", "card-third-tile", "card-empty-quota", "drag-carry", "drag-snap",
                         "widget-collapse", "widget-reveal", "cockpit-open", "cockpit-toggle-close", "cockpit-reopen",
                         "cockpit-put-back", "cockpit-drag-title", "air-1440x900", "air-1470x956"} <= ids)

    def test_the_first_run_page_opens_by_itself_and_is_only_closed(self):
        steps = {s["id"]: s for s in self.STEPS}
        self.assertEqual(steps["first-run-window"]["actions"][0], {"op": "await", "target": "first-run-window", "timeout": 30})
        for step in ("first-run-window", "keychain-waits", "first-run-done"):  # the walk itself allows no tool
            self.assertFalse({a["op"] for a in steps[step]["actions"]} & {"press", "click", "clickIn", "clickFirst"}, step)
        step = steps["first-run-done"]
        focus = {"op": "focusWindow", "target": "first-run-window", "at": w.FIRST_RUN_PLATE}
        done = {"op": "key", "name": "cmd-w"}
        wait = {"op": "awaitAbsent", "target": "first-run-window", "timeout": 20}
        self.assertEqual(step["actions"][:3], [focus, done, wait])

    def test_the_focus_click_lands_between_the_glass_and_the_footer_line(self):
        """Every control of the page is on the glass and the footer line is text that a click could select, so the click
        that gives the window its focus can press nothing. Check the layout height and both system title bar heights."""
        layout = json.loads((ROOT.parents[3] / "desktop/shared/te/layout/windows.layout.json").read_text(encoding="utf-8"))
        surface = next(s for s in layout["surfaces"] if s["id"] == "subscriptions")
        parts = {p["id"]: p["rect"] for p in surface["parts"]}
        glass, bar = parts["lcd-main"], parts["titlebar"]["h"]
        source = (ROOT.parents[2] / "native/ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/TEAuxiliaryPanel.swift").read_text(encoding="utf-8")
        self.assertIn("browser.frame = glassRect.offsetBy(dx: 0, dy: -frame.titlebarHeight)", source)
        gap = int(re.search(r"footerTop: CGFloat = browser\.frame\.maxY \+ (\d+)\s+footer\.frame = NSRect\(x: 20, y: footerTop,", source).group(1))
        for own in (bar, 28, 32):
            height, bottom = surface["height"] - bar + own, glass["y"] + glass["h"] - bar + own
            self.assertGreater(w.FIRST_RUN_PLATE[1] * height, bottom + 2, own)
            self.assertLess(w.FIRST_RUN_PLATE[1] * height, bottom + gap - 2, own)

    def first_run_closed(self, focuses, lost=0):
        """Cmd-W reaches only the focused window. The first `lost` clicks do nothing."""
        page = {"role": "AXWindow", "title": "开始使用 ModelPlan", "frame": [100, 50, 536, 448]}

        class Host(FakeHost):
            front, clicks = {"frontmostPid": 7, "focused": None}, 0

            def helper(self, *arguments):
                if arguments[0] == "front":
                    return self.front
                if arguments[0] == "click" and focuses and w.inside([*arguments[1:], 0, 0], page["frame"]):
                    self.clicks += 1
                    if self.clicks > lost:
                        self.front = {"frontmostPid": 42, "focused": {"title": page["title"]}}
                if arguments == ("key", "cmd-w") and self.front["frontmostPid"] == 42:
                    self.tree = {"windows": []}
                return super().helper(*arguments)

        host = Host(tree={"windows": [page]})
        with tempfile.TemporaryDirectory() as out:
            walk = walker(host, Path(out), [])
            if lost:
                with self.assertRaisesRegex(w.WalkthroughError, "1 click in first-run-window"):
                    walk.close_first_run(5)
            else:
                walk.close_first_run(5)
        host.measures = walk.measures
        return host

    def test_closing_the_first_run_page_gives_it_the_focus_first(self):
        host = self.first_run_closed(focuses=True)
        self.assertEqual(host.tree, {"windows": []})
        self.assertEqual([c[0] for c in host.calls if c[0] in ("click", "key")], ["click", "key"])
        self.assertEqual(host.measures["focusClicks:first-run-window"], 1)

    def test_a_lost_first_click_fails_without_retry_or_cmd_w(self):
        host = self.first_run_closed(focuses=True, lost=1)
        self.assertEqual([c[0] for c in host.calls if c[0] in ("click", "key")], ["click"])
        self.assertEqual(host.measures["focusClicks:first-run-window"], 1)
        self.assertTrue(host.tree["windows"])

    def test_a_page_that_takes_no_focus_fails_before_the_key_is_typed(self):
        with self.assertRaisesRegex(w.WalkthroughError, "did not give it the keyboard focus"):
            self.first_run_closed(focuses=False)

    def test_all_synthetic_starts_use_launch_services_with_separate_logs(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory)
            host = w.Host("input")
            fake = FakeHost(tree={"windows": [widget()]}, windows=[{"id": 1, "onScreen": True}])
            host.helper, host.now, host.sleep = fake.helper, fake.now, fake.sleep
            host.capture = fake.capture
            host.process_table = mock.Mock(return_value={})
            walk = walker(host, out, [])
            walk.seed = profile("synthetic")
            exe = out / "ModelPlan.app/Contents/MacOS/ModelPlan"
            walk.app = exe.parents[2]
            fresh_home = out / "profile-fresh"
            fresh_env = w.child_environment(fresh_home)
            env = w.child_environment(out / "profile")
            launcher = mock.Mock(pid=49)
            launcher.poll.return_value = None
            old = {"pid": 42, "startSeconds": 1, "startMicroseconds": 0}
            new = {"pid": 50, "startSeconds": 2, "startMicroseconds": 0}
            restarted = {"pid": 60, "startSeconds": 3, "startMicroseconds": 0}

            def listing(command, env, stdin=None, timeout=120):
                values = " ".join(f"{k}={v}" for k, v in env.items())
                return argparse.Namespace(returncode=0, stdout="ModelPlan PRIVATE=unrelated " + values)

            host.run = mock.create_autospec(host.run, side_effect=listing)

            def start(command, supplied, log):
                if command[0] == "/usr/bin/open":
                    output = Path(command[command.index("--stdout") + 1])
                    output.write_text(f"{output.name} output\n")
                    # The walk emits a diagnostic; the fresh probe and restart have quiet stderr.
                    Path(command[command.index("--stderr") + 1]).write_text(
                        "app error\n" if output.name == "app.log" else "")
                return launcher

            scans = [[], [old], [old], [old], [old, new], [], [restarted]]
            with mock.patch.object(w.process_scan, "scan", side_effect=scans) as scan, \
                    mock.patch.object(host, "launch", side_effect=start) as launch, \
                    mock.patch.object(w.guardian, "identity", return_value=None), \
                    mock.patch.object(w, "seed_profile", return_value=fresh_env), \
                    mock.patch.object(w, "FRESH_SECONDS", 0), mock.patch.object(walk, "close_first_run"), \
                    mock.patch.object(w, "doctor", return_value=(0, {}, 0)), \
                    mock.patch.object(w, "quit_app", return_value=(0, False)) as quit_app:
                fresh = w.fresh_profile_probe(host, walk, exe, "cli", fresh_home, walk.seed, out)
                checks = {c["check"]: c for c in w.walk_app(host, walk, exe, "cli", env, out)}
                details = [fresh["detail"]["launch"], checks["launch"]["detail"], checks["restart-launch"]["detail"]]
                self.assertEqual(launch.call_count, 3)
                for call, name, expected, pid, detail in zip(
                        launch.call_args_list, ["fresh-app.log", "app.log", "restart-app.log"],
                        [fresh_env, env, env], [42, 50, 60], details):
                    command, supplied, diagnostics = call.args
                    output = out / name
                    self.assertEqual(command, ["/usr/bin/open", "-n", "-W",
                                               *[arg for k, v in expected.items() for arg in ("--env", f"{k}={v}")],
                                               "--stdout", str(output), "--stderr", str(output.with_suffix(".stderr.log")),
                                               str(walk.app)])
                    self.assertEqual(supplied, expected)
                    self.assertEqual(Path(diagnostics.name), out / "open.log")
                    self.assertEqual((detail["mode"], detail["pid"], detail["launcherPid"]), ("launchservices", pid, 49))
                    self.assertEqual(detail["environmentMatches"], dict.fromkeys(expected, True))
                    self.assertEqual(output.read_text(), f"{name} output\n" + ("app error\n" if name == "app.log" else ""))
                self.assertEqual(scan.call_args.args[0]["executable"], str(exe.resolve()))
                self.assertEqual(walk.pid, 60)
                self.assertEqual([call.args[2].pid for call in quit_app.call_args_list], [50, 60])
                open_log = (out / "open.log").read_text()
                self.assertNotIn("unrelated", open_log)
                self.assertEqual([json.loads(line)["pid"] for line in open_log.splitlines() if line.startswith("{")],
                                 [42, 50, 60])
                self.assertEqual(host.run.call_args_list, [
                    mock.call(["/bin/ps", "eww", "-p", str(pid), "-o", "command="], expected, timeout=2)
                    for pid, expected in [(42, fresh_env), (50, env), (60, env)]])

    def test_launch_services_signals_only_the_original_subject(self):
        identity = {"pid": 50, "startSeconds": 2, "startMicroseconds": 0}
        launcher = mock.Mock(pid=49)
        process = w.LaunchServicesProcess(launcher, identity)
        with mock.patch.object(w.guardian, "identity", side_effect=[identity, {**identity, "startSeconds": 3}]), \
                mock.patch.object(w.os, "kill") as send:
            process.terminate()
            process.kill()
            send.assert_called_once_with(50, w.signal.SIGTERM)
        launcher.terminate.assert_not_called()
        launcher.kill.assert_not_called()

    def test_launch_services_does_not_guess_between_new_processes(self):
        with tempfile.TemporaryDirectory() as directory, (Path(directory) / "app.log").open("w") as log:
            host = w.Host("input")
            launcher = mock.Mock(pid=49)
            launcher.poll.return_value = None
            with mock.patch.object(host, "launch", return_value=launcher), \
                    mock.patch.object(w.process_scan, "scan", side_effect=[[], [{"pid": 50}, {"pid": 51}]]):
                with self.assertRaisesRegex(w.WalkthroughError, "ambiguous"):
                    host.launch_services("ModelPlan.app", "ModelPlan", (), {}, log, host.now() + 45)
            launcher.terminate.assert_called_once_with()
            launcher.wait.assert_called_once_with()

    def test_synthetic_focus_facts_survive_the_failed_second_start(self):
        page = {"role": "AXWindow", "title": "开始使用 ModelPlan", "frame": [100, 50, 536, 448]}
        finder = {"pid": 7, "name": "Finder", "bundleId": "com.apple.finder"}
        modelplan = {"pid": 42, "name": "ModelPlan", "bundleId": "test.modelplan"}

        class Host(FakeHost):
            active = second = False

            def environment_matches(self, pid, env):
                return dict.fromkeys(env, True)

            def process_table(self):
                if self.second:
                    return {7: (1, "Finder"), 44: (1, "worker"), 50: (1, "ModelPlan")}
                return {7: (1, "Finder"), 42: (1, "ModelPlan"), 43: (42, "helper"), 44: (43, "worker")}

            def helper(self, *args):
                if args[0] == "click":
                    self.active = not self.second
                if args[0] == "focusFacts":
                    return {"pid": args[1], "isActive": self.active, "activationPolicy": 1,
                            "frontmost": modelplan if self.active else finder}
                if args[0] == "front":
                    return {"frontmostPid": 42 if self.active else 7, "focused": {"title": page["title"]}}
                if args == ("key", "cmd-w"):
                    self.tree = {"windows": [{"id": "dock.ignition", "frame": [1, 1, 50, 20]}]}
                return super().helper(*args)

        host = Host(tree={"windows": [page]})
        process = mock.Mock(pid=42)
        process.launcher.pid = 41
        process.poll.return_value = 0
        action = {"op": "focusWindow", "target": "first-run-window", "at": w.FIRST_RUN_PLATE}
        step = {"id": "first-run-done", "title": "Close", "expected": "Closed", "actions": [action]}
        with tempfile.TemporaryDirectory() as out:
            walk = walker(host, Path(out), [step])
            walk.seed = profile("synthetic")
            Path(out, "fresh-app.stderr.log").touch()
            with mock.patch.object(w, "seed_profile", return_value=w.child_environment(Path(out))), \
                    mock.patch.object(w, "launch_app", return_value=(process, 0, 0)), \
                    mock.patch.object(w, "FRESH_SECONDS", 0):
                fresh = w.fresh_profile_probe(host, walk, Path("ModelPlan"), None, Path(out), walk.seed, Path(out))
            host.second, host.active, walk.pid = True, False, 50
            host.tree = {"windows": [page]}
            failed = walk.run_step(1, step)
            self.assertEqual(failed["status"], "fail")
            self.assertIn("1 click", failed["reason"])
            self.assertEqual(failed["measures"]["focusClicks:first-run-window"], 1)
            first = fresh["measures"]["focusFacts"]
            second = failed["measures"]["focusFacts"]
            self.assertEqual([(r["start"], r["click"]) for r in first + second],
                             [("fresh", 1), ("walk", 1)])
            self.assertEqual(first[0]["before"]["frontmost"], finder)
            self.assertEqual(first[0]["after"]["frontmost"], modelplan)
            self.assertTrue(first[0]["after"]["isActive"])
            for record in second:
                for side in ("before", "after"):
                    self.assertEqual(record[side], {"pid": 50, "isActive": False, "activationPolicy": 1,
                                                    "frontmost": finder, "firstStartProcesses": [
                                                        {"pid": 42, "command": "ModelPlan", "alive": False},
                                                        {"pid": 43, "command": "helper", "alive": False},
                                                        {"pid": 44, "command": "worker", "alive": True}]})
            artifact = Path(out, "focus-facts.jsonl")
            self.assertEqual([json.loads(line) for line in artifact.read_text().splitlines()], first + second)

    def test_other_profiles_do_not_record_focus_facts(self):
        page = {"role": "AXWindow", "title": "开始使用 ModelPlan", "frame": [100, 50, 536, 448]}
        for name in ("dogfood", "keychain"):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as out:
                host = FakeHost(tree={"windows": [page]})
                walk = walker(host, Path(out), [])
                walk.seed = profile(name)
                process = mock.Mock(pid=42)
                process.poll.return_value = 0
                Path(out, "fresh-app.stderr.log").touch()
                with mock.patch.object(w, "seed_profile"), mock.patch.object(w, "launch_app", return_value=(process, 0, 0)), \
                        mock.patch.object(w, "FRESH_SECONDS", 0), mock.patch.object(walk, "await_target"), \
                        mock.patch.object(walk, "op_click"), mock.patch.object(walk, "await_front"), \
                        mock.patch.object(walk, "op_awaitAbsent"):
                    fresh = w.fresh_profile_probe(host, walk, Path("ModelPlan"), None, Path(out), walk.seed, Path(out))
                self.assertNotIn("measures", fresh)
                self.assertFalse(Path(out, "focus-facts.jsonl").exists())
                self.assertNotIn(("focusFacts", 42), host.calls)

    def test_every_dogfood_variant_has_the_packaged_d766_capture_states(self):
        seed = profile("dogfood")
        expected = {"glance", "settings", "subscriptions", "quota-4plans", "quota-cmd-a", "quota-range-today",
                    "quota-range-7d", "quota-range-30d", "models-ladder", "knob-preview", "usage-7d", "where-all", "alerts"}
        for language in ("en", "zh-Hans"):
            captures = {s["d766State"]: s["shot"]["window"] for s in d.select_steps(self.STEPS, seed, language) if "d766State" in s}
            self.assertTrue(expected <= captures.keys(), captures)
        workflow = (ROOT.parents[3] / ".github/workflows/test-build-walkthrough.yml").read_text(encoding="utf-8")
        variants = re.findall(r"profile: dogfood\s+language: (\S+)\s+finish: (\S+)", workflow)
        self.assertCountEqual(variants, [(language, finish) for language in ("en", "zh-Hans") for finish in ("silver", "black")])

    def test_the_seed_has_a_tile_at_zero(self):
        seed = profile("synthetic")
        self.assertIn(0, [p["remainingPercent"] for p in files(seed)[QUOTA]["windows"]])

    def test_every_check_kind_is_known(self):
        known = {"differsFrom", "matches", "exists", "opened", "absent", "checked", "on", "moved", "changed", "cardNamed",
                 "collapsed", "allOnScreen", "fits", "frameSize", "sameFrame", "leftEdge", "valueIs", "valueMatches", "knobPreview", "newWindow", "noNewWindow", "windowClosed", "nonblank", "noGaps",
                 "noSelection", "finish", "rows", "anyOf", "emptyBody", "tileFigures"}
        for step in self.STEPS:
            for check in step.get("checks", []):
                self.assertIn(next(iter(check)), known, step["id"])


class RaiseFromWidget(unittest.TestCase):
    """#2097: the step passes only when a covered, inactive Deck ends up frontmost, ahead and focused."""
    APP, OTHER, DECK_ID, COVER_ID = 42, 77, 7, 9
    DECK = [300, 120, 580, 528]
    COVERED = {"frontmostPid": OTHER, "order": [{"id": COVER_ID, "pid": OTHER}, {"id": DECK_ID, "pid": APP}]}
    RAISED = {"frontmostPid": APP, "focused": {"title": "ModelPlan", "frame": DECK},
              "order": [{"id": 3, "pid": APP}, {"id": DECK_ID, "pid": APP}, {"id": COVER_ID, "pid": OTHER}]}

    def run_step(self, covered=None, raised=None):
        case = self

        class Other:
            pid, stopped = case.OTHER, False
            def terminate(self): self.stopped = True
            def wait(self, timeout=None): return 0

        class Host(FakeHost):
            def __init__(self):
                super().__init__(tree={"windows": [widget(), {"role": "AXWindow", "title": "ModelPlan", "frame": case.DECK}]},
                                 windows=[{"id": case.DECK_ID, "onScreen": True, "bounds": case.DECK}])
                self.front, self.other, self.covers = {}, Other(), []

            def cover(self, frame):
                self.covers.append(frame)
                self.front = {"frontmostPid": case.APP, "order": case.COVERED["order"]}
                return self.other

            def helper(self, *arguments):
                if arguments[0] == "front":
                    return self.front
                if arguments[0] == "click":
                    on_key = arguments[1:] == (28, 113)
                    self.front = (raised or case.RAISED) if on_key else (covered or case.COVERED)
                return super().helper(*arguments)

        host = Host()
        with tempfile.TemporaryDirectory() as out:
            step = {"id": "raise", "title": "t", "expected": "e", "actions": [{"op": "raiseFromWidget"}]}
            record = walker(host, Path(out), [step]).walk_steps()[0]
        self.assertTrue(host.other.stopped, "the other application never outlives the step")
        return host, record

    def test_a_raised_deck_passes_after_a_click_on_each_window(self):
        host, record = self.run_step()
        self.assertEqual(record["status"], "pass", record["reason"])
        self.assertEqual([c[1:] for c in host.calls if c[0] == "click"], [(590, 384), (28, 113)])
        x, y, width, height = host.covers[0]
        self.assertTrue(w.inside([x, y, width, height], self.DECK))
        self.assertLess(width * height, self.DECK[2] * self.DECK[3], "part of the Deck stays visible")
        self.assertEqual(record["measures"]["raiseFromWidget"]["frontmostBefore"], self.OTHER)

    def test_each_missing_part_of_the_result_fails(self):
        for name, change in {
            "nothing moved": self.COVERED,
            "app not frontmost": {"frontmostPid": self.OTHER},
            "window still behind": {"order": self.COVERED["order"]},
            "another window of the app is ahead, not the Deck": {"order": [{"id": 3, "pid": self.APP}] + self.COVERED["order"]},
            "the other window is gone": {"order": [{"id": self.DECK_ID, "pid": self.APP}]},
            "no focused window": {"focused": None},
            "another window has the focus": {"focused": {"title": "ModelPlan Settings", "frame": self.DECK}},
            "a different Deck has the focus": {"focused": {"title": "ModelPlan", "frame": [0, 0, 580, 528]}},
        }.items():
            with self.subTest(name):
                _, record = self.run_step(raised={**self.RAISED, **change})
                self.assertEqual(record["status"], "fail")
                self.assertIn("the widget click did not bring the Deck to the front", record["reason"])

    def test_a_runner_that_cannot_put_the_other_app_in_front_fails_before_the_widget_click(self):
        for covered in ({**self.COVERED, "frontmostPid": self.APP}, {**self.COVERED, "order": self.RAISED["order"]}):
            host, record = self.run_step(covered=covered)
            self.assertEqual(record["status"], "fail")
            self.assertIn("not in front of the Deck before the click", record["reason"])
            self.assertNotIn(("click", 28, 113), host.calls)

    def test_the_walk_detaches_the_deck_first_and_the_gating_leg_runs_the_step(self):
        steps = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
        chosen = {s["id"]: s for s in d.select_steps(steps, profile("synthetic"), "en")}
        step = chosen["cockpit-widget-raise"]
        ops = [a["op"] for a in step["actions"]]
        self.assertLess(ops.index("dragStrip"), ops.index("raiseFromWidget"))
        self.assertNotIn("reportOnly", step)


class LcdPageWitness(unittest.TestCase):
    """macrevb-1841-1 and -2: a pressed page key proves nothing about the LCD, and widget steps must not name wording."""
    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

    def tree(self, key, table=None, rows=0, body=None):
        deck = [{"role": "AXCheckBox", "title": key, "label": key, "value": "1", "frame": [10, 10, 70, 40]}]
        if table:
            kids = [{"role": "AXStaticText", "value": "x", "frame": [1, 1, 5, 5]}] * rows
            if body:
                kids = kids + [{"role": "AXGroup", "dom": body, "frame": [1, 1, 5, 5]}]
            deck.append({"role": "AXTable", "label": table, "frame": [20, 60, 440, 230], "children": kids})
        return {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": deck}]}

    def run_checks(self, step_id, tree, stats=None):
        step = next(s for s in self.STEPS if s["id"] == step_id)
        walk = walker(FakeHost(tree=tree, stats=stats), Path(tempfile.mkdtemp()), [])
        for check in step["checks"]:
            walk.check(check, walk.out, {})

    def test_range_and_tab_steps_also_need_the_quota_table(self):
        for step_id, key in (("deck-range-7d", "7 days"), ("j-tab-all", "All")):
            with self.assertRaises(w.WalkthroughError, msg=step_id):
                self.run_checks(step_id, self.tree(key))

    def test_widget_steps_find_the_sliver_and_size_menu_by_identifier_only(self):
        wanted = {"widget-collapse", "widget-reveal", "widget-collapse-off", "widget-size-S", "widget-size-L", "widget-size-M"}
        for step in self.STEPS:
            if step["id"] in wanted:
                self.assertNotIn("Quota Gauges", json.dumps(step["actions"] + step["checks"]), step["id"])
                self.assertNotIn("Quota Bar", json.dumps(step["actions"] + step["checks"]), step["id"])

    def test_size_menu_items_are_pressed_by_id(self):
        tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": [
            {"role": "AXButton", "id": "dock.ignition", "frame": [5, 5, 48, 48]},
            {"role": "AXMenuItem", "id": "dock.menu.size", "frame": [5, 5, 50, 20]},
            {"role": "AXMenuItem", "id": "dock.menu.size.small", "frame": [5, 30, 50, 20]},
            {"role": "AXButton", "id": "dock.subscription.a", "frame": [0, 0, 48, 48]}]}]}
        host = FakeHost(tree=tree)
        walk = walker(host, Path(tempfile.mkdtemp()), [])
        walk.op_chooseWidgetSize({"widget": "ax:dock.ignition", "menu": "ax:dock.menu.size", "item": "ax:dock.menu.size.small", "size": [48, 48]})
        presses = [c for c in host.calls if c[0] == "press"]
        self.assertEqual(presses[-1][2:4], ("id", "dock.menu.size.small"))


FIXTURES = Path(__file__).resolve().parent / "fixtures" / "walk1841"
PAGE_STEPS = {"usage": "j-page-subscription", "models": "j-page-effort", "where": "j-page-breakdown"}
LEGS = ("en", "enblack", "syn")  # silver, black desktop and the synthetic profile of walk 49557856387 (v1841)


def recorded(leg, page):
    """The ModelPlan window of the recorded accessibility tree, as the helper wrote it (synthetic data only)."""
    return json.loads((FIXTURES / ("%s-%s.json" % (leg, page))).read_text(encoding="utf-8"))


def nodes_of(tree, role):
    return [n for n, _ in w.nodes(tree) if n.get("role") == role]


class RecordedPageTrees(unittest.TestCase):
    """macrevb-1841-2 on the recorded trees: WebKit hands out no id for unnamed groups (not one 'dom' value in any tree of
    the three legs), so a page step proves its own body from text and structure that really are in those trees."""
    STEPS = {s["id"]: s for s in json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]}
    STATS = json.loads((FIXTURES / "recorded-stats.json").read_text(encoding="utf-8"))

    class Host(FakeHost):
        def __init__(self, tree, stats):
            super().__init__(tree=tree)
            self.recorded, self.area = stats, None

        def capture(self, path, rect=None):
            self.area = rect
            Path(path).write_bytes(b"png")

        def helper(self, *arguments):
            if arguments[0] == "stats":
                # The recorded numbers: a small text area measures as text, anything else as the table.
                return self.recorded.get("text") if self.area and self.area[3] < 20 and "text" in self.recorded else self.recorded["table"]
            return super().helper(*arguments)

    def run_checks(self, step_id, tree, stats, only=None):
        walk = walker(self.Host(tree, stats), Path(tempfile.mkdtemp()), [])
        for check in self.STEPS[step_id]["checks"]:
            if next(iter(check)) in ("differsFrom", "matches") or (only and next(iter(check)) not in only):
                continue
            walk.check(check, walk.out, {})

    def stats(self, leg, page):
        return self.STATS["%s-%s" % (leg, page)]

    def test_every_page_step_passes_on_its_own_recorded_tree_in_all_three_legs(self):
        for leg in LEGS:
            for page, step in PAGE_STEPS.items():
                with self.subTest(leg=leg, page=page):
                    self.run_checks(step, recorded(leg, page), self.stats(leg, page))

    @staticmethod
    def new_page(page, title):
        """The recorded trees show Usage and Where before the #2501 layout and stay as recorded. No tree of the new pages
        exists yet (it takes a Mac), so this puts one new conclusion line, written by hand, into the recorded synthetic one."""
        tree = recorded("syn", page)
        heading = nodes_of(tree, "AXHeading")[0]
        heading["title"] = title
        heading["children"] = [dict(heading["children"][0], value=title)]
        return tree

    def test_the_new_conclusion_lines_prove_their_own_page(self):
        stats = self.stats("syn", "usage")
        for title in ("7 days 20M tokens", "7 days"):
            usage = self.new_page("usage", title)
            self.run_checks("j-page-subscription", usage, stats)
            with self.assertRaises(w.WalkthroughError):
                self.run_checks("j-page-effort", usage, stats, only=("absent",))
        where = self.new_page("where", "7 days \u00b7 0 sessions")
        self.run_checks("j-page-breakdown", where, self.stats("syn", "where"))
        with self.assertRaises(w.WalkthroughError):
            self.run_checks("j-page-effort", where, stats, only=("absent",))
        # Where's line starts with the range too: its session count keeps it from passing for Usage.
        nodes_of(where, "AXTable")[0]["label"] = nodes_of(recorded("syn", "usage"), "AXTable")[0]["label"]
        with self.assertRaises(w.WalkthroughError) as raised:
            self.run_checks("j-page-subscription", where, stats, only=("opened", "absent"))
        self.assertIn("still on screen", str(raised.exception))

    def test_no_recorded_tree_carries_a_dom_value_so_no_step_may_ask_for_one(self):
        for leg in LEGS:
            for page in ("quota", *PAGE_STEPS):
                self.assertFalse([n for n, _ in w.nodes(recorded(leg, page)) if "dom" in n], (leg, page))
        for step in self.STEPS.values():
            self.assertNotIn("dom^", json.dumps(step), step["id"])
        for name in ("models.ts", "usage.ts", "where.ts"):
            found = list((ROOT.parents[2] / "cockpit/src/skins/te").rglob(name))
            self.assertTrue(found, name)
            self.assertNotIn("te-body-", found[0].read_text(encoding="utf-8"), name)  # the ids had no use: removed

    def test_each_page_step_fails_on_each_other_page_and_on_the_quota_tree(self):
        for leg in LEGS:
            for page, step in PAGE_STEPS.items():
                for other in ("quota", *(p for p in PAGE_STEPS if p != page)):
                    with self.subTest(leg=leg, step=step, tree=other), self.assertRaises(w.WalkthroughError):
                        self.run_checks(step, recorded(leg, other), self.stats(leg, other))

    def test_the_body_witness_alone_rejects_every_other_body(self):
        """Without the key and title checks: the witness of each page is not satisfied by the other two bodies or Quota."""
        for leg in LEGS:
            for page, step in PAGE_STEPS.items():
                for other in ("quota", *(p for p in PAGE_STEPS if p != page)):
                    with self.subTest(leg=leg, step=step, tree=other), self.assertRaises(w.WalkthroughError):
                        self.run_checks(step, recorded(leg, other), self.stats(leg, other), only=("opened", "anyOf", "absent"))
                    # the title and key checks are excluded above only for models/where/usage tables; the witness is what stops it

    def test_quota_body_under_the_right_key_and_title_fails(self):
        """The Deck selects the key and shows the page's title but draws Quota's body (macrevb-1841-2)."""
        for leg in LEGS:
            for page, step in PAGE_STEPS.items():
                tree = recorded(leg, "quota")
                key = {"usage": "Usage", "models": "Models", "where": "Where"}[page]
                for node in nodes_of(tree, "AXCheckBox"):
                    if node.get("title") in ("Quota", "Usage", "Models", "Where"):
                        node["value"] = "1" if node["title"] == key else "0"
                own_title = nodes_of(recorded(leg, page), "AXTable")[0]["label"]
                for table in nodes_of(tree, "AXTable"):
                    table["label"] = own_title
                with self.subTest(leg=leg, page=page), self.assertRaises(w.WalkthroughError) as raised:
                    self.run_checks(step, tree, self.stats(leg, "quota"))
                self.assertTrue(any(word in str(raised.exception) for word in ("not on screen", "alternatives", "holds content", "still on screen")),
                                str(raised.exception))

    def test_the_knob_step_runs_only_where_the_seed_has_a_model_ladder(self):
        """Connector thread on 0214cd7df: the synthetic leg has no model ladder, so its knob would stay disabled. The step is
        profile-gated: the synthetic seed never selects it, every dogfood variant does (and it passed there in 49513172435)."""
        steps = list(self.STEPS.values())
        synthetic = profile("synthetic")
        dogfood = profile("dogfood")
        self.assertEqual(self.STEPS["deck-knob"]["profiles"], ["dogfood"])
        for language in ("en", "zh-Hans"):
            self.assertNotIn("deck-knob", [s["id"] for s in d.select_steps(steps, synthetic, language)])
            chosen = [s["id"] for s in d.select_steps(steps, dogfood, language)]
            self.assertIn("deck-knob", chosen)
            self.assertLess(chosen.index("j-page-effort"), chosen.index("deck-knob"))

    def test_a_selected_key_with_no_page_fails(self):
        for page, step in PAGE_STEPS.items():
            tree = recorded("en", page)
            for node, _ in w.nodes(tree):
                node["children"] = [c for c in node.get("children") or [] if c.get("role") != "AXTable"]
            with self.subTest(page=page), self.assertRaises(w.WalkthroughError):
                self.run_checks(step, tree, self.stats("en", page))

    def test_the_blank_black_screen_with_its_empty_state_is_not_blank(self):
        # Recorded on the black desktop (enblack 39): the Where table measures 30 colours, 0.98 dominant, and the page
        # shows its empty state ("No projects recorded", 18 colours, 0.65 dominant on its own area).
        black = self.stats("enblack", "where")
        self.assertEqual((black["table"]["colours"], round(black["table"]["dominantShare"], 2)), (30, 0.98))
        self.assertGreater(black["table"]["dominantShare"], w.MAX_DOMINANT)
        self.run_checks("j-page-breakdown", recorded("enblack", "where"), black)

    def test_a_really_empty_screen_still_fails(self):
        tree = recorded("enblack", "where")
        black = self.stats("enblack", "where")
        for label, stats in (("nothing drawn anywhere", {"table": {"colours": 1, "dominantShare": 1.0}, "text": {"colours": 1, "dominantShare": 1.0}}),
                             ("the text is in the tree but not painted", {"table": black["table"], "text": {"colours": 2, "dominantShare": 0.99}})):
            with self.subTest(label), self.assertRaises(w.WalkthroughError) as raised:
                self.run_checks("j-page-breakdown", tree, stats)
            self.assertIn("blank render", str(raised.exception))
        # No empty-state text in the tree at all: the sparse measure is a blank render, as before.
        bare = recorded("enblack", "where")
        for node in w.nodes(bare):
            if node[0].get("value") == "No projects recorded":
                node[0]["value"] = "x"
        with self.assertRaises(w.WalkthroughError):
            self.run_checks("j-page-breakdown", bare, black)

    def test_the_other_pages_keep_the_strict_blank_check(self):
        usage = recorded("en", "usage")
        with self.assertRaises(w.WalkthroughError):
            self.run_checks("j-page-subscription", usage, {"table": {"colours": 30, "dominantShare": 0.98}})

    def test_any_of_and_empty_body_semantics(self):
        tree = recorded("syn", "models")
        walk = walker(self.Host(tree, self.stats("syn", "models")), Path(tempfile.mkdtemp()), [])
        walk.check({"emptyBody": "label^:Models · "}, walk.out, {})
        walk.check({"anyOf": [{"opened": "ax:nothing"}, {"emptyBody": "label^:Models · "}]}, walk.out, {})
        with self.assertRaises(w.WalkthroughError) as raised:
            walk.check({"anyOf": [{"opened": "ax:nothing"}, {"opened": "ax:nothing.either"}]}, walk.out, {})
        self.assertIn("none of the alternatives", str(raised.exception))
        quota = walker(self.Host(recorded("syn", "quota"), self.stats("syn", "quota")), Path(tempfile.mkdtemp()), [])
        with self.assertRaises(w.WalkthroughError):
            quota.check({"emptyBody": "label^:Quota · "}, quota.out, {})

    def test_zh_words_are_the_cockpit_strings(self):
        """No zh leg has run: every zh witness word must be the string table's own text."""
        strings = ROOT.parents[2] / "cockpit/src/strings/te"
        zh = profile("dogfood")["walk"]["targets"]["zh-Hans"]
        source = {name: (strings / (name + ".ts")).read_text(encoding="utf-8") for name in ("where", "common")}
        wanted = {  # witness target: (file, English entry, zh entry, the zh text the target starts, contains or equals)
            "title^:7 days": ("common", "'7d': '7 days'", "'7d': '7天'", "7天"),
            "value~: session": ("where", 'count: "{n} sessions"', 'count: "{n} 个会话"', "个会话"),
            "value:No projects recorded": ("where", 'noProjects: "No projects recorded"', 'noProjects: "没有项目记录"', "没有项目记录"),
            "value~:Compare only, nothing changes": ("common", 'compare: "Compare only, nothing changes', 'compare: "只是比较，不改任何设置', "只是比较，不改任何设置"),
        }
        for english, (name, en_entry, zh_entry, chinese) in wanted.items():
            self.assertIn(en_entry, source[name], english)
            self.assertIn(zh_entry, source[name], english)
            self.assertEqual(zh[english].split(":", 1)[1], chinese, english)
        # The zh legs ask for Chinese words: no English witness text is left in the retargeted page steps.
        for step_id in PAGE_STEPS.values():
            retargeted = json.dumps(d.retarget(self.STEPS[step_id]["checks"], zh), ensure_ascii=False)
            for english in ("7 days", "session", "Compare only", "No projects recorded"):
                self.assertNotIn(english, retargeted, step_id)


class Steps(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.out = Path(directory.name)

    def test_a_pass_writes_the_picture_tree_and_crop_named_in_the_manifest(self):
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "x", "frame": [1, 1, 2, 2]}]}]})
        step = {"id": "s", "title": "t", "expected": "e", "shot": {"crop": "ax:x"}, "checks": [{"exists": "ax:x"}]}
        record = walker(host, self.out, [step]).walk_steps()[0]
        self.assertEqual(record["status"], "pass")
        for key in ("file", "crop", "tree"):
            self.assertTrue((self.out / record[key]).exists())

    def test_window_shot_captures_the_smallest_window_holding_the_target(self):
        host = FakeHost({"windows": [{"frame": [0, 0, 900, 900], "children": [{"id": "x", "frame": [110, 110, 20, 20]}]}]},
                        windows=[{"id": 7, "onScreen": True, "bounds": [0, 0, 900, 900]},
                                 {"id": 9, "onScreen": True, "bounds": [100, 100, 300, 300]},
                                 {"id": 11, "onScreen": False, "bounds": [105, 105, 50, 50]}])
        step = {"id": "s", "title": "t", "expected": "e", "shot": {"window": "ax:x"}}
        record = walker(host, self.out, [step]).walk_steps()[0]
        self.assertIn(("capture_window", 9), host.calls)
        self.assertEqual(record["window"]["bounds"], [100, 100, 300, 300])
        self.assertTrue((self.out / record["window"]["file"]).exists())

    def test_a_declared_window_shot_cannot_pass_without_a_window_image(self):
        host = FakeHost({"windows": [{"title": "Deck", "role": "AXWindow", "frame": [0, 0, 580, 528]}]})
        step = {"id": "s", "title": "t", "expected": "e", "shot": {"window": "window:Deck"}}
        record = walker(host, self.out, [step]).walk_steps()[0]
        self.assertEqual(record["status"], "fail")
        self.assertIn("window capture", record["reason"])

    def test_selection_check_requires_a_web_area_and_rejects_selected_text(self):
        web = {"role": "AXWebArea", "frame": [0, 0, 580, 528], "hasSelection": True}
        deck = {"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": [web]}
        settings = {"role": "AXWindow", "title": "ModelPlan Settings", "frame": [10, 10, 456, 416], "children": []}
        host = FakeHost({"windows": [deck, settings]})
        walk = walker(host, self.out, [])
        with self.assertRaisesRegex(w.WalkthroughError, "selection"):
            walk.check({"noSelection": "window:ModelPlan"}, self.out, {})
        with self.assertRaisesRegex(w.WalkthroughError, "web area"):
            walk.check({"noSelection": "window:ModelPlan Settings"}, self.out, {})
        web["hasSelection"] = False
        walk.check({"noSelection": "window:ModelPlan"}, self.out, {})

    def window_png(self, hairline_row=None, height=60, width=100, colour=b"\x20\x22\x24\xff"):
        """A window capture: opaque with a clear 6 px margin, optionally one fully clear row (the owner's hairline)."""
        import struct
        import zlib
        rows = b""
        for y in range(height):
            clear = hairline_row == y
            rows += b"\x00" + b"".join(b"\x00\x00\x00\x00" if clear or x < 6 or x >= width - 6 else colour for x in range(width))
        def chunk(kind, body):
            return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body) & 0xFFFFFFFF)
        return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))

    def gap_step(self, png):
        class Host(FakeHost):
            def capture_window(self, path, window_id):
                Path(path).write_bytes(png)
        host = Host({"windows": [{"frame": [0, 0, 100, 60], "children": [{"id": "x", "frame": [10, 10, 20, 20]}]}]},
                    windows=[{"id": 9, "onScreen": True, "bounds": [0, 0, 100, 60]}])
        step = {"id": "s", "title": "t", "expected": "e", "shot": {"window": "ax:x"}, "checks": [{"noGaps": "window"}]}
        return walker(host, self.out, [step]).walk_steps()[0]

    def test_no_gaps_passes_a_solid_window_silhouette(self):
        self.assertEqual(self.gap_step(self.window_png())["status"], "pass")

    def test_no_gaps_fails_a_one_pixel_transparent_row_inside_the_silhouette(self):
        record = self.gap_step(self.window_png(hairline_row=16))
        self.assertEqual(record["status"], "fail")
        self.assertIn("row(s) 16", record["reason"])
        self.assertEqual(record["measures"]["silhouetteGapRows"], [16])

    def test_no_gaps_without_a_window_capture_fails(self):
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "children": []}]})
        step = {"id": "s", "title": "t", "expected": "e", "checks": [{"noGaps": "window"}]}
        self.assertEqual(walker(host, self.out, [step]).walk_steps()[0]["status"], "fail")

    def test_finish_samples_the_plate_inside_the_transparent_window_margin(self):
        host = FakeHost(stats={"plateLuma": 0})
        walk = walker(host, self.out, [])
        shot = self.out / "deck.window.png"
        for finish, shade, wrong_finish in (("silver", 190, "black"), ("black", 40, "silver")):
            with self.subTest(finish=finish):
                shot.write_bytes(self.window_png(colour=bytes((shade, shade, shade, 255))))
                record = {"window": {"file": shot.name}}
                walk.finish = finish
                walk.check({"finish": True}, self.out, record)
                self.assertEqual(record["measures"]["plateLuma"], shade)
                walk.finish = wrong_finish
                with self.assertRaisesRegex(w.WalkthroughError, "captured plate does not look"):
                    walk.check({"finish": True}, self.out, record)

    def test_press_passes_the_scope_to_the_helper(self):
        host = FakeHost()
        walker(host, self.out, []).op_press({"by": "subrole", "value": "AXCloseButton", "within": "section-subs"})
        self.assertEqual(host.calls[-1], ("press", 42, "subrole", "AXCloseButton", "section-subs"))

    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

    def test_size_steps_measure_the_rendered_tile_and_capture_the_widget(self):
        for size, points in (("S", 48), ("M", 56), ("L", 64)):
            step = next(s for s in self.STEPS if s["id"] == "widget-size-" + size)
            self.assertEqual(step["shot"]["window"], w.WIDGET_WINDOW)
            self.assertIn({"frameSize": {"target": w.WIDGET_TILES, "size": [points, points]}}, step["checks"])
            with self.assertRaises(w.WalkthroughError):
                walk = walker(FakeHost({"windows": [widget(side=points + 8)]}), self.out, [])
                walk.check(step["checks"][0], self.out, {})

    def test_glance_walk_uses_a_real_status_click_and_captures_the_glance_window(self):
        step = next(s for s in self.STEPS if s["id"] == "glance-open")
        self.assertEqual(step["actions"][0], {"op": "click", "target": "status-item"})
        self.assertEqual(step["shot"]["window"], "ax:te.glance")
        self.assertIn({"absent": w.DECK_WINDOW}, step["checks"])

    def test_glance_must_have_the_size_its_geometry_states(self):
        check = next(c for s in self.STEPS if s["id"] == "glance-open" for c in s["checks"] if "frameSize" in c)
        width, height = w.glance_size()
        for size, status in (([width, height], True), ([width - 16, height - 28], False), ([width, height + 1], False)):
            glance = {"windows": [{"id": "te.glance", "frame": [100, 30] + size, "children": []}]}
            walk = walker(FakeHost(glance), self.out, [])
            with self.subTest(size=size):
                if status:
                    walk.check(check, self.out, {})
                else:
                    with self.assertRaisesRegex(w.WalkthroughError, "te.glance measures"):
                        walk.check(check, self.out, {})
        line = "    static let size = CGSize(width: 10, height: 20)\n"
        self.assertEqual(w.glance_size(line), [10, 20])
        for source in ("", line + line, "    // static let size = CGSize(width: 10, height: 20)\n"):
            with self.assertRaisesRegex(w.WalkthroughError, "expected once"):
                w.glance_size(source)

    def test_the_first_reading_is_timed_from_the_hook_not_from_launch(self):
        tree = {"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "dock.subscription.0", "frame": [1, 1, 2, 2]}]}]}
        host = FakeHost(tree)
        walk = walker(host, self.out, [{"id": "first-run-done", "title": "t", "expected": "e"}])
        seen = []
        walk.after_step["first-run-done"] = lambda: seen.append(w.await_reading(host, walk, host.now()))
        walk.walk_steps()
        self.assertEqual(len(seen), 1)
        self.assertIsNotNone(seen[0])

    def test_a_failed_action_is_still_photographed_and_blocks_dependents(self):
        steps = [{"id": "a", "title": "t", "expected": "e", "actions": [{"op": "click", "target": "ax:gone"}]},
                 {"id": "b", "title": "t", "expected": "e", "requires": ["a"]}]
        first, second = walker(FakeHost(), self.out, steps).walk_steps()
        self.assertEqual(first["status"], "fail")
        self.assertIn("ax:gone", first["reason"])
        self.assertTrue((self.out / first["file"]).exists())
        self.assertEqual((second["status"], second["file"]), ("not-run", None))
        self.assertEqual(second["reason"], "needs a")

    def test_when_runs_nested_actions_only_for_the_flow_on_screen(self):
        tree = {"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "pick", "frame": [1, 1, 2, 2]},
                                                                  {"id": "tool.a", "frame": [3, 3, 2, 2]}]}]}
        host = FakeHost(tree)
        walk = walker(host, self.out, [])
        walk.op_when({"op": "when", "present": "ax:pick", "then": [{"op": "click", "target": "ax^:tool."}]})
        walk.op_when({"op": "when", "absent": "ax:pick", "then": [{"op": "click", "target": "ax:gone"}]})
        walk.op_when({"op": "when", "present": "ax:gone", "then": [{"op": "click", "target": "ax:gone"}]})
        self.assertEqual([c for c in host.calls if c[0] == "click"], [("click", 4.0, 4.0)])

    def test_when_equals_reads_the_control_value(self):
        tree = {"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "on", "value": "On", "frame": [1, 1, 2, 2]},
                                                                  {"id": "off", "value": "Off", "frame": [5, 5, 2, 2]}]}]}
        host = FakeHost(tree)
        walk = walker(host, self.out, [])
        walk.op_when({"op": "when", "equals": {"target": "ax:off", "value": "On"}, "then": [{"op": "click", "target": "ax:off"}]})
        walk.op_when({"op": "when", "equals": {"target": "ax:on", "value": "On"}, "then": [{"op": "click", "target": "ax:on"}]})
        self.assertEqual([c for c in host.calls if c[0] == "click"], [("click", 2.0, 2.0)])

    def test_await_absent_fails_when_the_target_stays(self):
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "looking", "frame": [1, 1, 2, 2]}]}]})
        walk = walker(host, self.out, [])
        walk.op_awaitAbsent({"target": "ax:gone"})
        with self.assertRaises(w.WalkthroughError):
            walk.op_awaitAbsent({"target": "ax:looking", "timeout": 2})

    def test_blank_render_fails(self):
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "id": "x"}]}, stats={"colours": 2, "dominantShare": 0.99})
        step = {"id": "s", "title": "t", "expected": "e", "checks": [{"nonblank": "ax:x"}]}
        record = walker(host, self.out, [step]).walk_steps()[0]
        self.assertEqual(record["status"], "fail")
        self.assertIn("blank", record["reason"])

    def test_new_window_is_measured_against_the_start_of_the_step(self):
        host = FakeHost(windows=[{"id": 1, "onScreen": True}])
        step = {"id": "s", "title": "t", "expected": "e", "checks": [{"newWindow": True}]}
        self.assertEqual(walker(host, self.out, [step]).walk_steps()[0]["status"], "fail")


    def crop_steps(self, check):
        crop = {"crop": "ax:x"}
        return [{"id": "a", "title": "t", "expected": "e", "shot": crop},
                {"id": "b", "title": "t", "expected": "e", "shot": crop, "checks": [check]}]

    def compared(self, share, check):
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "id": "x"}]})
        host.share = share
        return walker(host, self.out, self.crop_steps(check)).walk_steps()[1]

    def test_pixel_comparison_is_recorded_and_decides(self):
        record = self.compared(0.002, {"differsFrom": {"step": "a", "min": 0.01}})
        self.assertEqual(record["status"], "fail")
        self.assertEqual(record["measures"]["changedShareFrom:a"], 0.002)
        self.assertEqual(self.compared(0.02, {"differsFrom": {"step": "a", "min": 0.01}})["status"], "pass")
        self.assertEqual(self.compared(0.02, {"matches": {"step": "a", "max": 0.005}})["status"], "fail")

    def test_comparing_with_a_step_that_has_no_crop_fails(self):
        step = {"id": "b", "title": "t", "expected": "e", "shot": {"crop": "ax:x"},
                "checks": [{"matches": {"step": "nothing", "max": 1}}]}
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "id": "x"}]})
        self.assertEqual(walker(host, self.out, [step]).walk_steps()[0]["status"], "fail")


class RocketReportOnly(unittest.TestCase):
    """D681 (owner 2026-12-10; D674, D670): steps that only exercise the rocket cockpit keep walking and reporting but
    never make the walkthrough fail. A step is marked by "reportOnly" in steps.json."""
    ROCKET = json.loads((ROOT.parents[2] / "tests/cockpit/rocket-frozen.json").read_text(
        encoding="utf-8"))["walkthroughSteps"]

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.out = Path(directory.name)

    def test_the_rocket_only_steps_are_marked_and_nothing_else_is(self):
        steps = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
        self.assertEqual({s["id"] for s in steps if s.get("reportOnly")}, {"air-1440x900", "air-1470x956"})
        self.assertFalse({"faders", "porthole-open", "j-press-strip"} & {s["id"] for s in steps})
        for step in steps:
            if step.get("reportOnly"):
                self.assertIn(step["reportOnly"], {"D681", "D700"}, step["id"])

    def test_a_failed_report_only_step_does_not_fail_the_walk_but_is_reported(self):
        steps = [{"id": "faders", "title": "t", "expected": "e", "reportOnly": "D681", "actions": [{"op": "click", "target": "ax:none"}]},
                 {"id": "plain", "title": "t", "expected": "e", "actions": [{"op": "click", "target": "ax:none"}]}]
        records = walker(FakeHost({"windows": []}), self.out, steps).walk_steps()
        self.assertEqual([r["status"] for r in records], ["fail", "fail"])
        self.assertTrue(records[0]["reportOnly"])
        self.assertNotIn("reportOnly", records[1])
        manifest = {"steps": records, "checks": []}
        self.assertEqual(w.failures(manifest), ["plain"])
        self.assertEqual(w.report_only_failures(manifest), ["faders"])
        self.assertIn("report-only", w.summary({"sourceSHA": "x", "steps": records, "checks": []}))

    def test_a_step_blocked_only_by_report_only_steps_is_report_only_too(self):
        steps = [{"id": "tour-4", "title": "t", "expected": "e", "reportOnly": "D681", "actions": [{"op": "click", "target": "ax:none"}]},
                 {"id": "tour-done", "title": "t", "expected": "e", "requires": ["tour-4"]},
                 {"id": "other", "title": "t", "expected": "e", "requires": ["missing"]}]
        records = walker(FakeHost({"windows": []}), self.out, steps).walk_steps()
        self.assertEqual([r["status"] for r in records], ["fail", "not-run", "not-run"])
        self.assertEqual(w.failures({"steps": records, "checks": []}), ["other"])
        self.assertEqual(w.report_only_failures({"steps": records, "checks": []}), ["tour-4", "tour-done"])


class NewChecks(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.out = Path(directory.name)

    def one(self, host, step):
        return walker(host, self.out, [{"id": "s", "title": "t", "expected": "e", **step}]).walk_steps()[0]

    def test_a_host_without_the_display_mode_skips_and_does_not_fail(self):
        class Modes(FakeHost):
            def helper(self, *arguments):
                if arguments[0] == "modes":
                    return [{"width": 1920, "height": 1080}]
                return super().helper(*arguments)
        record = self.one(Modes(), {"actions": [{"op": "setDisplay", "size": [1470, 956]}]})
        self.assertEqual(record["status"], "skipped")
        self.assertIn("1920x1080", record["reason"])
        self.assertEqual(w.failures({"steps": [record], "checks": []}), [])

    def test_the_reported_tile_frame_opens_the_matching_card(self):
        class HoverHost(FakeHost):
            def helper(self, *args):
                if args[0] == "move":
                    self.tree = {"windows": [widget()]}
                    if args[1] == 28 and args[2] == 154:
                        self.tree["windows"][0]["children"].append(
                            {"id": "dock.card.text.name", "value": "A", "frame": [100, 10, 80, 20]})
                return super().helper(*args)

        step = {"actions": [{"op": "hoverTile", "index": 0}], "checks": [{"cardNamed": True}]}
        host = HoverHost({"windows": [widget()]})
        self.assertEqual(self.one(host, step)["status"], "pass")
        self.assertIn(("move", 28, 154, 0.5), host.calls)
        self.assertNotIn("click", [call[0] for call in host.calls])
        step["actions"][0]["index"] = 1
        self.assertEqual(self.one(HoverHost({"windows": [widget()]}), step)["status"], "fail")

    def test_tile_hover_tracks_the_same_id_after_parking(self):
        class MovingTile(FakeHost):
            def helper(self, *args):
                if args[0] == "move" and args[1:3] == (420, 496):
                    moved = widget(y=220)
                    if removed:
                        del moved["children"][1]
                    self.tree = {"windows": [moved]}
                elif args[0] == "move" and args[1:3] == (28, 274):
                    self.tree["windows"][0]["children"].append(
                        {"id": "dock.card.text.name", "value": "A", "frame": [100, 10, 80, 20]})
                return super().helper(*args)

        step = {"actions": [{"op": "hoverTile", "index": 0}], "checks": [{"cardNamed": True}]}
        for removed in (False, True):
            with self.subTest(removed=removed):
                host = MovingTile({"windows": [widget()]})
                result = self.one(host, step)
                if removed:
                    self.assertEqual(result["status"], "fail")
                    self.assertIn("target not on screen: ax:dock.subscription.a", result["reason"])
                    self.assertFalse([call for call in host.calls if call[0] == "move" and len(call) == 4])
                else:
                    self.assertEqual(result["status"], "pass", result["reason"])
                    self.assertIn(("move", 28, 274, 0.5), host.calls)
                self.assertNotIn(("move", 28, 154, 0.5), host.calls)

    def test_native_range_uses_the_requested_third_and_checks_the_slider_value(self):
        class SliderHost(FakeHost):
            def helper(self, *args):
                if args[0] == "click":
                    self.tree["windows"][0]["children"][0]["value"] = values[int((args[1] - 60) // 80)]
                return super().helper(*args)

        for language, values in (("en", ("Today", "7d", "30d")), ("zh-Hans", ("今天", "7天", "30天"))):
            steps = {s["id"]: s for s in d.select_steps(DogfoodSeed.STEPS, DogfoodSeed.SEED, language)}
            for index, suffix in enumerate(("today", "7d", "30d")):
                with self.subTest(language=language, suffix=suffix):
                    step = steps["deck-range-" + suffix]
                    slider = {"id": "range-lever", "role": "AXSlider", "label": "Time range", "value": values[1],
                              "frame": [60, 20, 240, 24]}
                    window = {"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": [slider]}
                    host = SliderHost({"windows": [window]})
                    walk = walker(host, self.out, [])
                    action = step["actions"][0]
                    getattr(walk, "op_" + action["op"])(action)
                    self.assertIn(("click", 100 + 80 * index, 32), host.calls)
                    walk.check(step["checks"][0], self.out, {})
                    slider["value"] = values[(index + 1) % len(values)]
                    with self.assertRaises(w.WalkthroughError):
                        walk.check(step["checks"][0], self.out, {})
                    if suffix == "7d":
                        self.assertEqual(steps["j-page-subscription"]["actions"][0], action)

    def test_native_subscription_knob_and_alerts_use_the_recorded_controls(self):
        steps = {s["id"]: s for s in DogfoodSeed.STEPS}
        window = {"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": [
            {"role": "AXHeading", "title": "Alerts 1 unread Press Alerts again to close", "value": "2", "frame": [90, 280, 200, 20]},
            {"id": "key-sub-1", "label": "1 openai", "value": "1", "frame": [10, 80, 60, 40]},
            {"id": "key-alert", "label": "Alerts", "value": "1", "frame": [10, 340, 60, 40]},
            {"id": "knob", "label": "Tier knob", "value": "Current M", "frame": [460, 420, 100, 100]},
            {"role": "AXStaticText", "value": "1 unread", "frame": [90, 300, 80, 20]},
        ]}
        host = FakeHost({"windows": [window]})
        walk = walker(host, self.out, [])
        for step_id, index, expected in (
            ("j-tab-second", 0, ("click", 40, 100)),
            ("deck-knob", 2, ("move", 510, 470, 0.5)),
            ("j-alert-open", 0, ("click", 40, 360)),
        ):
            with self.subTest(step=step_id):
                action = steps[step_id]["actions"][index]
                getattr(walk, "op_" + action["op"])(action)
                self.assertIn(expected, host.calls)
        for step_id, count in (("j-tab-second", 1), ("j-alert-open", 2)):
            for check in steps[step_id]["checks"][:count]:
                walk.check(check, self.out, {})
        # The heading's title alone is not the panel's unread text.
        window["children"].pop()
        with self.assertRaises(w.WalkthroughError):
            walk.check(steps["j-alert-open"]["checks"][1], self.out, {})

    def test_settings_dismisses_alerts_before_sending_the_shortcut(self):
        class AlertHost(FakeHost):
            def helper(self, *args):
                if args == ("click", 40, 360):
                    alert["value"] = "0"
                if args == ("key", "cmd-comma") and alert["value"] == "1":
                    raise w.WalkthroughError("Alerts still owns the Deck input")
                return super().helper(*args)

        alert = {"id": "key-alert", "label": "Alerts", "value": "1", "frame": [10, 340, 60, 40]}
        window = {"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": [alert]}
        host = AlertHost({"windows": [window]})
        walk = walker(host, self.out, [])
        step = next(s for s in DogfoodSeed.STEPS if s["id"] == "settings-window")
        for action in step["actions"][:2]:
            getattr(walk, "op_" + action["op"])(action)
        self.assertLess(host.calls.index(("click", 40, 360)), host.calls.index(("key", "cmd-comma")))

    def test_tile_card_map_uses_the_card_from_the_hover_observation(self):
        class HoverHost(FakeHost):
            def helper(self, *args):
                if args[0] == "move":
                    self.card = {154: "A", 212: second_name}.get(args[2])
                if args[0] == "tree":
                    widget_window = widget()
                    if self.card is not None:
                        widget_window["children"].append(
                            {"id": "dock.card.text.name", "value": self.card, "frame": [100, 10, 80, 20]})
                        self.card = None
                    return {"windows": [widget_window]}
                return super().helper(*args)

        step = {"actions": [{"op": "tileCardMap"}]}
        for second_name, status in (("B", "pass"), ("A", "fail")):
            with self.subTest(second_name=second_name):
                host = HoverHost()
                host.card = None
                record = self.one(host, step)
                self.assertEqual(record["status"], status)
                self.assertEqual([(r["tile"], r["card"]) for r in record["measures"]["tileCards"]],
                                 [("A", "A"), ("B", second_name)])
                if status == "fail":
                    self.assertIn("card at tile 'B' shows 'A'", record["reason"])

    def test_second_card_uses_the_same_observation_for_capture_and_checks(self):
        step = next(s for s in DogfoodSeed.STEPS if s["id"] == "d-card-second").copy()
        step.pop("requires")
        card_frame = [60, 180, 240, 199]

        class CardHost(FakeHost):
            def helper(self, *args):
                if args[0] == "move" and args[1:3] == (28, 212):
                    self.tree = {"windows": [widget(), {"role": "AXWindow", "frame": card_frame, "children": [
                        {"id": "dock.card.text.name", "value": card_name, "frame": [80, 190, 80, 20]}]}]}
                if args[0] == "tree":
                    observed = self.tree
                    self.tree = {"windows": [widget()]}
                    return observed
                return super().helper(*args)

        for card_name, status in (("B", "pass"), ("A", "fail")):
            with self.subTest(card_name=card_name):
                host = CardHost({"windows": [widget()]}, [{"id": 1, "bounds": card_frame, "onScreen": True}])
                report = self.one(host, step)
                self.assertEqual(report["status"], status, report["reason"])
                self.assertEqual(report["window"]["bounds"], card_frame)
                if status == "fail":
                    self.assertIn("card shows 'A', expected 'B'", report["reason"])

    @staticmethod
    def published(name, efforts=("low", "medium", "high")):
        """One model as `modelplan publication --json` writes it (testdata/contract-v1/F01-publication.json)."""
        native = "-".join(["gpt", name.split()[0][4:], name.split()[1].lower()])
        return {"id": native + "-published", "name": name, "harnessIds": {"codex": [native]}, "efforts": [{"effort": e} for e in efforts]}

    def test_the_published_models_come_from_the_run_and_only_from_a_good_answer(self):
        class Result:
            def __init__(self, code, text):
                self.returncode, self.stdout = code, text

        contract = (ROOT.parents[3] / "testdata/contract-v1/F01-publication.json").read_text(encoding="utf-8")
        models = w.published_models(Result(0, contract))
        self.assertTrue(models)
        two = next(m for m in models if len(m["efforts"]) > 1)
        session = {"model": two["harnessIds"]["codex"][0], "effort": two["efforts"][0]["effort"]}
        self.assertEqual(w.published_model(models, session), two)
        self.assertIsNone(w.published_model(models, {**session, "effort": "unlisted"}))
        for bad in (Result(3, contract), Result(0, ""), Result(0, "[]"), Result(0, "{}")):
            self.assertEqual(w.published_models(bad), [])

    def test_knob_requires_the_seeded_models_preview_and_changed_pixels_in_both_languages(self):
        frame = [50, 30, 580, 528]
        windows = [{"id": 11, "bounds": frame, "onScreen": True}]
        for language, finish, model_label, knob_label, preview in (
            ("en", "silver", "Models", "Effort preview", "Preview "),
            ("en", "black", "Models", "Effort preview", "Preview "),
            ("zh-Hans", "silver", "模型", "档位预演", "预演 "),
            ("zh-Hans", "black", "模型", "档位预演", "预演 "),
        ):
            steps = d.select_steps(DogfoodSeed.STEPS, DogfoodSeed.SEED, language)
            step = next(s for s in steps if s["id"] == "deck-knob")
            # The keys as the runs of 2026-12-24 and 2026-12-25 recorded them: the later one shows no effort for GPT-6.1 Sol.
            before = (("Sol 6.1 M", "GPT-6.1 Sol"), ("Sol 6.2 M", "GPT-6.2 Sol"), ("Astra 6.2 H", "GPT-6.2 Astra"))
            after = (("Sol 6.1 ", "GPT-6.1 Sol"), ("Sol 6.2 M", "GPT-6.2 Sol"), ("Astra 6.2 ", "GPT-6.2 Astra"))
            sol61, sol62 = self.published("GPT-6.1 Sol"), self.published("GPT-6.2 Sol")
            for keys, models, display, shown, changed, status in (
                (before, [sol61, sol62], "", "GPT-6.2 Sol", 0.1, "pass"), (after, [sol62], "", "GPT-6.2 Sol", 0.1, "pass"),
                (before, [sol61], "", "GPT-6.1 Sol", 0.1, "pass"),  # the next publication may drop the other one
                (before[:1], [sol61, sol62], "", "GPT-6.1 Sol", 0.1, "pass"),  # the first one is under More
                (after, [sol62], "", "GPT-6.1 Sol", 0.1, "fail"),  # a preview of another model
                (after, [sol62], "", "GPT-6.2 Sol", 0, "fail"),  # nothing drawn differently
                (after, [sol62], "★", "GPT-6.2 Sol", 0.1, "fail"),  # a recommendation, not the observed effort
                (after, [sol61], "", "GPT-6.1 Sol", 0.1, "fail"),  # published with the effort, but the key lost it
                (before, [], "", "GPT-6.2 Sol", 0.1, "fail"),  # the screen alone does not choose a model
                (before, [self.published("GPT-6.2 Sol", ("medium",))], "", "GPT-6.2 Sol", 0.1, "fail"),  # nothing to turn to
            ):
                with self.subTest(language=language, finish=finish, keys=keys, models=models, display=display, shown=shown, changed=changed):
                    names = [name for _, name in keys]
                    class KnobHost(FakeHost):
                        def helper(self, *args):
                            display_node = self.tree["windows"][0]["children"][-1]
                            if args[0] == "click" and args[2] == 510:
                                display_node["label"] = names[int(args[1] - 120) // 100] + " " + display + "M"
                            if args[0] == "scroll":
                                display_node["label"] = preview + shown + " L · now M"
                                self.share = changed
                            return super().helper(*args)

                    tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": frame, "children": [
                        {"label": model_label, "value": "1", "frame": [150, 450, 80, 40]},
                        *({"id": "key-model-%d" % (n + 1), "label": key, "value": "0", "frame": [80 + 100 * n, 490, 80, 40]}
                          for n, (key, _) in enumerate(keys)),
                        {"label": knob_label, "frame": [480, 440, 80, 80]},
                        {"label": "", "frame": [400, 440, 50, 80]},
                    ]}]}
                    host = KnobHost(tree, windows)
                    walk = walker(host, self.out, [step])
                    walk.finish, walk.seed, walk.published = finish, DogfoodSeed.SEED, models
                    walk.targets = d.targets_for(DogfoodSeed.SEED, language)
                    walk.statuses["j-page-effort"] = "pass"
                    walk.crops["j-page-effort"] = "models.crop.png"
                    record = walk.run_step(1, step)
                    self.assertEqual(record["status"], status, record["reason"])
                    if status == "pass":
                        self.assertIn(("scroll", "down"), host.calls)

    def test_a_tile_that_says_a_sentence_opens_the_card_of_its_name(self):
        # Labels of run 51820178963; the used-up card's conclusion is the one #2864 rules.
        sentence = "Unknown plan · 2, 5-hour quota used up, back in 24m"
        for label, name, same in (
            ("Codex", "Codex", True), ("Codex, 5-hour quota 15% left, runs out in 30m", "Codex", True),
            ("Codex，5时额度剩 15%，预计 30分后用完", "Codex", True), (sentence, "Unknown plan · 2", True),
            (sentence, "Unknown plan", False), ("Unknown plan, 5-hour quota 12% left", "Unknown plan · 2", False),
            ("Codex, 5-hour quota 15% left", "Z.ai Coding Max", False), ("Codex, 5-hour quota 15% left", "", False),
            ("Codex, 5-hour quota 15% left", None, False), ("", "", False)):
            with self.subTest(label=label, name=name):
                self.assertEqual(w.names_tile(name, label), same)
        check = next(s for s in DogfoodSeed.STEPS if s["id"] == "card-empty-quota")["checks"][-1]
        for value, status in (("5-hour used up, back in 24m", True), ("Used up", False), ("5-hour used up", False),
                              ("Quota available", False), (None, False)):
            card = {"windows": [{"frame": [0, 0, 9, 9], "children": [
                {"id": "dock.card.text.te.conclusion", "value": value, "frame": [1, 1, 5, 5]}]}]}
            walk = walker(FakeHost(card), self.out, [])
            with self.subTest(value=value):
                if status:
                    walk.check(check, self.out, {})
                else:
                    with self.assertRaises(w.WalkthroughError):
                        walk.check(check, self.out, {})

    def test_collapsed_means_gone_or_much_smaller(self):
        big = {"windows": [{"frame": [0, 0, 90, 300], "children": [{"id": "g", "frame": [1, 1, 5, 5]}]}]}
        step = {"actions": [{"op": "remember", "target": "window-of:ax:g"}], "checks": [{"collapsed": "window-of:ax:g"}]}
        self.assertEqual(self.one(FakeHost(big), step)["status"], "fail")
        walk = walker(FakeHost({}), self.out, [])
        walk.remembered = [0, 0, 90, 300]
        walk.check({"collapsed": "window-of:ax:g"}, self.out, {})

    def test_toggle_open_clicks_the_widget_key_when_the_deck_only_flashes_during_prewarm(self):
        # A transient prewarm window cannot count as an open Deck.
        cockpit = {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": [700, 30, 541, 775], "children": [
                       {"role": "AXWebArea", "label": "ModelPlan Cockpit", "frame": [700, 30, 541, 775]}]}, widget()]}
        empty = {"windows": [widget()]}

        class Passing(FakeHost):
            def __init__(self):
                super().__init__(cockpit)
                self.trees = [cockpit, empty, empty]

            def helper(self, *arguments):
                if arguments[0] == "tree":
                    self.calls.append(arguments)
                    current = self.trees.pop(0) if self.trees else cockpit
                    return json.loads(json.dumps(current))
                return super().helper(*arguments)
        host = Passing()
        walker(host, self.out, []).op_toggleCockpit({"want": "open"})
        self.assertIn(("click", *w.centre(widget()["children"][0]["frame"])), host.calls)
        # A cockpit that stays open is left alone.
        steady = FakeHost(cockpit)
        walker(steady, self.out, []).op_toggleCockpit({"want": "open"})
        self.assertFalse([c for c in steady.calls if c[0] == "click"])

    def test_fits_uses_the_visible_area_below_the_menu_bar_and_above_the_dock(self):
        facts = {"screens": [{"frame": [0, 0, 1440, 900], "visible": [0, 70, 1440, 805]}]}
        self.assertEqual(w.visible_area(facts), [0, 25, 1440, 805])
        tall = {"windows": [{"frame": [800, 25, 600, 860], "label": "ModelPlan Cockpit"}]}
        walk = walker(FakeHost(tall), self.out, [])
        walk.facts = facts
        with self.assertRaises(w.WalkthroughError):
            walk.check({"fits": "label:ModelPlan Cockpit"}, self.out, {})

    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

    def test_the_air_steps_require_the_whole_te_deck_to_fit(self):
        for step_id in ("air-1440x900", "air-1470x956"):
            step = next(s for s in self.STEPS if s["id"] == step_id)
            self.assertIn({"fits": w.DECK_WINDOW}, step["checks"], step_id)

    def test_a_harness_fault_fails_the_step_and_the_walk_goes_on(self):
        class Broken(FakeHost):
            def helper(self, *arguments):
                if arguments[0] == "move":
                    raise TypeError("boom")
                return super().helper(*arguments)
        steps = [{"id": "a", "title": "t", "expected": "e", "actions": [{"op": "park"}]},
                 {"id": "b", "title": "t", "expected": "e"}]
        first, second = walker(Broken(), self.out, steps).walk_steps()
        self.assertEqual(first["status"], "fail")
        self.assertIn("TypeError", first["reason"])
        self.assertEqual(second["status"], "pass")


class KeychainLeg(unittest.TestCase):
    """#2587: the reported launch had one reader that needs Keychain access beside readable ones."""
    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

    def test_the_seed_holds_a_claude_sign_in_that_only_the_keychain_has(self):
        seed, plain = profile("keychain"), profile("synthetic")
        self.assertEqual(set(files(seed)) - set(files(plain)), {".claude/settings.json"})  # no .credentials.json
        self.assertNotIn("consent", seed)  # it waits for its own consent on the first-run page
        self.assertEqual({k: files(seed)[k] for k in (QUOTA, ACCOUNT)}, files(plain))
        ids = [s["id"] for s in d.select_steps(self.STEPS, seed, "en")]
        self.assertEqual(ids, seed["walk"]["only"])
        self.assertEqual(ids[:3], ["first-run-window", "keychain-waits", "first-run-done"])
        self.assertNotIn("keychain-waits", [s["id"] for s in d.select_steps(self.STEPS, plain, "en")])
        workflow = (ROOT.parents[3] / ".github/workflows/test-build-walkthrough.yml").read_text(encoding="utf-8")
        self.assertRegex(workflow, r"- leg: keychain\s+profile: keychain\s+language: en\s")

    def test_a_readable_tile_missing_at_launch_or_after_restart_fails(self):
        class Process:
            pid = 42

            def __init__(self, host):
                self.host, self.before = host, self.presses(host)

            def presses(self, host):
                return sum(1 for call in host.calls if call[0] == "press")

            def poll(self):
                return 0 if self.presses(self.host) > self.before else None  # exits on the Quit menu item

        class App(FakeHost):
            def launch_services(self, app, exe, args, env, log, deadline):
                Path(log.name).with_suffix(".stderr.log").touch()
                return Process(self)

            def run(self, command, env=None, stdin=None, timeout=None):
                return argparse.Namespace(returncode=0, stdout=json.dumps({"readers": [{"provider": "codex"}]}), stderr="")

        window = widget()  # its tiles read 50% and 20%
        tree = {"windows": [window], "extras": {"children": [{"role": "AXMenuBarItem", "frame": [700, 0, 60, 24]}]}}
        spoken = json.loads(json.dumps(window))  # the medium widget: a sentence, neither value nor help
        for tile, label in zip(spoken["children"][1:], ("A, 5-hour quota 50% left", "B, 5-hour quota used up, back in 23m")):
            del tile["value"]
            tile["label"] = label
        silent = json.loads(json.dumps(spoken))  # an unreadable tile names its window at most
        silent["children"][2]["label"] = "B, can't read"
        for shown, expected, status, missing in (
                (window, ["20%", "50%"], "pass", None), (window, ["50%", "20%", "41%"], "fail", ["41%"]),
                (spoken, ["0%", "50%"], "pass", None), (silent, ["50%", "0%"], "fail", ["0%"])):
            tree["windows"] = [shown]
            with tempfile.TemporaryDirectory() as out:
                host = App(tree, windows=[{"id": 7, "onScreen": True, "bounds": window["frame"]}])
                walk = walker(host, Path(out), [])
                walk.seed = {"walk": {"readable": expected}}
                checks = {c["check"]: c for c in w.walk_app(host, walk, "app", "cli", {}, Path(out))}
                for name in ("readable-tiles", "restart-readings"):
                    self.assertEqual(checks[name]["status"], status, (name, checks[name]))
                    self.assertEqual(checks[name]["detail"].get("missing") or None, missing, name)


class Guard(unittest.TestCase):
    def test_refuses_to_post_input_outside_a_hosted_runner(self):
        args = argparse.Namespace(out="unused", home="unused", app="unused")
        with mock.patch.dict(os.environ, {"RUNNER_ENVIRONMENT": "self-hosted"}):
            with self.assertRaises(SystemExit):
                w.run(args, FakeHost())


class CrashReportRedactionTests(unittest.TestCase):
    def sample(self):
        header = {"app_name": "ModelPlan", "app_version": "1.0", "incident_id": "6F0E2C1A-1111-2222-3333-444455556666"}
        body = {"procPath": "/Users/alice/Library/Developer/ModelPlan.app/Contents/MacOS/ModelPlan", "userID": 501,
                "hostName": "alices-mbp.local", "crashReporterKey": "ABCDEF12-3456-7890-ABCD-EF1234567890",
                "bundleInfo": {"CFBundleShortVersionString": "1.0", "CFBundleVersion": "14"},
                "exception": {"type": "EXC_BAD_ACCESS", "signal": "SIGSEGV", "codes": "0x0000000000000001, 0x0000000000000000"},
                "usedImages": [{"name": "ModelPlan", "path": "/Users/alice/ModelPlan.app/Contents/MacOS/ModelPlan",
                                "uuid": "11111111-2222-3333-4444-555555555555"},
                               {"name": "libsystem_kernel.dylib", "path": "/usr/lib/system/libsystem_kernel.dylib"}],
                "faultingThread": 1,
                "threads": [{"frames": [{"imageIndex": 1, "imageOffset": 1}]},
                            {"frames": [{"imageIndex": 0, "imageOffset": 4096, "symbol": "Cockpit.draw", "symbolLocation": 12},
                                        {"imageIndex": 1, "imageOffset": 77, "symbol": "mach_msg"}]}]}
        return json.dumps(header) + "\n" + json.dumps(body)

    def test_redacts_identifying_text_and_keeps_crashing_frames(self):
        out = w.redact_crash_report(self.sample(), ["alice", "alices-mbp.local"])
        text = json.dumps(out)
        for leaked in ("alice", "/Users", "alices-mbp", "11111111-2222", "6F0E2C1A", "ABCDEF12", "procPath", "501"):
            self.assertNotIn(leaked, text)
        self.assertEqual(out["exceptionType"], "EXC_BAD_ACCESS")
        self.assertEqual(out["appVersion"], "1.0")
        self.assertEqual([f["symbol"] for f in out["frames"]], ["Cockpit.draw", "mach_msg"])
        self.assertEqual(out["frames"][0]["image"], "ModelPlan")
        self.assertEqual(out["frames"][0]["imageOffset"], 4096)

    def test_scrub_text_removes_paths_uuids_and_names(self):
        text = w.scrub_text("at /Users/bob/x/y.swift:3 id 11111111-2222-3333-4444-555555555555 host mac-1", ["bob", "mac-1"])
        for leaked in ("/Users", "bob", "11111111", "mac-1"):
            self.assertNotIn(leaked, text)

    def test_keep_writes_only_redacted_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            home, out = Path(tmp) / "alice", Path(tmp) / "out"
            reports = home / "Library/Logs/DiagnosticReports"
            reports.mkdir(parents=True)
            out.mkdir()
            (reports / (w.APP_EXECUTABLE + "-1.ips")).write_text(self.sample(), encoding="utf-8")
            w.keep_crash_reports(home, [w.APP_EXECUTABLE + "-1.ips"], out)
            files = list((out / "crash-reports").iterdir())
            self.assertEqual([f.suffix for f in files], [".json"])
            self.assertNotIn("alice", files[0].read_text(encoding="utf-8"))

    def test_spaced_and_non_ascii_names_leave_no_fragment(self):
        for name in ("John Smith", "J\u00fcrgen M\u00fcller", "\u5f20\u4f1f"):
            body = json.loads(self.sample().split("\n", 1)[1])
            body["exception"]["type"] = "crash by " + name
            body["threads"][1]["frames"][0]["symbol"] = "open %s.txt" % name
            raw = "{}\n" + json.dumps(body)
            out = w.redact_crash_report(raw, [name])
            text = json.dumps(out, ensure_ascii=False) + json.dumps(out)
            for part in [name] + name.split():
                self.assertNotIn(part, text)
            self.assertEqual(out["frames"][0]["image"], "ModelPlan")
        self.assertNotIn("Smith", w.scrub_text("hello smith", ["John Smith"]))

    def test_unparseable_report_leaves_no_raw_text(self):
        self.assertIsNone(w.redact_crash_report("not json /Users/alice"))


class SlowAxReadTests(unittest.TestCase):
    """The walkthrough never stalls on a slow AX read: a slow read yields a truncated tree plus samples."""
    def walk(self, host, step):
        out = Path(tempfile.mkdtemp())
        walk = w.Walkthrough.__new__(w.Walkthrough)
        walk.host, walk.out, walk.pid = host, out, 77
        walk.app = Path("/x/ModelPlan.app")
        walk.steps, walk.seed, walk.screen = [step], {}, (1000, 800)
        walk.remembered, walk.results, walk.statuses, walk.after_step = None, [], {}, {}
        walk.frames_mirrored, walk.mirror_evidence, walk.crops, walk.measures = False, {}, {}, {}
        walk.expected_card = walk.facts = None
        walk.ax_events, walk.ax_event_count, walk.window_baseline = [], 0, set()
        return walk, out

    def host(self, tree_error=None, tree=None):
        class Slow(FakeHost):
            samples = []
            def helper(self, *arguments):
                if arguments[0] == "tree" and tree_error:
                    self.calls.append(arguments)
                    raise w.HelperTimeout("helper tree timed out after 30s")
                if arguments[0] == "tree" and tree is not None:
                    self.calls.append(arguments)
                    return dict(tree)
                return super().helper(*arguments)
            def sample(self, pid, path):
                self.samples.append(pid)
                Path(path).write_text("Call graph:\n    3 Thread_1  DispatchQueue_1: main\n    + 3 handle  (in ModelPlan) + 12  [0x1] /Users/alice/secret/App.swift:9\n    + 3 read  (in libsystem.dylib) + 4  [0x2]\n")
                return True
            def web_content_pids(self, parent):
                return [901]
        host = Slow(windows=[{"id": 5}])
        host.samples = []
        return host

    def test_timeout_returns_a_truncated_tree_and_saves_samples(self):
        host = self.host(tree_error=True)
        walk, out = self.walk(host, {})
        tree = walk.tree()
        self.assertTrue(tree["truncated"])
        self.assertEqual(host.samples, [77, 901])
        self.assertEqual(walk.ax_events[0]["sampled"], 2)
        self.assertFalse(list(out.rglob("*")), "no raw sample may land in the uploaded folder")
        text = json.dumps(walk.ax_events)
        for leak in ("alice", "/Users", "Thread_1", "0x1"):
            self.assertNotIn(leak, text)
        self.assertEqual(walk.ax_events[0]["topFrames"], ["handle"])
        self.assertEqual(walk.ax_events[0]["event"], "helper tree timed out after 30s")

    def test_truncated_tree_from_the_helper_is_sampled_too(self):
        host = self.host(tree={"windows": [], "extras": [], "truncated": True})
        walk, _ = self.walk(host, {})
        walk.tree()
        self.assertEqual(host.samples, [77, 901])

    def test_step_that_needs_only_windows_skips_the_tree_and_passes(self):
        step = {"id": "s", "title": "t", "expected": "e", "shot": {}, "checks": [{"newWindow": True}]}
        host = self.host(tree_error=True)
        host.windows = [{"id": 5}]
        walk, _ = self.walk(host, step)
        walk.window_baseline = set()
        with mock.patch.object(w, "window_ids", side_effect=[set(), {5}]):
            record = walk.run_step(1, step)
        self.assertEqual(record["status"], "pass")
        self.assertIsNone(record["tree"])
        self.assertFalse([c for c in host.calls if c[0] == "tree"])

    def test_step_that_reads_the_tree_fails_on_truncation_and_records_the_event(self):
        step = {"id": "s", "title": "t", "expected": "e", "shot": {}, "checks": [{"opened": "ax:x"}]}
        host = self.host(tree_error=True)
        walk, _ = self.walk(host, step)
        with mock.patch.object(w, "window_ids", return_value=set()):
            record = walk.run_step(1, step)
        self.assertEqual(record["status"], "fail")
        self.assertTrue(record["axEvents"])

    def test_absent_check_fails_on_a_truncated_or_timed_out_tree(self):
        # 1252-2 invariant: absence is never proven by incomplete evidence.
        for host in (self.host(tree_error=True), self.host(tree={"windows": [], "extras": [], "truncated": True})):
            walk, _ = self.walk(host, {})
            with self.assertRaises(w.WalkthroughError):
                walk.check({"absent": "ax:x"}, walk.out, {})
            with self.assertRaises(w.WalkthroughError):
                walk.op_assertAbsent({"target": "ax:x"})
            self.assertFalse(walk.is_absent("ax:x"))

    def test_absent_check_passes_on_a_complete_tree(self):
        walk, _ = self.walk(self.host(tree={"windows": [], "extras": []}), {})
        walk.check({"absent": "ax:x"}, walk.out, {})
        walk.op_assertAbsent({"target": "ax:x"})

    def test_await_absent_does_not_pass_on_an_incomplete_tree(self):
        walk, _ = self.walk(self.host(tree_error=True), {})
        clock = iter(range(0, 100, 10))
        walk.host.now = lambda: next(clock)
        walk.host.sleep = lambda s: None
        with self.assertRaises(w.WalkthroughError):
            walk.op_awaitAbsent({"target": "ax:x", "timeout": 15})

    def test_only_children_of_the_app_are_sampled(self):
        # 1252-1 invariant: only processes belonging to the app under test are sampled.
        ps = "10 1 /usr/bin/other\n20 77 /x/com.apple.WebKit.WebContent\n30 1 /y/com.apple.WebKit.WebContent\n"
        with mock.patch.object(w.subprocess, "run", return_value=mock.Mock(stdout=ps)):
            self.assertEqual(w.Host("h").web_content_pids(77), [20])

    def test_every_tree_predicate_fails_on_an_incomplete_tree(self):
        # 1252-2 invariant: an incomplete tree proves nothing (absence, collapse, visibility).
        walk, _ = self.walk(self.host(tree={"windows": [], "extras": [], "truncated": True}), {})
        walk.remembered = [0, 0, 100, 100]
        checks = [{"exists": "ax:x"}, {"opened": "ax:x"}, {"absent": "ax:x"}, {"checked": "ax:x"}, {"on": "ax:x"},
                  {"moved": "ax:x"}, {"changed": "ax:x"}, {"cardNamed": True}, {"collapsed": "ax:x"},
                  {"allOnScreen": "ax:x"}, {"fits": "ax:x"}, {"nonblank": "ax:x"}]
        for check in checks:
            with self.assertRaises(w.WalkthroughError, msg=str(check)):
                walk.check(check, walk.out, {})
        for action in ({"op": "toggleCockpit", "want": "open"}, {"op": "toggleCockpit", "want": "closed"},
                       {"op": "when", "absent": "ax:x", "then": []}, {"op": "when", "present": "ax:x", "then": []},
                       {"op": "when", "equals": {"target": "ax:x", "value": "1"}, "then": []}):
            with self.assertRaises(w.WalkthroughError, msg=str(action)):
                getattr(walk, "op_" + action["op"])(action)


if __name__ == "__main__":
    unittest.main()
