# SPDX-License-Identifier: MIT
import argparse
import datetime
import json
from itertools import chain, repeat
import os
from pathlib import Path
import re
import sys
import tempfile
import unittest
from unittest import mock

ROOT = Path(__file__).resolve().parents[1] / "walkthrough"
sys.path.insert(0, str(ROOT))
import walkthrough as w  # noqa: E402
import dogfood_seed as d  # noqa: E402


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

    def test_settings_ready_target_accepts_native_controls_or_a_rendered_te_panel(self):
        search = {"id": "settings.search", "role": "AXTextField", "frame": [10, 10, 80, 24]}
        manage = {"title": "Manage…", "role": "AXButton", "frame": [10, 50, 70, 24]}
        target = {"within": "settings-window", "match": ["ax:settings.search", "label:Manage…"]}
        window = {"role": "AXWindow", "title": "Settings", "frame": [0, 0, 200, 240], "children": [search]}
        self.assertIs(w.resolve({"windows": [window]}, target), search)
        window.update(title="ModelPlan Settings", children=[manage])
        self.assertIs(w.resolve({"windows": [window]}, target), manage)
        window["children"] = []
        self.assertIsNone(w.resolve({"windows": [window]}, target))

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
    STRINGS = ROOT.parents[2] / "cockpit/src/strings/te"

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
        self.assertEqual([s["id"] for s in d.select_steps(self.STEPS, seed, "en")], [s["id"] for s in self.STEPS if "synthetic" in s.get("profiles", ["synthetic"])])

    def test_step_subset_keeps_its_requirements_and_order(self):
        chosen = d.select_steps(self.STEPS, self.SEED, "zh-Hans")
        ids = [s["id"] for s in chosen]
        self.assertEqual(set(ids), set(self.SEED["walk"]["only"]))
        for index, step in enumerate(chosen):
            self.assertTrue(set(step.get("requires", [])) <= set(ids[:index]), step["id"])
        self.assertLess(ids.index("d-freshen"), ids.index("cockpit-open"))

    def test_retarget_uses_the_te_page_and_tour_labels(self):
        chosen = {s["id"]: s for s in d.select_steps(self.STEPS, self.SEED, "zh-Hans")}
        lcd_where = {"within": {"within": w.DECK_WINDOW, "match": "role:AXWebArea"}, "match": "label^:去向 · "}
        self.assertEqual(chosen["j-page-breakdown"]["checks"],
                         [{"on": w.deck_part("key-page-where")}, {"opened": lcd_where},
                          {"nonblank": {"target": lcd_where,
                                        "orText": {"within": "window:ModelPlan", "match": "value:没有项目记录"}}},
                          {"opened": {"within": "window:ModelPlan", "match": "title^:项目"}}])
        self.assertEqual(chosen["j-page-subscription"]["checks"][-1],
                         {"opened": {"within": "window:ModelPlan", "match": "title^:7天 · 每天"}})
        self.assertEqual(chosen["j-alert-open"]["actions"][0]["target"],
                         {"within": w.DECK_WINDOW, "match": ["ax:key-alert", "label:提醒", "label^:提醒 · "]})
        self.assertEqual(chosen["settings-window"]["checks"][0], {"opened": "settings-window"})
        self.assertEqual(chosen["settings-window"]["actions"][3]["target"],
                         {"within": "settings-window", "match": ["ax:settings.search", "ax:settings.subscriptions.manage"]})
        self.assertEqual(chosen["deck-range-30d"]["checks"][0], {"anyOf": [
            {"valueIs": {"target": {"within": w.DECK_WINDOW, "match": "ax:range-lever"}, "value": "30天"}},
            {"on": {"within": w.DECK_WINDOW, "match": "label:30天"}},
        ]})
        self.assertEqual(chosen["deck-range-30d"]["checks"][1], {"partValue": {"id": "range-lever", "range": 2}})
        self.assertIn({"opened": {"within": "ax:te.glance", "match": "label^:提醒"}}, chosen["glance-open"]["checks"])
        self.assertEqual(chosen["subscriptions-window"]["actions"][-2]["target"],
                         {"within": "subscriptions-window", "match": "label:接入…"})
        self.assertEqual(chosen["tour-2"]["actions"][0]["target"], "label:第 1 步，共 5 步")
        self.assertEqual(chosen["tour-done"]["actions"][0]["target"], "label:Enter 完成")
        self.assertIn("重放引导", (self.STRINGS / "tour.ts").read_text(encoding="utf-8"))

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
                            children = []
                        guide = self.page <= 5
                        for part, label, locked, key_frame in (
                            ("key-all", "All", False, [270, 152, 76, 40]),
                            ("key-page-quota", quota, guide, [270, 520, 76, 40]),
                            ("key-close", "Close", guide, [734, 120, 76, 24]),
                        ):
                            children.append({"role": "AXButton", "id": part, "label": label, "enabled": not locked,
                                             "help": "Finish the guide first" if locked else None, "frame": key_frame})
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
                           if step["id"] == "cockpit-open" or step["id"].startswith("tour-")
                           and step["id"] != "tour-invite-skipped"]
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
        synthetic = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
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
                record = walker(host, Path(out), [rest]).walk_steps()[0]
                self.assertEqual(record["status"], "pass", record)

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
        model, effort = "gpt-6.1-sol", "medium"

        class RecordingHost(FakeHost):
            polls = 0

            def sleep(self, seconds):
                super().sleep(seconds)
                if self.clock < recording_started.timestamp():
                    return
                saved = {"since": d.stamp(recording_started)}
                for path in (home / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"):
                    lines = [json.loads(line) for line in path.read_text().splitlines()]
                    if lines[2]["payload"]["model"] != model:
                        continue
                    completed = lines[-1]["timestamp"].replace(".000Z", "Z")
                    self.polls += 1
                    saved["live"] = [{"source": "codex", "model": model, "effort": effort,
                                      "key": "knob", "lastAt": completed if self.polls > 1 else saved["since"]}]
                    if self.polls != 2:
                        saved["sessions"] = [{"source": "codex", "key": "knob"}]
                    break
                ledger.write_text(json.dumps(saved), encoding="utf-8")

        with tempfile.TemporaryDirectory() as out:
            home = Path(out)
            ledger = home / "Library/Caches/modelplan/observed/perf.json"
            ledger.parent.mkdir(parents=True)
            host = RecordingHost()
            host.clock = recording_started.timestamp() - 3
            walk = walker(host, out, [])
            walk.home, walk.seed = home, self.SEED
            walk.op_freshenSessions({"model": model, "effort": effort})
            self.assertEqual(walk.measures["recordingSince"], d.stamp(recording_started))
            self.assertEqual(host.polls, 3)
            self.assertEqual(walk.measures["knobSession"]["model"], model)
            written = list((home / ".codex/sessions").glob("*/*/*/rollout-*.jsonl"))
            self.assertEqual(len(written), sum(1 for session in self.SEED["sessions"] if session.get("live")))
            for path in written:
                lines = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]
                started, = [line["timestamp"] for line in lines if line["payload"].get("type") == "task_started"]
                self.assertGreater(datetime.datetime.fromisoformat(started.replace("Z", "+00:00")), recording_started)
                self.assertLessEqual(datetime.datetime.fromisoformat(lines[-1]["timestamp"].replace("Z", "+00:00")).timestamp(), host.clock)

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
            with self.assertRaises(FileExistsError):
                w.seed_capture_preferences(home, "silver", "en")

    def test_dogfood_publication_installs_the_pinned_client_and_defers_refresh(self):
        with tempfile.TemporaryDirectory() as home:
            cache = Path(home) / "Library/Caches/modelplan"
            revision = d.install_publication(cache, self.NOW)
            state = w.publication_state(Path(home))
            self.assertEqual(revision, "6d6f937184321db6707eb88d")
            self.assertEqual(state["publicationId"], revision)
            self.assertEqual(state["base"], "https://modelplan.ai")
            self.assertEqual(state["nextCheckAt"], d.stamp(self.NOW + datetime.timedelta(days=1)))
            self.assertTrue(d.add_reset_events(cache, self.SEED["resetEvents"], self.NOW)["patched"])
            self.assertEqual(w.publication_state(Path(home))["nextCheckAt"], state["nextCheckAt"])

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

    def test_first_run_done_is_pressed_by_id_while_readers_change_the_layout(self):
        step = next(s for s in self.STEPS if s["id"] == "first-run-done")
        done = {"op": "press", "by": "id", "value": "firstRun.done"}
        wait = {"op": "awaitAbsent", "target": "ax:firstRun.done", "timeout": 20}
        self.assertIn(done, step["actions"])
        self.assertGreater(step["actions"].index(wait), step["actions"].index(done))

    def test_every_dogfood_variant_has_the_packaged_d766_capture_states(self):
        seed = json.loads((ROOT / "seed-dogfood.json").read_text(encoding="utf-8"))
        expected = {"glance", "settings", "subscriptions", "quota-4plans", "quota-cmd-a", "quota-range-today",
                    "quota-range-7d", "quota-range-30d", "models-ladder", "knob-preview", "usage-7d", "where-all", "alerts"}
        for language in ("en", "zh-Hans"):
            captures = {s["d766State"]: s["shot"]["window"] for s in d.select_steps(self.STEPS, seed, language) if "d766State" in s}
            self.assertTrue(expected <= captures.keys(), captures)
        workflow = (ROOT.parents[3] / ".github/workflows/test-build-walkthrough.yml").read_text(encoding="utf-8")
        variants = re.findall(r"seed: seed-dogfood\.json\s+language: (\S+)\s+finish: (\S+)", workflow)
        self.assertCountEqual(variants, [(language, finish) for language in ("en", "zh-Hans") for finish in ("silver", "black")])

    def test_the_seed_has_a_tile_at_zero(self):
        seed = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
        self.assertIn(0, [p["remainingPercent"] for p in seed["declared"]])

    def test_every_check_kind_is_known(self):
        known = {"differsFrom", "matches", "exists", "opened", "absent", "checked", "on", "moved", "changed", "cardNamed",
                 "collapsed", "allOnScreen", "fits", "frameSize", "sameFrame", "leftEdge", "valueIs", "newWindow", "noNewWindow", "windowClosed", "nonblank", "noGaps",
                 "noSelection", "finish", "rows", "anyOf", "emptyBody", "parts", "partValue", "deckTree", "legendInk", "knobPreview"}
        for step in [*self.STEPS, *w.load_steps(ROOT / "steps-empty.json")]:
            for check in step.get("checks", []):
                self.assertIn(next(iter(check)), known, step["id"])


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
        for step_id, key, part, value in (("deck-range-7d", "7 days", "range-lever", "7d"),
                                           ("j-tab-all", "All", "key-all", "1")):
            tree = self.tree(key)
            tree["windows"][0]["children"][0].update(id=part, enabled=True, value=value)
            with self.assertRaisesRegex(w.WalkthroughError, "not on screen", msg=step_id):
                self.run_checks(step_id, tree)

    def test_widget_steps_find_the_sliver_and_size_menu_by_identifier_only(self):
        wanted = {"widget-collapse", "widget-reveal", "widget-collapse-off", "widget-size-S", "widget-size-L", "widget-size-M"}
        for step in self.STEPS:
            if step["id"] in wanted:
                self.assertNotIn("Quota Gauges", json.dumps(step["actions"] + step["checks"]), step["id"])
                self.assertNotIn("Quota Bar", json.dumps(step["actions"] + step["checks"]), step["id"])

    def test_size_menu_items_are_pressed_by_id(self):
        tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": [
            {"role": "AXMenuItem", "id": "deck.menu.size", "frame": [5, 5, 50, 20]},
            {"role": "AXMenuItem", "id": "deck.menu.size.small", "frame": [5, 30, 50, 20]},
            {"role": "AXButton", "id": "dock.subscription.a", "frame": [0, 0, 48, 48]}]}]}
        host = FakeHost(tree=tree)
        walk = walker(host, Path(tempfile.mkdtemp()), [])
        walk.op_chooseWidgetSize({"deck": "window:ModelPlan", "menu": "ax:deck.menu.size", "item": "ax:deck.menu.size.small", "size": [48, 48]})
        presses = [c for c in host.calls if c[0] == "press"]
        self.assertEqual(presses[-1][2:4], ("id", "deck.menu.size.small"))


