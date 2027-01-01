# SPDX-License-Identifier: MIT
"""#4346: the parts of the app update rehearsal that need no Mac."""
import base64
import http.client
import importlib.util
import json
import os
from pathlib import Path
import shutil
import ssl
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[4]
SCRIPT = ROOT / "desktop/native/verification/update-rehearsal/rehearse.py"
spec = importlib.util.spec_from_file_location("update_rehearsal", SCRIPT)
rehearse = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rehearse)
feeds = rehearse.update_feed
WORKFLOW = (ROOT / ".github/workflows/macos-publication-check.yml").read_text()
KEY = (ROOT / "desktop/native/update/sparkle-public-key.txt").read_text().strip()


def signature(byte):
    return base64.b64encode(bytes([byte]) * 64).decode()


def feed(build="9237", sign=1):
    return feeds.add_item(None, feed=rehearse.BETA_FEED, version=build, display_version="1.0.0-beta.5", channel="beta",
                          archive_url="https://updates.modelplan.ai/macos/new.zip", length=8, signature=signature(sign),
                          notes_en="**The new thing.** It works.", notes_zh="新的")


def window(*texts):
    return {"windows": [{"role": "AXWindow", "children": [{"role": "AXStaticText", "value": t} for t in texts]}]}


class Packages(unittest.TestCase):
    INFO = {"CFBundleIdentifier": "ai.modelplan.app", "CFBundleShortVersionString": "1.0.0-beta.3", "CFBundleVersion": "8230",
            "SUPublicEDKey": KEY, "SUFeedURL": rehearse.CONFIGURED_FEED, "ModelPlanUpdateChannel": "beta"}
    SIGNED = "Identifier=ai.modelplan.app\nAuthority=Developer ID Application: X (T)\nAuthority=Apple Root CA\nTeamIdentifier=T\n"
    GATE = "accepted\nsource=Notarized Developer ID\n"

    def problems(self, info=None, signed=None, gate=None):
        facts = rehearse.package_facts({**self.INFO, **(info or {})}, signed or self.SIGNED, self.GATE if gate is None else gate)
        return rehearse.package_problems(facts, KEY)

    def test_a_published_package_passes(self):
        self.assertEqual(self.problems(), [])

    def test_each_wrong_fact_is_refused(self):
        for changed in ({"CFBundleIdentifier": "x"}, {"SUPublicEDKey": "x"}, {"SUFeedURL": "https://x.invalid/appcast.xml"},
                        {"ModelPlanUpdateChannel": "stable"}):
            self.assertEqual(len(self.problems(changed)), 1, changed)
        self.assertTrue(self.problems(signed="Identifier=ai.modelplan.app\nTeamIdentifier=not set\n"))
        self.assertTrue(self.problems(gate=""))

    def test_an_owner_test_package_is_refused(self):
        self.assertEqual(self.problems({"ModelPlanOwnerTestBuild": True}), ["ownerTest is True"])

    def test_a_missing_archive_stops_the_run(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "SHA256SUMS").write_text("0" * 64 + "  ModelPlan-1.0.0-beta.7-15000-arm64.zip\n")
            with self.assertRaisesRegex(rehearse.Stop, "15000-arm64.zip is missing"):
                rehearse.verify_sums(folder)

    def test_a_withheld_or_too_low_target_is_refused(self):
        withheld = json.loads((ROOT / "desktop/native/tools/distribution/withheld-builds.json").read_text())
        self.assertEqual(rehearse.target_problems("15000", 14697, withheld), [])
        self.assertEqual(len(rehearse.target_problems("14697", 14697, withheld)), 1)
        self.assertEqual(rehearse.target_problems("9237", 0, withheld), ["build 9237 is withheld"])

    def test_a_package_without_feed_carries_no_updater(self):
        info = {k: v for k, v in self.INFO.items() if not k.startswith("SU")}
        self.assertFalse(rehearse.package_facts(info, self.SIGNED, "")["carriesUpdater"])

    def test_sums_refuse_a_changed_file_and_a_path(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "a.zip").write_bytes(b"one")
            digest = rehearse.hashlib.sha256(b"one").hexdigest()
            Path(folder, "SHA256SUMS").write_text(digest + "  a.zip\n")
            self.assertEqual(rehearse.verify_sums(folder), {"a.zip": digest})
            Path(folder, "a.zip").write_bytes(b"two")
            with self.assertRaises(rehearse.Stop):
                rehearse.verify_sums(folder)
            Path(folder, "SHA256SUMS").write_text(digest + "  ../a.zip\n")
            with self.assertRaises(rehearse.Stop):
                rehearse.verify_sums(folder)


