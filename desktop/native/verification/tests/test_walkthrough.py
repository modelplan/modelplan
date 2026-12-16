# SPDX-License-Identifier: MIT
import argparse
import datetime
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

    @unittest.skipUnless(shutil.which("go"), "requires Go to build the walkthrough engine")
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

    def engine_projection(self, cli, env):
        with subprocess.Popen([str(cli), "app-server", "--offline"], env=env,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0) as server:
            try:
                requests = [
                    ("initialize", {"sessionId": "acceptance-order", "protocolVersion": "1.0",
                                    "appVersion": "test", "capabilities": ["rows"]}),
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


def ring(name, y):
    return {"id": "dock.subscription." + name, "role": "AXButton", "value": "50%", "frame": [10.0, y, 44.0, 44.0]}


def widget(grip_y, ring_ys):
    children = [ring(str(i), y) for i, y in enumerate(ring_ys)]
    children.append({"id": "dock.grip.0", "frame": [12.0, grip_y, 30.0, 20.0]})
    return {"role": "AXWindow", "frame": [0.0, 100.0, 90.0, 300.0], "children": children}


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

    def test_point_is_inside_the_drag_region_at_any_scale(self):
        # Real CockpitShellLayout windows (page 636 wide): window height in page px -> strip top inside the window.
        # open full 905+34, closed full 939-(253-25), open short 635+34, closed short 669-(65-25); the title drag region
        # spans strip top - 3 .. strip top + 29 from the window top.
        for scale, height, strip_top in ((1.0, 939, 253), (0.85, 939, 253), (0.75, 939, 253), (1.0, 711, 25),
                                         (1.0, 669, 65), (0.85, 669, 65), (1.0, 629, 25), (0.8, 629, 25)):
            x0, y0 = 300.0, 120.0
            x, y = self.start([x0, y0, 636 * scale, height * scale])
            self.assertGreaterEqual((x - x0) / scale, 24); self.assertLessEqual((x - x0) / scale, 24 + 216)
            self.assertGreaterEqual((y - y0) / scale, strip_top - 3); self.assertLessEqual((y - y0) / scale, strip_top + 29)

    def test_detached_full_cockpit_at_100_percent_hits_the_drag_region(self):
        x, y = self.start([0.0, 0.0, 636.0, 939.0])
        self.assertEqual((x, y), (132.0, 266.0))  # region is y 250..282 from the window top, not the old 238


class TourLogTests(unittest.TestCase):
    """D641: a walk that misses the tour invite must say which gate input was false, so the tour log is a walk artifact."""
    def test_d641_walk_app_streams_the_tour_log_into_the_artifacts_and_stops_it(self):
        streams = []

        class Stream:
            stopped = False
            def terminate(self): self.stopped = True
            def wait(self, timeout=None): return 0

        class Host(FakeHost):
            def stream_log(self, command, log):
                streams.append((command, Stream()))
                log.write("invite inputs: entry=true\n")
                return streams[-1][1]

        with tempfile.TemporaryDirectory() as out:
            with mock.patch.object(w, "walk_app_logged", return_value=["ok"]):
                self.assertEqual(w.walk_app(Host(), None, "exe", "cli", {}, Path(out)), ["ok"])
            self.assertIn("invite inputs", (Path(out) / "tour.log").read_text(encoding="utf-8"))
        command, stream = streams[0]
        self.assertIn('subsystem == "org.modelplan.community" AND category == "tour"', command)
        self.assertIn("debug", command)
        self.assertTrue(stream.stopped)

    def test_d641_a_host_that_cannot_stream_still_walks(self):
        class Host(FakeHost):
            def stream_log(self, command, log):
                return None
        with tempfile.TemporaryDirectory() as out:
            with mock.patch.object(w, "walk_app_logged", return_value=["ok"]):
                self.assertEqual(w.walk_app(Host(), None, "exe", "cli", {}, Path(out)), ["ok"])


class TourInviteKeyTests(unittest.TestCase):
    """D641: Esc is the invite's Skip tour key, so no step may press it between the first widget and the invite step."""
    def test_d641_no_escape_key_between_first_run_done_and_the_invite_step(self):
        steps = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
        ids = [s["id"] for s in steps]
        window = steps[ids.index("first-run-done") + 1:ids.index("tour-invite-skipped")]
        self.assertIn("widget-found", [s["id"] for s in window])
        for step in window:
            keys = [a for a in step["actions"] if a.get("op") == "key"]
            self.assertEqual(keys, [], step["id"])
        invite = steps[ids.index("tour-invite-skipped")]
        self.assertIn({"absent": "ax:tour.skipInvite"}, invite["checks"])
        self.assertTrue(any(a.get("op") == "await" and a.get("target") == "ax:tour.skipInvite" for a in invite["actions"]))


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

    def test_click_first_takes_the_first_target_on_screen_and_fails_when_none_is(self):
        run = w.Walkthrough(FakeHost(tree=self.TREE), "App.app", "out", [], {}, (1000, 800))
        run.op_clickFirst({"targets": ["label:Nope", "label:Close"]})
        self.assertEqual(run.host.calls[-1][0], "click")
        with self.assertRaises(w.WalkthroughError):
            run.op_clickFirst({"targets": ["label:Nope"]})

    def test_a_closed_menu_item_exists_but_is_not_on_screen(self):
        self.assertIsNone(w.resolve(self.TREE, "ax:closed"))
        self.assertEqual(len(w.resolve_all(self.TREE, "ax:closed")), 1)

    def test_unknown_kind_is_an_error_not_a_miss(self):
        with self.assertRaises(w.WalkthroughError):
            w.resolve(self.TREE, "nonsense:x")


class Mirror(unittest.TestCase):
    def test_reflects_inside_the_widget_window_only_when_the_grip_reports_above_the_rings(self):
        tree = {"windows": [widget(110.0, [200.0, 300.0])]}
        self.assertTrue(w.unmirror_widget(tree))
        frames = {c["id"]: c["frame"] for c in tree["windows"][0]["children"]}
        self.assertEqual(frames["dock.grip.0"][1], 370.0)
        self.assertEqual(frames["dock.subscription.0"][1], 256.0)

    def test_true_frames_are_left_alone(self):
        tree = {"windows": [widget(370.0, [156.0, 256.0])]}
        self.assertFalse(w.unmirror_widget(tree))
        self.assertEqual(tree["windows"][0]["children"][0]["frame"][1], 156.0)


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


class Seed(unittest.TestCase):
    NOW = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
    SEED = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))

    def test_declared_shape(self):
        value = w.declared_quota(self.SEED, self.NOW)
        self.assertEqual(len(value["plans"]), len(value["windows"]))
        self.assertTrue(all(p["planId"].startswith("synthetic-") for p in value["plans"]))
        self.assertEqual(value["windows"][0]["observedAt"], "2025-12-31T23:59:45Z")

    def test_codex_reading_binds_the_granted_consent(self):
        value = w.codex_reading(self.SEED, self.NOW, {"storeEpoch": "e", "generation": 3})
        self.assertEqual(value["admission"], {"storeEpoch": "e", "generation": 3, "scope": "codex.runtime_usage"})
        self.assertEqual(value["windows"][0]["usedPercent"], 37)

    def test_child_gets_the_synthetic_home_and_nothing_else_of_the_runner(self):
        env = w.child_environment(Path("profile"))
        self.assertEqual(set(env), {"HOME", "CFFIXED_USER_HOME", "TMPDIR", "PATH", "LANG"})
        self.assertEqual(env["HOME"], env["CFFIXED_USER_HOME"])