FIXTURES = Path(__file__).resolve().parent / "fixtures" / "walk1841"
PAGE_STEPS = {"usage": "j-page-subscription", "models": "j-page-effort", "where": "j-page-breakdown"}
LEGS = ("en", "enblack", "syn")  # silver, black desktop and the synthetic profile of walk 49557856387 (v1841)


def recorded(leg, page):
    """Replay the recorded LCD body with the native counterparts of its original web keys."""
    tree = json.loads((FIXTURES / ("%s-%s.json" % (leg, page))).read_text(encoding="utf-8"))
    parts = {"Quota": "key-page-quota", "Usage": "key-page-usage", "Where": "key-page-where", "Models": "key-page-models"}
    for node in nodes_of(tree, "AXCheckBox"):
        if node.get("title") in parts:
            node["id"] = parts[node["title"]]
    return tree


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
        synthetic = json.loads((ROOT / "seed.json").read_text(encoding="utf-8"))
        dogfood = json.loads((ROOT / "seed-dogfood.json").read_text(encoding="utf-8"))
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
        zh = json.loads((ROOT / "seed-dogfood.json").read_text(encoding="utf-8"))["walk"]["targets"]["zh-Hans"]
        source = {name: (strings / (name + ".ts")).read_text(encoding="utf-8") for name in ("usage", "where", "common")}
        wanted = {  # witness target: (file, English entry, zh entry, the zh text the target starts or equals)
            "title^:7 days · daily": ("usage", '"7d": "7 days · daily"', '"7d": "7天 · 每天"', "7天 · 每天"),
            "title^:Projects": ("where", 'projects: "Projects"', 'projects: "项目"', "项目"),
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
            for english in ("daily", "Projects", "Compare only", "No projects recorded"):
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
        walker(host, self.out, []).op_press({"by": "subrole", "value": "AXCloseButton", "within": "settings.sidebar"})
        self.assertEqual(host.calls[-1], ("press", 42, "subrole", "AXCloseButton", "settings.sidebar"))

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

    def test_knob_requires_the_seeded_models_preview_value_and_changed_pixels_in_both_languages(self):
        frame = [50, 30, 580, 528]
        windows = [{"id": 11, "bounds": frame, "onScreen": True}]
        for language, tier, current, value, preview, caption in (
            ("en", "★M", "Current M", "Preview L, current M", "Preview ", "now M"),
            ("en", "—", "Recommended ★M", "Preview L, recommended ★M", "Preview ", "Recommended M"),
            ("en", "M", "Recommended ★M", "Preview L, recommended ★M", "Preview ", "Recommended M"),
            ("zh-Hans", "M", "当前 M", "预演 L，当前 M", "预演 ", "当前 M"),
            ("zh-Hans", "—", "推荐档 ★M", "预演 L，推荐 ★M", "预演 ", "推荐档 M"),
        ):
            steps = d.select_steps(DogfoodSeed.STEPS, DogfoodSeed.SEED, language)
            step = next(s for s in steps if s["id"] == "deck-knob")
            for shown, effort, knob_value, changed, status in (
                ("GPT-6.2 Sol", "L", value, 0.1, "pass"),
                ("GPT-6.1 Sol", "L", value, 0.1, "fail"),
                ("GPT-6.2 Sol", "M", value, 0.1, "fail"),
                ("GPT-6.2 Sol", "L", current, 0.1, "fail"),
                ("GPT-6.2 Sol", "L", value, 0, "fail"),
            ):
                with self.subTest(language=language, tier=tier, shown=shown, effort=effort, value=knob_value, changed=changed):
                    class KnobHost(FakeHost):
                        def helper(self, *args):
                            if args == ("press", 42, "id", "key-model-2", "key-page-models"):
                                selected["value"] = "1"
                                knob["value"] = current
                            if args[0] == "scroll":
                                screen["label"] = preview + shown + " " + effort + " · " + caption
                                knob["value"] = knob_value
                                self.share = changed
                            return super().helper(*args)

                    selected = {"id": "key-model-2", "label": "Sol\n6.2 " + tier, "value": "0", "frame": [80, 490, 80, 40]}
                    knob = {"id": "knob", "role": "AXIncrementor", "enabled": True, "value": "", "frame": [480, 440, 80, 80]}
                    screen = {"label": "GPT-6.2 Sol " + tier, "frame": [400, 440, 50, 80]}
                    tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": frame, "children": [
                        {"id": "key-page-models", "value": "1", "frame": [150, 450, 80, 40]},
                        {"id": "key-model-1", "label": "Sol\n6.1 M", "value": "0", "frame": [80, 450, 80, 40]},
                        selected, knob, screen,
                    ]}]}
                    host = KnobHost(tree, windows)
                    walk = walker(host, self.out, [step])
                    walk.seed = DogfoodSeed.SEED
                    walk.language = language
                    walk.targets = d.targets_for(walk.seed, language)
                    walk.statuses.update({"j-page-effort": "pass", "d-freshen": "pass"})
                    walk.crops["j-page-effort"] = "models.crop.png"
                    record = walk.run_step(1, step)
                    self.assertEqual(record["status"], status, record["reason"])
                    self.assertIn(("press", 42, "id", "key-model-2", "key-page-models"), host.calls)
                    self.assertIn(("move", 520, 480, 0.5), host.calls)
                    self.assertEqual([call for call in host.calls if call[0] == "scroll"], [("scroll", "down")])

    def test_knob_step_fails_when_its_named_model_has_no_seed_session(self):
        step = next(s for s in d.select_steps(DogfoodSeed.STEPS, DogfoodSeed.SEED, "en") if s["id"] == "deck-knob")
        model = step["actions"][0]["model"]
        host = FakeHost()
        walk = walker(host, self.out, [step])
        walk.seed = dict(DogfoodSeed.SEED, sessions=[s for s in DogfoodSeed.SEED["sessions"] if s["model"] != model])
        walk.statuses.update({"j-page-effort": "pass", "d-freshen": "pass"})
        result = walk.run_step(1, step)
        self.assertEqual(result["status"], "fail")
        self.assertIn("no seeded turn for " + model, result["reason"])
        self.assertFalse(any(call[0] in ("press", "scroll") for call in host.calls))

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