class Feeds(unittest.TestCase):
    def test_an_edited_copy_changes_only_what_the_case_needs(self):
        plain = rehearse.feed_offer(feed())
        wrong = rehearse.feed_offer(rehearse.edited_feed(feed(), signature=signature(2)))
        self.assertEqual({k for k in plain if plain[k] != wrong[k]}, {"signature"})
        higher = rehearse.feed_offer(rehearse.edited_feed(feed(), build="99999999"))
        self.assertEqual({k for k in plain if plain[k] != higher[k]}, {"build"})
        with self.assertRaises(ValueError):
            rehearse.edited_feed(feed(), signature="short")

    def test_a_withdrawn_build_is_no_offer(self):
        left = feeds.withdraw(feed(), feed=rehearse.BETA_FEED, version="9237")
        self.assertEqual(feeds.items(feeds.parse_feed(left, rehearse.BETA_FEED)), [])
        with self.assertRaises(rehearse.Stop):
            rehearse.feed_offer(left)

    def test_notes_are_looked_for_without_their_marks(self):
        self.assertEqual(rehearse.notes_probe("**The new thing.** It works."), "The new thing. It")


class UpdateWindow(unittest.TestCase):
    def test_each_answer_is_read_from_its_own_words(self):
        for state, words in rehearse.STATES:
            self.assertEqual(rehearse.update_window(window("other", words))[0], state)
        self.assertEqual(rehearse.update_window(window("Check for updates")), (None, []))
        self.assertEqual(rehearse.update_window({}), (None, []))

    def test_the_check_button_is_found_by_title_or_label_when_it_is_on_screen(self):
        def tree(**node):
            return {"windows": [{"role": "AXWindow", "children": [{"role": "AXButton", "frame": [1, 1, 9, 9], **node}]}]}
        for words in rehearse.CHECK_TITLES:
            self.assertTrue(rehearse.button_named(tree(title=words), words))
            self.assertTrue(rehearse.button_named(tree(label=words), words))
        self.assertIsNone(rehearse.button_named(tree(title="Install…", frame=[0, 0, 0, 0]), "Install…"))
        self.assertIsNone(rehearse.button_named(tree(title="Install…", role="AXStaticText"), "Install…"))

    def test_the_apps_own_question_after_a_cut_off_run_is_seen(self):
        self.assertTrue(rehearse.unexpected_quit(window("ModelPlan quit unexpectedly last time. Send feedback?")))
        self.assertFalse(rehearse.unexpected_quit(window("Install Update")))

    def test_an_error_over_the_offer_is_an_error(self):
        tree = {"windows": window("Install Update")["windows"] + window("Update Error!", "why")["windows"]}
        self.assertEqual(rehearse.update_window(tree), ("error", ["Update Error!", "why"]))