class DogfoodSeed(unittest.TestCase):
    """seed-dogfood.json (owner build 6, 2026-11-27): realistic data, a step subset in zh-Hans and en."""
    NOW = datetime.datetime(2026, 11, 27, 9, 0, tzinfo=datetime.timezone.utc)
    SEED = json.loads((ROOT / "seed-dogfood.json").read_text(encoding="utf-8"))
    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
    STRINGS = ROOT.parents[2] / "cockpit/study/rocket-r1/strings"

    def test_realistic_shape(self):
        codex = w.codex_reading(self.SEED, self.NOW, {"storeEpoch": "e", "generation": 3})
        self.assertEqual(codex["plan"], "prolite")  # Pro 100
        self.assertEqual(codex["credits"]["count"], len(codex["credits"]["items"]))
        self.assertTrue(codex["credits"]["identityObserved"] and all(re.fullmatch("[0-9a-f]{64}", i["id"]) for i in codex["credits"]["items"]))
        self.assertEqual(codex["usageCredits"]["balance"], 1865)
        self.assertEqual({x["resetMode"] for x in codex["windows"]}, {"fixed"})
        quota = w.declared_quota(self.SEED, self.NOW)
        self.assertEqual({x["kind"] for x in quota["windows"]}, {"five_hour", "weekly", "monthly"})
        self.assertEqual(quota["resetCards"][0]["expiresAt"], "2026-11-28T15:00:00Z")
        models = {s["model"] for s in self.SEED["sessions"]} | {m["model"] for m in self.SEED["history"]["models"]}
        self.assertGreaterEqual(len(models - {"codex-auto-review"}), 4)
        self.assertIn("codex-auto-review", models)

    def test_seed_files_exist_before_the_consent_grant(self):
        """1298-1: the grant answers unknown_tool for a scope whose tool the detector cannot find yet."""
        home = Path(tempfile.mkdtemp())
        seen = {}

        class Recording(FakeHost):
            def run(self, command, env=None, stdin=None, timeout=None):
                args = command[2:]
                if args[:1] == ["grant"]:
                    seen["grant"] = {f["path"]: (home / f["path"]).exists() for f in self.SEED_FILES}
                    seen["allow"] = json.loads(stdin)["allow"]
                return argparse.Namespace(returncode=0, stdout=json.dumps(
                    {"storeEpoch": "e", "generation": 1, "consentTextVersion": "v"}), stderr="")
        Recording.SEED_FILES = self.SEED["files"]
        w.seed_profile(Recording(), "cli", home, self.SEED, self.NOW)
        self.assertTrue(seen["grant"] and all(seen["grant"].values()), seen)
        self.assertIn("antigravity.runtime_usage", seen["allow"])
        self.assertTrue((home / ".gemini/antigravity").is_dir())  # the detector's Antigravity signal

    def test_old_seed_shape_is_unchanged(self):
        seed = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
        self.assertNotIn("resetCards", w.declared_quota(seed, self.NOW))
        self.assertNotIn("credits", w.codex_reading(seed, self.NOW, {"storeEpoch": "e", "generation": 1}))
        self.assertEqual([s["id"] for s in d.select_steps(self.STEPS, seed, "en")], [s["id"] for s in self.STEPS if not s.get("profiles")])

    def test_step_subset_keeps_its_requirements_and_order(self):
        chosen = d.select_steps(self.STEPS, self.SEED, "zh-Hans")
        ids = [s["id"] for s in chosen]
        self.assertEqual(set(ids), set(self.SEED["walk"]["only"]))
        for index, step in enumerate(chosen):
            self.assertTrue(set(step.get("requires", [])) <= set(ids[:index]), step["id"])
        self.assertLess(ids.index("d-freshen"), ids.index("cockpit-open"))

    def test_zh_targets_are_the_cockpit_strings(self):
        pairs = set()
        for f in self.STRINGS.glob("*.js"):
            pairs.update(re.findall(r"\[\s*'[a-z]+'\s*,\s*'([^']*)'\s*,\s*'([^']*)'\s*\]", f.read_text(encoding="utf-8")))
        zh_of = {}
        for zh, en in pairs:
            zh_of.setdefault(en, set()).add(zh)
        for english, chinese in self.SEED["walk"]["targets"]["zh-Hans"].items():
            kind_en, text_en = english.split(":", 1)
            kind_zh, text_zh = chinese.split(":", 1)
            if "Shortcut key" in text_en or "unread alerts" in text_en or kind_en in ("value", "title") or kind_zh != kind_en:
                continue  # templates, native alerts and native menu titles: covered below
            with self.subTest(english=english):
                self.assertIn(text_zh.rstrip(" ·"), zh_of.get(text_en.rstrip(" ·"), set()) | {z for e, zs in zh_of.items() if e.startswith(text_en.rstrip(" ·")) for z in zs})
        self.assertIn(("快捷键 ⌥{digit}", "Shortcut key ⌥{digit}"), pairs)  # D667: the cockpit label carries the ⌥ key

    def test_shortcut_targets_name_the_option_key(self):
        """Invariant: a walkthrough target for a subscription shortcut label is the label the cockpit renders (D667: ⌥1–⌥5)."""
        for name in ("walkthrough/steps.json", "walkthrough/seed-dogfood.json"):
            text = (ROOT / name.split("/", 1)[1]).read_text(encoding="utf-8")
            self.assertEqual(re.findall(r"Shortcut key (?!⌥)\d", text), [], name)
            self.assertEqual(re.findall(r"快捷键 (?!⌥)\d", text), [], name)

    def test_alert_lamp_target_is_the_lit_lamp_label(self):
        """Invariant: the ALERT lamp journey presses the lamp by the label the cockpit renders while alerts are unread (D667: "{n} unread alerts"; dark lamp: "Alert inactive")."""
        host = (self.STRINGS / "host.js").read_text(encoding="utf-8")
        zh, en = re.search(r"alertUnread: \['aria', '([^']*)', '([^']*)'\]", host).groups()
        for language, template in (("en", en), ("zh-Hans", zh)):
            step = {s["id"]: s for s in d.select_steps(self.STEPS, self.SEED, language)}["j-alert-open"]
            target = next(a["target"] for a in step["actions"] if a["op"] == "click")
            lamp = {"label": template.replace("{n}", "3"), "frame": [0.0, 0.0, 30.0, 30.0]}
            with self.subTest(language=language):
                self.assertIs(w.resolve({"windows": [{"children": [lamp]}]}, target), lamp)

    def test_retarget_reaches_actions_and_checks(self):
        chosen = {s["id"]: s for s in d.select_steps(self.STEPS, self.SEED, "zh-Hans")}
        text = json.dumps(chosen["j-tab-second"], ensure_ascii=False)
        self.assertIn("label~: · 快捷键 ⌥1", text)
        self.assertNotIn("Shortcut key", text)
        self.assertIn("label:总览", text)
        for step in ("shutter-closed", "porthole-open"):
            self.assertIn("label:舷窗快门", json.dumps(chosen[step], ensure_ascii=False))

    def test_zh_quit_title_is_the_apps_menu_item(self):
        """ghglm-1298-1: the zh-Hans status menu says 退出 ModelPlan (EngineRowsText.quit)."""
        swift = (ROOT.parents[1] / "ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsText.swift").read_text(encoding="utf-8")
        english, chinese = re.search(r'static let quit = SettingsText\("([^"]+)", "([^"]+)"\)', swift).groups()
        self.assertEqual(self.SEED["walk"]["targets"]["zh-Hans"]["title:" + english], "title:" + chinese)

    def zh_walker(self, tree, out):
        walk = walker(FakeHost(tree), out, [])
        walk.targets = d.targets_for(self.SEED, "zh-Hans")
        return walk

    def test_zh_shutter_actions_use_the_localized_label(self):
        """sol-1298-3: closeShutter/openShutter name the shutter themselves; in zh-Hans it is 舷窗快门."""
        def tree(label, value):
            return {"windows": [{"role": "AXWindow", "frame": [0, 0, 900, 600], "children": [
                {"id": "s", "role": "AXButton", "label": label, "value": value, "frame": [100, 100, 40, 40]}]}]}
        with tempfile.TemporaryDirectory() as out:
            walk = self.zh_walker(tree("舷窗快门", "0"), out)
            walk.op_closeShutter({})
            self.assertEqual(walk.host.calls[-1], ("click", 120.0, 120.0))
            walk = self.zh_walker(tree("舷窗快门", "1"), out)
            walk.op_openShutter({})
            self.assertEqual(walk.host.calls[-1], ("click", 120.0, 120.0))
            # The English walk is unchanged: no mapping, the English label.
            english = walker(FakeHost(tree("Porthole shutter", "0")), out, [])
            english.op_closeShutter({})
            self.assertEqual(english.host.calls[-1], ("click", 120.0, 120.0))
            with self.assertRaises(w.WalkthroughError):
                self.zh_walker(tree("Porthole shutter", "0"), out).op_closeShutter({})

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

    def test_both_legs_walk_the_card_steps(self):
        """sol-1298-2: the critical-ring pixel probe needs the synthetic seed's red ring; a dogfood leg skips that probe
        (not the step), so widget-rest passes and popup-card and the other card steps run."""
        synthetic = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
        rest = {seed_name: next(s for s in d.select_steps(self.STEPS, seed, "en") if s["id"] == "widget-rest")
                for seed_name, seed in (("synthetic", synthetic), ("dogfood", self.SEED))}
        self.assertIn("mirrorPixels", [a["op"] for a in rest["synthetic"]["actions"]])
        self.assertNotIn("mirrorPixels", [a["op"] for a in rest["dogfood"]["actions"]])
        for language in ("en", "zh-Hans"):
            ids = [s["id"] for s in d.select_steps(self.STEPS, self.SEED, language)]
            self.assertTrue({"widget-rest", "popup-card", "d-card-second", "card-third-ring", "card-pointer-away"} <= set(ids))
        # A dogfood widget (GLM Max, Codex; no synthetic-critical ring) walks widget-rest to a pass.
        tree = {"windows": [widget(300.0, [120.0, 170.0, 220.0])]}
        with tempfile.TemporaryDirectory() as out:
            self.assertEqual(walker(FakeHost(tree), Path(out), [rest["dogfood"]]).walk_steps()[0]["status"], "pass")
            self.assertEqual(walker(FakeHost(tree), Path(out), [rest["synthetic"]]).walk_steps()[0]["status"], "fail")

    def test_profile_actions_filter_nested_actions(self):
        actions = [{"op": "a"}, {"op": "when", "then": [{"op": "b", "profiles": ["dogfood"]}, {"op": "c"}]}, {"op": "d", "profiles": ["synthetic"]}]
        self.assertEqual(d.profile_actions(actions, "synthetic"), [{"op": "a"}, {"op": "when", "then": [{"op": "c"}]}, {"op": "d", "profiles": ["synthetic"]}])
        self.assertEqual(d.profile_actions(actions, "dogfood"), [{"op": "a"}, {"op": "when", "then": [{"op": "b", "profiles": ["dogfood"]}, {"op": "c"}]}])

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
            d.write_files(home, self.SEED["files"], self.NOW)
            kiro = Path(home) / ".local/bin/kiro-cli"
            self.assertTrue(os.access(kiro, os.X_OK))
            state = json.loads((Path(home) / "Library/Caches/modelplan/observed/antigravity-v1.json").read_text())
            self.assertEqual(state["nextAt"], "2026-11-27T09:30:00Z")
            with self.assertRaises(ValueError):
                d.write_files(home, [{"path": "../x", "text": ""}], self.NOW)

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