class EmptyProfileSeed(unittest.TestCase):
    def test_cli_failure_reports_stderr_and_structured_codes_without_home_paths(self):
        result = argparse.Namespace(returncode=1, stderr="cannot read /Users/Real Person/.config/modelplan/consent.json\n"
                                    "fallback /Users/other-user/consent.json: permission denied\n",
                                    stdout='{"ok":false,"error":"consent_unavailable","state":"consent_store_unreadable"}')
        host = mock.Mock()
        host.run.return_value = result
        with mock.patch.object(Path, "home", return_value=Path("/Users/Real Person")), self.assertRaises(w.WalkthroughError) as error:
            w.consent_call(host, "cli", {"HOME": "/tmp/synthetic"}, [])
        self.assertEqual(str(error.exception), "consent --json failed (exit 1): consent_unavailable, consent_store_unreadable, "
                         "stderr: cannot read <home><path> fallback <path>: permission denied")
        result.stderr = ""
        with self.assertRaisesRegex(w.WalkthroughError, "consent_unavailable, consent_store_unreadable"):
            w.consent_call(host, "cli", {"HOME": "/tmp/synthetic"}, [])

    def test_empty_profiles_keep_supported_consent_and_write_complete_te_preferences(self):
        for state, initially_allowed in (("readers-off", set()), ("no-subscription", {w.LOCAL_SCOPE})):
            with self.subTest(state=state), tempfile.TemporaryDirectory() as raw_home:
                home = Path(raw_home)
                store = home / ".config/modelplan/consent.json"
                scopes = {scope: "unset" for scope in (w.RUNTIME_SCOPE, w.LOCAL_SCOPE, w.SAVED_LOGIN_SCOPE)}
                grants = []

                class ConsentHost(FakeHost):
                    def run(self, command, env, stdin=None, timeout=None):
                        if command[2] == "init":
                            store.parent.mkdir(parents=True)
                            store.write_text('{"privacy":"automatic"}')
                        else:
                            settings = json.loads(store.read_text())
                            if settings["privacy"] != "automatic" or not settings.get("requireConsent") or "MODELPLAN_READERS" in env:
                                return argparse.Namespace(returncode=1, stdout='{"error":"consent_unavailable"}', stderr="")
                            if command[2] == "grant":
                                request = json.loads(stdin)
                                grants.append(request)
                                scopes.update(dict.fromkeys(request["deny"], "denied"))
                                scopes.update(dict.fromkeys(request["allow"], "allowed"))
                        return argparse.Namespace(returncode=0, stderr="", stdout=json.dumps({
                            "mode": "automatic", "storeEpoch": "test", "generation": len(grants), "consentTextVersion": 1,
                            "scopes": [{"scope": key, "state": value} for key, value in scopes.items()],
                        }))

                host = ConsentHost()
                env = w.seed_empty_profile(host, "cli", home, state)
                self.assertEqual({key for key, value in scopes.items() if value == "allowed"}, initially_allowed)
                if state == "readers-off":
                    self.assertEqual(set(grants[0]["deny"]), set(scopes))
                prefs = json.loads((home / "Library/Application Support/ModelPlan/settings.json").read_text())
                self.assertEqual(prefs["settings"]["te"], {"appearance": "system", "contrast": False, "keySounds": False,
                                                           "haptics": True, "selfTest": True, "tourSeen": True})
                self.assertTrue(prefs["settings"]["onboarding"]["completed"])
                reading = home / "Library/Caches/modelplan/observed/codex-account.json"
                self.assertFalse(reading.exists())
                seed = json.loads((ROOT / "seed.json").read_text())
                w.admit_empty_reader(host, "cli", home, env, seed, state)
                self.assertEqual({key for key, value in scopes.items() if value == "allowed"}, initially_allowed | {w.RUNTIME_SCOPE})
                self.assertEqual(json.loads(reading.read_text())["admission"]["generation"], 2)