class Kept(unittest.TestCase):
    def test_a_changed_or_lost_setting_is_named_and_a_new_one_is_fine(self):
        before = {"settings": {"dockEdge": "left", "language": "en"}}
        self.assertEqual(rehearse.settings_changes(before, {"settings": {"dockEdge": "left", "language": "en", "new": 1}}), [])
        self.assertEqual(rehearse.settings_changes(before, {"settings": {"dockEdge": "right"}}), ["dockEdge", "language"])

    def test_a_key_in_two_places_or_nowhere_is_said(self):
        self.assertEqual([rehearse.key_place(*at) for at in ((True, []), (False, ["f"]), (True, ["f"]), (False, []))],
                         ["Keychain", "file", "both", "nowhere"])

    def file_backed_rows(self, facts, when, role):
        with tempfile.TemporaryDirectory() as home:
            walk = rehearse.Rehearsal(None, None, home, home)
            path = Path(home, rehearse.KEY_FILE)
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"providers": {"zai": {"key": walk.key}}}))
            walk.state = lambda: {"keyItem": False, "keyFiles": walk.key_files()}
            walk.until = lambda *args: None
            walk.key_used = lambda *args: (True, "1 read with the saved key")
            walk.key_rows(when, facts, 0, role=role)
            return [row["status"] for row in walk.result["rows"]]

    def test_a_working_file_key_fails_for_an_eligible_candidate(self):
        info = {**Packages.INFO, "CFBundleVersion": "15000", "CFBundleShortVersionString": "1.0.0-beta.8"}
        facts = rehearse.package_facts(info, Packages.SIGNED, Packages.GATE)
        self.assertEqual(rehearse.package_problems(facts, KEY), [])
        self.assertEqual(rehearse.target_problems(facts["build"], 14697, {}), [])
        rows = self.file_backed_rows(facts, "after the update", "target")
        self.assertEqual(rows[-1], "pass")
        self.assertEqual(rows, ["fail", "fail", "pass"])

    def test_beta_3_can_start_with_a_file_key(self):
        facts = {"build": "8230"}
        self.assertEqual(self.file_backed_rows(facts, "before the update", "start"), ["pass", "pass"])

    def test_beta_7_requires_the_keychain_at_start(self):
        rows = self.file_backed_rows({"build": "14697"}, "before the update", "start")
        self.assertEqual(rows, ["fail", "fail", "pass"])

    def test_final_reports_are_scanned(self):
        for field in ("stopped", "privateDetail"):
            with self.subTest(field=field), tempfile.TemporaryDirectory() as folder:
                out = Path(folder)
                result = {"rows": [], field: "secret"}
                rehearse.write_evidence(out, result, "secret")
                self.assertIn("removed", result["stopped"])
                self.assertEqual(rehearse.leaks(out, "secret"), [])
                self.assertIn("removed", (out / "SUMMARY.md").read_text())
                self.assertIn("removed", json.loads((out / "result.json").read_text())["stopped"])

    def test_the_old_file_may_stay_only_without_the_key(self):
        with tempfile.TemporaryDirectory() as home:
            walk = rehearse.Rehearsal(None, None, home, home)
            path = Path(home, rehearse.KEY_FILE)
            path.parent.mkdir(parents=True)
            for entry, record, files in (({"key": walk.key, "region": "global"}, False, [path.name]),
                                         ({"key": walk.key, "keychain": True}, False, [path.name]),
                                         ({"region": "global", "keychain": True}, True, [])):
                path.write_text(json.dumps({"schemaVersion": 1, "providers": {"zai": entry}}))
                self.assertEqual((walk.key_record(), walk.key_files()), (record, files))
            # A copy anywhere else in the profile counts too.
            other = Path(home, ".config/modelplan/copy.json")
            other.parent.mkdir(parents=True)
            other.write_text(walk.key)
            self.assertEqual(walk.key_files(), ["copy.json"])

    def test_history_may_gain_fields_but_not_change_a_day(self):
        row = {"day": "2026-12-01", "turns": 2, "observedRequests": 2, "observedOutputTokens": 9}
        before = {"rows": [row, {**row, "day": "2026-12-02"}]}
        self.assertEqual(rehearse.history_changes(before, {"rows": [{**row, "new": 1}, {**row, "day": "2026-12-02"}]}), [])
        self.assertEqual(rehearse.history_changes(before, {"rows": [{**row, "turns": 3}]}), ["2026-12-01", "2026-12-02"])

    def test_the_widget_may_not_move(self):
        self.assertTrue(rehearse.same_place([0, 100, 50, 50], [1, 100, 50, 50]))
        self.assertTrue(rehearse.same_place([0, 643, 56, 140], [0, 639, 56, 148]), "taller around the same centre")
        self.assertFalse(rehearse.same_place([0, 643, 56, 140], [1864, 643, 56, 140]), "the other edge")
        self.assertFalse(rehearse.same_place([0, 100, 50, 50], [0, 140, 50, 50]))
        self.assertFalse(rehearse.same_place(None, [0, 0, 1, 1]))

    def test_a_leaked_key_is_found(self):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "a.log").write_text("x secret y")
            Path(folder, "b.log").write_text("clean")
            self.assertEqual(rehearse.leaks(folder, "secret"), ["a.log"])