class Script(unittest.TestCase):
    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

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

    def test_covers_the_agreed_walkthrough(self):
        ids = {s["id"] for s in self.STEPS}
        self.assertTrue({"widget-rest", "widget-hover", "popup-card", "drag-snap", "status-menu-right", "first-use-hint",
                         "cockpit-open", "porthole-enlarged", "hud-select", "faders"} <= ids)

    def test_covers_the_build_12_checklist(self):
        ids = {s["id"] for s in self.STEPS}
        self.assertTrue({"first-run-window", "widget-collapse", "widget-reveal", "card-third-ring", "card-pointer-away",
                         "card-empty-quota", "cockpit-toggle-close", "cockpit-reopen", "shutter-closed", "cockpit-detach", "cockpit-put-back",
                         "cockpit-drag-title", "help-map", "air-1440x900", "air-1470x956"} <= ids)

    def test_the_seed_has_a_ring_at_zero(self):
        seed = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
        self.assertIn(0, [p["remainingPercent"] for p in seed["declared"]])

    def test_every_check_kind_is_known(self):
        known = {"differsFrom", "matches", "exists", "opened", "absent", "checked", "on", "moved", "changed", "cardNamed",
                 "collapsed", "allOnScreen", "fits", "bodyFits", "newWindow", "noNewWindow", "windowClosed", "nonblank", "noGaps"}
        for step in self.STEPS:
            for check in step.get("checks", []):
                self.assertIn(next(iter(check)), known, step["id"])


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

    def window_png(self, hairline_row=None, height=60, width=100):
        """A window capture: opaque with a clear 6 px margin, optionally one fully clear row (the owner's hairline)."""
        import struct
        import zlib
        rows = b""
        for y in range(height):
            clear = hairline_row == y
            rows += b"\x00" + b"".join(b"\x00\x00\x00\x00" if clear or x < 6 or x >= width - 6 else b"\x20\x22\x24\xff" for x in range(width))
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

    def test_the_shutter_step_sets_a_bright_desktop_and_scans_for_gaps(self):
        steps = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]
        step = next(s for s in steps if s["id"] == "shutter-closed")
        self.assertEqual(step["actions"][0]["op"], "brightDesktop")
        self.assertIn({"noGaps": "window"}, step["checks"])

    def test_press_passes_the_scope_to_the_helper(self):
        host = FakeHost()
        walker(host, self.out, []).op_press({"by": "subrole", "value": "AXCloseButton", "within": "settings.sidebar"})
        self.assertEqual(host.calls[-1], ("press", 42, "subrole", "AXCloseButton", "settings.sidebar"))

    STEPS = json.loads((ROOT / "steps.json").read_text(encoding="utf-8"))["steps"]

    def test_settings_is_closed_by_subrole_not_by_a_coordinate(self):
        step = next(s for s in self.STEPS if s["id"] == "widget-size-M")
        closes = [a for a in step["actions"] if a.get("value") == "AXCloseButton"]
        self.assertEqual([(a["op"], a["by"], a["within"]) for a in closes], [("press", "subrole", "settings.sidebar")])
        self.assertNotIn({"op": "click", "target": "subrole:AXCloseButton"}, step["actions"])

    def test_the_3d_field_label_is_the_one_the_cockpit_sets(self):
        source = (ROOT.parents[2] / "cockpit/src/skins/rocket/porthole-still.ts")
        if not source.exists():
            self.skipTest("cockpit sources not in this checkout")
        strings = ROOT.parents[2] / "cockpit/study/rocket-r1/strings/host.js"
        entry = re.search(r"^\s*portBig:\s*\['aria',\s*'[^']*',\s*'([^']*)'\]", strings.read_text(encoding="utf-8"), re.MULTILINE)
        self.assertIsNotNone(entry, "the field opener's accessibility label exists in the host string table")
        label = entry.group(1)
        self.assertEqual(label, "Open the Model Fleet \u00b7 Or click anywhere on the view")
        self.assertRegex(source.read_text(encoding="utf-8"), r"setAttribute\('aria-label',\s*ht\([^;\n]*'host\.portBig'\)\)")
        text = json.dumps(self.STEPS, ensure_ascii=False)
        self.assertIn("label:" + label, text)
        self.assertNotIn("label:Open the 3D view", text)

    def test_help_is_chosen_with_a_real_click_so_the_app_may_take_focus_for_escape(self):
        # An accessibility press is not user input, so the app's activation is refused and Escape goes to Finder.
        step = next(s for s in self.STEPS if s["id"] == "help-map")
        self.assertIn({"op": "click", "target": "ax:status.help"}, step["actions"])
        self.assertFalse([a for a in step["actions"] if a.get("op") == "press"])

    def test_the_hud_row_is_clicked_by_its_title_not_inside_the_field_key(self):
        step = next(s for s in self.STEPS if s["id"] == "hud-select")
        # Test build 10 (run 47962558746): since D474/#1291 each row is titled by its model first, then its facts (D637: no rank any more).
        self.assertEqual(step["actions"][0], {"op": "click", "target": "label~:GPT-6.2 Astra · ★Med · ability"})
        row = {"label": "GPT-6.2 Astra · ★Med · ability 39.8 · $0.25/task · ability–cost frontier",
               "title": "GPT-6.2 Astra · ★Med · ability 39.8 · $0.25/task · ability–cost frontier", "frame": [1372, 142, 168, 12]}
        second = {"label": "GPT-6.2 Sol · ★Med · ability 39.1 · $0.24/task · ability–cost frontier", "frame": [1372, 154, 168, 12]}
        key = {"title": "Open the Model Fleet · Or click anywhere on the view", "frame": [1834, 97, 22, 22]}
        tree = {"windows": [{"frame": [0, 0, 9, 9], "children": [key, second, row]}]}
        self.assertIs(w.resolve(tree, "label~:GPT-6.2 Astra · ★Med · ability"), row)

    def test_the_effort_page_is_recognised_by_its_chart_label(self):
        # Test build 10: the chart reads "<model>: ability (left axis) and cost per task (right axis) by effort: ..." (D515 effort screen v2).
        step = next(s for s in self.STEPS if s["id"] == "j-press-strip")
        exists = [c["exists"] for c in step["checks"] if "exists" in c]
        self.assertIn("label~:ability (left axis) and cost per task (right axis) by effort", exists)
        self.assertNotIn("label~:ability, cost and time for the published efforts", exists)

    def test_the_first_reading_is_timed_from_the_hook_not_from_launch(self):
        tree = {"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "dock.subscription.0", "frame": [1, 1, 2, 2]}]}]}
        host = FakeHost(tree)
        walk = walker(host, self.out, [{"id": "first-run-done", "title": "t", "expected": "e"}])
        seen = []
        walk.after_step["first-run-done"] = lambda: seen.append(w.await_reading(host, walk, host.now()))
        walk.walk_steps()
        self.assertEqual(len(seen), 1)
        self.assertIsNotNone(seen[0])

    def test_comparison_steps_do_not_run_when_the_strip_press_fails(self):
        steps = {s["id"]: s for s in json.loads((ROOT / "steps.json").read_text())["steps"]}
        for later in ("j-compare-back", "j-esc-compare"):
            self.assertEqual(steps[later]["requires"], ["j-press-strip"])
        press = dict(steps["j-press-strip"], requires=[])
        records = walker(FakeHost(), self.out, [press, dict(steps["j-compare-back"], requires=["j-press-strip"])]).walk_steps()
        self.assertEqual(records[0]["status"], "fail")
        self.assertEqual((records[1]["status"], records[1]["reason"]), ("not-run", "needs j-press-strip"))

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

    def test_await_stable_waits_for_the_fader_bank_and_fails_while_it_keeps_changing(self):
        host = FakeHost({"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "bank", "title": "Astra", "frame": [1, 1, 2, 2]}]}]})
        walk = walker(host, self.out, [])
        walk.op_awaitStable({"target": "ax:bank", "quiet": 1})
        counter = iter(range(10 ** 6))
        walk.tree = lambda: {"windows": [{"frame": [0, 0, 9, 9], "children": [{"id": "bank", "title": str(next(counter)), "frame": [1, 1, 2, 2]}]}]}
        with self.assertRaises(w.WalkthroughError):
            walk.op_awaitStable({"target": "ax:bank", "quiet": 1, "timeout": 2})

    def test_press_strip_waits_for_a_stable_bank_and_pages_use_the_models_label(self):
        steps = {s["id"]: s for s in json.loads((ROOT / "steps.json").read_text())["steps"]}
        ops = [a["op"] for a in steps["j-press-strip"]["actions"]]
        self.assertLess(ops.index("awaitStable"), ops.index("click", ops.index("awaitStable")))
        self.assertNotIn("label:Effort", json.dumps([steps["hud-select"], steps["j-page-effort"]]))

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
        self.assertEqual({s["id"] for s in steps if s.get("reportOnly")}, set(self.ROCKET))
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

    def test_card_named_after_the_clicked_ring(self):
        tree = {"windows": [{"frame": [0, 0, 90, 300], "children": [
            {"id": "dock.subscription.a", "label": "A", "frame": [0, 10, 40, 40]},
            {"id": "dock.subscription.b", "label": "B", "frame": [0, 60, 40, 40]},
            {"id": "dock.card.text.name", "value": "A", "frame": [100, 10, 80, 20]}]}]}
        self.assertEqual(self.one(FakeHost(tree), {"actions": [{"op": "clickRing", "index": 0}],
                                                   "checks": [{"cardNamed": True}]})["status"], "pass")
        record = self.one(FakeHost(tree), {"actions": [{"op": "clickRing", "index": 1}], "checks": [{"cardNamed": True}]})
        self.assertEqual(record["status"], "fail")
        self.assertIn("'B'", record["reason"])

    def test_collapsed_means_gone_or_much_smaller(self):
        big = {"windows": [{"frame": [0, 0, 90, 300], "children": [{"id": "g", "frame": [1, 1, 5, 5]}]}]}
        step = {"actions": [{"op": "remember", "target": "window-of:ax:g"}], "checks": [{"collapsed": "window-of:ax:g"}]}
        self.assertEqual(self.one(FakeHost(big), step)["status"], "fail")
        walk = walker(FakeHost({}), self.out, [])
        walk.remembered = [0, 0, 90, 300]
        walk.check({"collapsed": "window-of:ax:g"}, self.out, {})

    def test_toggle_open_clicks_the_icon_when_a_prewarmed_page_only_passes_by(self):
        # Build 6a084a0e, air-1470x956: a page caught mid-prewarm passed for an open cockpit, so the icon was never
        # clicked and the check found nothing. "Already open" must hold a moment later, as the cockpit window.
        cockpit = {"windows": [{"role": "AXWindow", "frame": [700, 30, 541, 775], "children": [
                       {"role": "AXWebArea", "label": "ModelPlan Cockpit", "frame": [700, 30, 541, 775]}]}],
                   "extras": {"children": [{"role": "AXMenuBarItem", "frame": [700, 0, 60, 24]}]}}
        empty = {"windows": [], "extras": cockpit["extras"]}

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
        self.assertIn(("click", 730.0, 12.0), host.calls)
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

    def test_the_air_steps_let_only_the_flame_hang_below_the_visible_area(self):
        # D500 (2026-11-30): the window may run its flame-only part (page px 128 - 46) past the Dock; the body stays inside.
        # Test build 10: 1600x900 gave [1070, 35, 530, 861] in visible [0, 25, 1600, 802], 1280x960 [710, 35, 570, 926] in [0, 25, 1280, 862].
        for step_id in ("air-1440x900", "air-1470x956"):
            step = next(s for s in self.STEPS if s["id"] == step_id)
            self.assertIn({"bodyFits": "window-of:label:ModelPlan Cockpit"}, step["checks"], step_id)
            self.assertNotIn({"fits": "window-of:label:ModelPlan Cockpit"}, step["checks"], step_id)
        for window, visible in (([1070, 35, 530, 861], [0, 25, 1600, 802]), ([710, 35, 570, 926], [0, 25, 1280, 862])):
            facts = {"screens": [{"frame": [0, 0, visible[2], visible[3] + 98], "visible": [0, 73, visible[2], visible[3]]}]}
            self.assertEqual(w.visible_area(facts), visible)
            walk = walker(FakeHost({"windows": [{"frame": window, "label": "ModelPlan Cockpit"}]}), self.out, [])
            walk.facts = facts
            walk.check({"bodyFits": "label:ModelPlan Cockpit"}, self.out, {})
            # The body past the Dock, or the whole window shifted down, still fails.
            for bad in ([window[0], window[1], window[2], window[3] + 40], [window[0], window[1] + 40, window[2], window[3]]):
                walk = walker(FakeHost({"windows": [{"frame": bad, "label": "ModelPlan Cockpit"}]}), self.out, [])
                walk.facts = facts
                with self.assertRaises(w.WalkthroughError):
                    walk.check({"bodyFits": "label:ModelPlan Cockpit"}, self.out, {})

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