class NativePanelWalk(unittest.TestCase):
    """Native controls and the two synthetic no-reading journeys."""
    KEY = {"id": "key-all", "label": "All", "value": "1", "role": "AXButton", "enabled": True, "frame": [20, 52, 76, 40]}

    def walk(self, *children):
        tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan", "frame": [0, 0, 580, 528], "children": list(children)}],
                "extras": []}
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return walker(FakeHost(tree=tree), Path(directory.name), [])

    def fails(self, walk, check, why):
        with self.assertRaisesRegex(w.WalkthroughError, why):
            walk.check({"parts": check}, walk.out, {})

    def test_a_present_named_enabled_lit_key_passes(self):
        walk = self.walk(self.KEY)
        walk.check({"parts": {"ids": ["key-all"], "enabled": True, "on": True}}, walk.out, {})

    def test_a_missing_hidden_unnamed_or_doubled_key_fails(self):
        self.fails(self.walk(), {"ids": ["key-all"]}, "key-all: 0 on screen")
        self.fails(self.walk({**self.KEY, "frame": [0, 0, 0, 0]}), {"ids": ["key-all"]}, "key-all: 0 on screen")
        self.fails(self.walk({**self.KEY, "label": " "}), {"ids": ["key-all"], "enabled": True}, "key-all: no label")
        self.fails(self.walk(self.KEY, self.KEY), {"ids": ["key-all"]}, "key-all: 2 on screen")

    def test_the_web_panel_with_the_same_words_is_not_the_native_one(self):
        web = {key: value for key, value in self.KEY.items() if key != "id"}
        self.fails(self.walk(web), {"ids": ["key-all"]}, "key-all: 0 on screen")

    def test_a_key_outside_the_deck_does_not_count(self):
        walk = self.walk()
        tree = {"windows": [{"role": "AXWindow", "title": "ModelPlan Settings", "frame": [0, 0, 9, 9], "children": [self.KEY]}], "extras": []}
        with mock.patch.object(walk, "tree", return_value=tree):
            self.fails(walk, {"ids": ["key-all"]}, "key-all: 0 on screen")

    def test_locked_and_enabled_are_told_apart_by_the_spoken_reason(self):
        locked = {**self.KEY, "enabled": False, "help": "Locked during the tour"}
        self.fails(self.walk(locked), {"ids": ["key-all"], "enabled": True}, "key-all: enabled False")
        self.fails(self.walk(self.KEY), {"ids": ["key-all"], "enabled": False}, "key-all: enabled True")
        walk = self.walk(locked)
        walk.check({"parts": {"ids": ["key-all"], "enabled": False}}, walk.out, {})

    def test_the_lamp_must_match(self):
        self.fails(self.walk({**self.KEY, "value": "0"}), {"ids": ["key-all"], "on": True}, "key-all: value '0'")
        self.fails(self.walk(self.KEY), {"ids": ["key-all"], "on": False}, "key-all: value '1'")
        no_value = {key: value for key, value in self.KEY.items() if key != "value"}
        self.fails(self.walk(no_value), {"ids": ["key-all"], "on": False}, "key-all: value None")

    def test_a_truncated_tree_proves_no_part(self):
        walk = self.walk(self.KEY)
        with mock.patch.object(walk, "tree", return_value={"windows": [], "extras": [], "truncated": True}):
            self.fails(walk, {"ids": ["key-all"]}, "incomplete tree")

    def test_the_full_native_tree_is_asserted_once_in_layout_order(self):
        steps = w.load_steps(ROOT / "steps.json")
        seed = json.loads((ROOT / "seed.json").read_text())
        dogfood = json.loads((ROOT / "seed-dogfood.json").read_text())
        selected = w.dogfood_seed.select_steps(steps, seed, "en")
        checks = [c["deckTree"] for step in selected for c in step["checks"] if "deckTree" in c]
        self.assertEqual(len(checks), 1)
        self.assertFalse(any("deckTree" in c for step in w.dogfood_seed.select_steps(steps, dogfood, "en")
                             for c in step["checks"]))
        layout = json.loads((ROOT.parents[2] / "shared/te/layout/deck.layout.json").read_text())
        parts = next(s["parts"] for s in layout["surfaces"] if s["id"] == "range-lever")
        order = sorted((p for p in parts if p["focusIndex"] is not None and p["kind"] != "lcd"),
                       key=lambda p: p["focusIndex"])
        self.assertEqual([c["id"] for c in checks[0]], [part["id"] for part in order])

    def test_tree_rejects_wrong_order_extra_role_label_or_enabled_state(self):
        knob = {**self.KEY, "id": "knob", "label": "Tier knob", "role": "AXIncrementor",
                "enabled": False, "help": "No tiers to compare for this model"}
        contract = {"deckTree": [{"id": "key-all", "role": "AXButton", "label": "All", "enabled": True},
                                 {"id": "knob", "role": "AXIncrementor", "label": "Tier knob", "enabled": False}]}
        walk = self.walk(self.KEY, knob)
        walk.check(contract, walk.out, {})
        for pair in [(knob, self.KEY), (self.KEY, knob, {**self.KEY, "id": "key-extra"}),
                     (self.KEY, {**knob, "role": "AXSlider"}), (self.KEY, {**knob, "label": "Wrong"}),
                     (self.KEY, {**knob, "enabled": True}), (self.KEY, {**knob, "enabled": None})]:
            with self.subTest(pair=pair), self.assertRaises(w.WalkthroughError):
                wrong = self.walk(*pair)
                wrong.check(contract, wrong.out, {})

    def test_first_reading_fails_if_the_window_changes_or_recovery_appears(self):
        for changed, alert, has_quota in ((False, False, True), (True, False, True),
                                          (False, True, True), (False, False, False)):
            walk = self.walk()
            empty = walk.tree()
            children = empty["windows"][0]["children"]
            children.append({"role": "AXStaticText", "value": "No subscriptions yet", "frame": [3, 5, 30, 10]})
            walk.seed = {"codex": {"windows": [{"remainingPercent": 63}]}}
            reading = {"role": "AXWebArea", "children": [{**self.KEY, "value": "Codex"}]}
            if has_quota:
                reading["children"].append({**self.KEY, "value": "63"})
            filled = self.walk({**self.KEY, "id": "key-sub-1", "label": "1 openai"},
                               {**self.KEY, "id": "dock.subscription.codex"}, reading).tree()
            if alert:
                filled["windows"][0]["children"].append({**self.KEY, "title": "The Full Panel can’t open right now"})
            with self.subTest(changed=changed, alert=alert, has_quota=has_quota), \
                 mock.patch.object(walk, "full_tree", side_effect=chain([empty], repeat(filled))), \
                 mock.patch.object(walk, "need"), \
                 mock.patch.object(walk, "deck_window_id", side_effect=chain([1], repeat(2 if changed else 1))), \
                 mock.patch.object(walk, "admit_empty_reader", create=True) as admit:
                if changed or alert or not has_quota:
                    with self.assertRaises(w.WalkthroughError):
                        walk.op_firstDeckReading({})
                else:
                    walk.op_firstDeckReading({})
                    self.assertEqual(walk.measures["deckWindowID"], 1)
                admit.assert_called_once()

    def test_empty_start_and_reopen_require_rendered_legend_ink(self):
        walk = self.walk(self.KEY)
        with mock.patch.object(walk, "measure", return_value={"inkShare": 0}):
            with self.assertRaisesRegex(w.WalkthroughError, "no visible ink"):
                walk.check({"legendInk": ["key-all"]}, walk.out, {})
        steps = {step["id"]: step for step in w.load_steps(ROOT / "steps-empty.json")}
        for step_id in ("empty-open", "empty-reopen"):
            self.assertTrue(any("legendInk" in c for c in steps[step_id]["checks"]))
        self.assertEqual(steps["empty-first-reading"]["requires"], ["empty-reopen"])

    def test_launch_arguments_only_select_language(self):
        self.assertEqual(w.launch_arguments("en"), ())
        self.assertEqual(w.launch_arguments("zh-Hans"), ("-AppleLanguages", "(zh-Hans)"))

    def test_workflow_runs_both_empty_states_only_in_the_synthetic_leg(self):
        text = (ROOT.parents[3] / ".github/workflows/test-build-walkthrough.yml").read_text(encoding="utf-8")
        self.assertNotIn("inputs.native", text)
        self.assertNotIn("--native", text)
        step = text.split("      - name: Walk both empty Deck states\n", 1)[1].split("      - name:", 1)[0]
        self.assertIn("matrix.leg == 'synthetic'", step)
        self.assertIn('for state in readers-off no-subscription', step)
        self.assertIn('--steps "$dir/steps-empty.json"', step)
        self.assertIn('|| result=1', step)
        self.assertIn('exit "$result"', step)

    def test_an_app_packaged_here_is_walked_without_its_build_folder_or_source(self):
        # Bundle.module falls back to the absolute build path, so an app missing a resource bundle runs on the Mac that built it.
        text = (ROOT.parents[3] / ".github/workflows/test-build-walkthrough.yml").read_text(encoding="utf-8")
        name = "      - name: Keep only the packaged app\n"
        self.assertLess(text.index("      - name: Package the ref"), text.index(name))
        self.assertLess(text.index(name), text.index("      - name: Walk the app\n"))
        step = text.split(name, 1)[1].split("      - name:", 1)[0]
        self.assertIn("if: ${{ needs.resolve.outputs.run == '' }}", step)
        script = "\n".join(line.strip() for line in step.split("run: |\n", 1)[1].splitlines())
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            app = base / "temp/subject-build/ModelPlan Community.app"
            (app / "Contents").mkdir(parents=True)
            (base / "temp/subject-build/build-arm64/Parts.bundle").mkdir(parents=True)
            (base / "work/subject/desktop").mkdir(parents=True)
            (base / "work/desktop").mkdir()
            env = {"PATH": os.environ["PATH"], "APP": str(app), "RUNNER_TEMP": str(base / "temp"),
                   "GITHUB_WORKSPACE": str(base / "work"), "GITHUB_ENV": str(base / "env")}
            w.subprocess.run(["bash", "-e", "-c", script], env=env, check=True)
            moved = Path((base / "env").read_text(encoding="utf-8").strip().removeprefix("APP="))
            self.assertEqual(moved, base / "temp/subject-app/ModelPlan Community.app")
            self.assertTrue((moved / "Contents").is_dir())
            self.assertFalse((base / "temp/subject-build").exists())
            self.assertFalse((base / "work/subject").exists())
            self.assertTrue((base / "work/desktop").is_dir())


if __name__ == "__main__":
    unittest.main()