@unittest.skipUnless(shutil.which("openssl"), "openssl unavailable")
class LocalHost(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        ca, leaf, key = rehearse.make_certificate(self.folder)
        self.archive = self.folder / "new.zip"
        self.archive.write_bytes(b"12345678")
        self.feed = rehearse.Feed(self.folder / "requests.jsonl", leaf, key, port=0)
        self.feed.offer("case", feed(), self.archive)
        self.feed.start()
        self.addCleanup(self.feed.stop)
        self.trust = ssl.create_default_context(cafile=str(ca))
        # Python 3.13 and later check this by default.
        self.trust.verify_flags |= ssl.VERIFY_X509_STRICT

    def get(self, path, host=rehearse.HOST, authorization=""):
        with rehearse.socket.create_connection(("127.0.0.1", self.feed.port), timeout=5) as plain:
            # The certificate must hold for the update host's own name.
            with self.trust.wrap_socket(plain, server_hostname=host) as secure:
                secure.sendall(("GET %s HTTP/1.1\r\nHost: %s\r\nUser-Agent: ModelPlan Sparkle\r\nAuthorization: %s\r\n\r\n" % (path, host, authorization)).encode())
                answer = http.client.HTTPResponse(secure)
                answer.begin()
                return answer.status, answer.read()

    def test_feed_and_archive_go_out_byte_for_byte_and_are_logged(self):
        self.assertEqual(self.get(rehearse.FEED_PATH), (200, feed_bytes := self.feed.feed))
        self.assertEqual(self.get("/macos/new.zip"), (200, b"12345678"))
        self.assertEqual(self.get("/macos/appcast.xml")[0], 404)
        seen = self.feed.requests("case")
        self.assertEqual([(e["path"], e["status"]) for e in seen],
                         [(rehearse.FEED_PATH, 200), ("/macos/new.zip", 200), ("/macos/appcast.xml", 404)])
        self.assertEqual(seen[0]["sha256"], rehearse.hashlib.sha256(feed_bytes).hexdigest())

    def test_the_provider_name_says_whether_the_key_came_and_never_logs_it(self):
        self.feed.key = "throwaway"
        good = json.loads(self.get(rehearse.PROVIDER_PATH, rehearse.PROVIDER, "Bearer throwaway")[1])
        bad = json.loads(self.get(rehearse.PROVIDER_PATH, rehearse.PROVIDER, "Bearer other-key")[1])
        self.assertEqual((good["code"], bad["code"]), (200, 401))
        self.assertEqual(self.feed.key_uses("case"), [True, False])
        self.assertEqual(self.feed.requests("case"), [], "the provider is no update request")
        log = self.feed.log.read_text()
        self.assertNotIn("throwaway", log)
        self.assertNotIn("other-key", log)

    def test_a_cut_download_ends_early_and_the_feed_stays_whole(self):
        self.feed.offer("cut", feed(), self.archive, cut=True)
        self.assertEqual(self.get(rehearse.FEED_PATH)[0], 200)
        with self.assertRaises(http.client.IncompleteRead) as cut:
            self.get("/macos/new.zip")
        self.assertEqual(cut.exception.partial, b"1234")
        self.assertEqual([e["cut"] for e in self.feed.requests("cut")], [False, True])

    def test_a_stopped_host_refuses_and_comes_back(self):
        self.feed.stop()
        with self.assertRaises(OSError):
            self.get(rehearse.FEED_PATH)
        self.feed.start()
        self.assertEqual(self.get(rehearse.FEED_PATH)[0], 200)


class Fence(unittest.TestCase):
    def test_it_refuses_every_mac_but_a_hosted_one(self):
        environment = {k: v for k, v in os.environ.items() if k != "RUNNER_ENVIRONMENT"}
        for kind in ({}, {"RUNNER_ENVIRONMENT": "self-hosted"}):
            ran = subprocess.run([sys.executable, str(SCRIPT), "--start", "a", "--start-build", "1", "--target", "b", "--helper", "c", "--work", "d"],
                                 env={**environment, **kind}, capture_output=True, text=True)
            self.assertEqual(ran.returncode, 2)
            self.assertIn("throwaway hosted Mac", ran.stderr)

    def test_a_name_that_leads_elsewhere_or_a_real_host_that_answers_stops_the_run(self):
        local = [(0, 0, 0, "", ("127.0.0.1", 443))]
        done = lambda code: subprocess.CompletedProcess([], code)
        with patch.object(rehearse.socket, "getaddrinfo", return_value=[(0, 0, 0, "", ("192.0.2.1", 443))]):
            with self.assertRaises(rehearse.Stop):
                rehearse.require_redirect({rehearse.HOST: []})
        with patch.object(rehearse.socket, "getaddrinfo", return_value=local):
            with patch.object(rehearse.subprocess, "run", return_value=done(0)), self.assertRaises(rehearse.Stop):
                rehearse.require_redirect({rehearse.PROVIDER: ["192.0.2.1"]})
            with patch.object(rehearse.subprocess, "run", return_value=done(28)):
                rehearse.require_redirect({rehearse.PROVIDER: ["192.0.2.1"]})

    def test_the_job_starts_only_by_hand_and_holds_no_secret(self):
        job = WORKFLOW.split("\n  update-rehearsal:\n", 1)[1]
        self.assertIn("github.event_name == 'workflow_dispatch' && (inputs.update_rehearsal_start || inputs.update_rehearsal_run != '') }}", job)
        self.assertIn("runs-on: macos-15\n", job)
        self.assertNotRegex(job, r"secrets\.|self-hosted|environment:")
        self.assertIn("!inputs.update_rehearsal_start && inputs.update_rehearsal_run == '' }}", WORKFLOW.split("\n  update-rehearsal:\n", 1)[0])
        walk = job.split("- name: Rehearse\n", 1)[1].split("- name:", 1)[0]
        self.assertNotIn("GH_TOKEN", walk)
        self.assertIn("gh release download macos-v1.0.0-beta.7-b14697", job)
        self.assertIn("--start-build 14697", walk)
        self.assertIn("--above 14697", walk)

    def test_the_summary_has_one_line_per_row(self):
        text = rehearse.summary({"rows": [{"case": "a", "row": "b", "status": "pass", "detail": "x|y\nz"}], "stopped": "why"})
        self.assertIn("| a | b | pass | x\\|y z |", text)
        self.assertIn("**Stopped:** why", text)


if __name__ == "__main__":
    unittest.main()
