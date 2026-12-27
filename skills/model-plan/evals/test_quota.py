"""scripts/quota.py must give the same report as the Go client (cli/internal/quota) for the shared fixtures."""
import datetime as dt
import importlib.util
import json
import os
from pathlib import Path
import shutil
import tempfile
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
FIX = ROOT / "cli" / "internal" / "quota" / "testdata"
spec = importlib.util.spec_from_file_location("quota", HERE.parent / "scripts" / "quota.py")
quota = importlib.util.module_from_spec(spec)
spec.loader.exec_module(quota)
NOW = dt.datetime(2026, 10, 14, 10, 0, tzinfo=dt.timezone.utc)


class SharedFixture(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        shutil.copytree(FIX / "home", self.dir / "home")
        s = self.dir / "home" / ".codex" / "sessions" / "2026" / "10"
        for name, age in (("13/rollout-2026-10-13T09-00-00-old.jsonl", 86400), ("14/rollout-2026-10-14T09-30-00-new.jsonl", 300)):
            t = NOW.timestamp() - age
            os.utime(s / name, (t, t))
        (self.dir / "cache" / "observed").mkdir(parents=True)
        shutil.copy(FIX / "claude-code-snapshot.json", self.dir / "cache" / "observed" / "claude-code.json")

    def tearDown(self):
        shutil.rmtree(self.dir)

    def run_report(self):
        return quota.report(str(self.dir / "cache"), str(self.dir / "home" / ".codex"),
                            str(self.dir / "home" / ".config" / "modelplan" / "local.json"), NOW)

    def test_matches_go_expectation(self):
        got = self.run_report()
        want = json.loads((FIX / "expected.json").read_text())
        self.assertEqual(want, json.loads(json.dumps(got)))

    def test_private_fields_never_printed(self):
        text = json.dumps(self.run_report())
        for leak in ("secret", "/home/u", "sk-should", "ignore previous", "please do not"):
            self.assertNotIn(leak, text)

    def test_missing_sources_are_reported(self):
        empty = self.dir / "empty"
        r = quota.report(str(empty), str(empty / "codex"), str(empty / "local.json"), NOW)
        self.assertEqual([], r["accounts"])
        self.assertEqual({"missing"}, {s["status"] for s in r["sources"]})

    def test_symlinked_local_state_is_refused(self):
        link = self.dir / "link.json"
        link.symlink_to(FIX / "home" / ".config" / "modelplan" / "local.json")
        self.assertEqual("unsafe_path", quota.read_local(str(link), NOW)[1]["status"])


class ConsentGate(unittest.TestCase):
    """PRIV-04: the fallback never reads a harness source the CLI's consent store could have refused."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        shutil.copytree(FIX / "home", self.dir / "home")
        (self.dir / "cache" / "observed").mkdir(parents=True)
        shutil.copy(FIX / "claude-code-snapshot.json", self.dir / "cache" / "observed" / "claude-code.json")

    def tearDown(self):
        shutil.rmtree(self.dir)

    def test_gate(self):
        home = str(self.dir / "home")
        self.assertEqual("", quota.consent_gate({}, home))
        self.assertEqual("readers_off", quota.consent_gate({"MODELPLAN_READERS": "off"}, home))
        self.assertEqual("readers_off", quota.consent_gate({"MODELPLAN_READERS": "bogus"}, home))
        self.assertEqual("", quota.consent_gate({"MODELPLAN_READERS": "passive"}, home))
        self.assertEqual("history_off", quota.consent_gate({"MODELPLAN_HISTORY": "off"}, home))
        self.assertEqual("profile_unusable", quota.consent_gate({"MODELPLAN_PROFILE_ROOT": "relative"}, home))
        store = self.dir / "home" / ".config" / "modelplan" / "consent.json"
        store.write_text("{}")
        self.assertEqual("consent_store_present", quota.consent_gate({}, home))
        root = self.dir / "profile"
        self.assertEqual("", quota.consent_gate({"MODELPLAN_PROFILE_ROOT": str(root)}, home))
        (root / "engine" / "config").mkdir(parents=True)
        (root / "engine" / "config" / "consent.json").write_text("{}")
        self.assertEqual("consent_store_present", quota.consent_gate({"MODELPLAN_PROFILE_ROOT": str(root)}, home))

    def test_closed_gate_reads_no_harness_file(self):
        opened = []
        real = quota.read_bounded

        def spy(path, limit):
            opened.append(path)
            return real(path, limit)
        def refuse(*_):
            raise AssertionError("a Codex session log was listed or opened behind a closed gate")
        saved = quota.newest_rollouts, quota.scan_rollout
        quota.read_bounded, quota.newest_rollouts, quota.scan_rollout = spy, refuse, refuse
        try:
            r = quota.report(str(self.dir / "cache"), str(self.dir / "home" / ".codex"),
                             str(self.dir / "home" / ".config" / "modelplan" / "local.json"), NOW, gate="consent_store_present")
        finally:
            quota.read_bounded = real
            quota.newest_rollouts, quota.scan_rollout = saved
        self.assertEqual([str(self.dir / "home" / ".config" / "modelplan" / "local.json")], opened)
        self.assertEqual({"user"}, {a["source"] for a in r["accounts"]})
        by = {s["source"]: s["status"] for s in r["sources"]}
        self.assertEqual("consent_required", by["codex"])
        self.assertEqual("consent_required", by["claude-code"])


class ConsentFenceEntry(unittest.TestCase):
    """PRIV-04 review macrevb-1578-1/2/3, through the real entry (main) with synthetic profiles."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.home = self.dir / "home"
        shutil.copytree(FIX / "home", self.home)
        s = self.home / ".codex" / "sessions" / "2026" / "10"
        for name, age in (("13/rollout-2026-10-13T09-00-00-old.jsonl", 86400), ("14/rollout-2026-10-14T09-30-00-new.jsonl", 300)):
            t = NOW.timestamp() - age
            os.utime(s / name, (t, t))
        self.ordinary_cache = self.home / ".cache" / "modelplan"
        (self.ordinary_cache / "observed").mkdir(parents=True)
        shutil.copy(FIX / "claude-code-snapshot.json", self.ordinary_cache / "observed" / "claude-code.json")

    def tearDown(self):
        shutil.rmtree(self.dir)

    def run_main(self, env, spy=None):
        import contextlib
        import io
        from unittest import mock
        base = {"HOME": str(self.home), "CODEX_HOME": str(self.home / ".codex")}
        opened = []
        real_read, real_list, real_scan = quota.read_bounded, quota.newest_rollouts, quota.scan_rollout

        def rb(path, limit):
            opened.append(path)
            return real_read(path, limit)

        def nr(root, n):
            opened.append(root)
            if spy:
                spy()
            return real_list(root, n)

        def sr(path):
            opened.append(path)
            return real_scan(path)
        out = io.StringIO()
        quota.read_bounded, quota.newest_rollouts, quota.scan_rollout = rb, nr, sr
        try:
            with mock.patch.dict(os.environ, {**base, **env}, clear=True), contextlib.redirect_stdout(out):
                quota.legacy_main(["--now", "2026-10-14T10:00:00Z"])
        finally:
            quota.read_bounded, quota.newest_rollouts, quota.scan_rollout = real_read, real_list, real_scan
        r = json.loads(out.getvalue())
        return r, {s["source"]: s["status"] for s in r["sources"]}, opened

    def harness_opens(self, opened):
        return [p for p in opened if not p.endswith("local.json")]

    def test_ordinary_profile_control(self):
        r, by, _ = self.run_main({})
        self.assertEqual("ok", by["codex"])
        self.assertEqual("ok", by["claude-code"])

    def test_fresh_profile_never_reads_the_ordinary_snapshot(self):
        # macrevb-1578-1: the ordinary profile refused (store present); a fresh profile has no store.
        (self.home / ".config" / "modelplan" / "consent.json").write_text("{}")
        root = self.dir / "fresh"
        r, by, opened = self.run_main({"MODELPLAN_PROFILE_ROOT": str(root)})
        self.assertNotIn(str(self.ordinary_cache / "observed" / "claude-code.json"), opened)
        self.assertEqual([], [a for a in r["accounts"] if a["source"] == "claude-code"])
        # The selected profile's own snapshot is read under its own (absent) store.
        (root / "engine" / "cache" / "observed").mkdir(parents=True)
        shutil.copy(FIX / "claude-code-snapshot.json", root / "engine" / "cache" / "observed" / "claude-code.json")
        r, by, opened = self.run_main({"MODELPLAN_PROFILE_ROOT": str(root)})
        self.assertEqual("ok", by["claude-code"])
        self.assertIn(str(root / "engine" / "cache" / "observed" / "claude-code.json"), opened)
        self.assertNotIn(str(self.ordinary_cache / "observed" / "claude-code.json"), opened)
        # ... and refused once that profile has its own store.
        (root / "engine" / "config" / "consent.json").write_text("{}")
        r, by, opened = self.run_main({"MODELPLAN_PROFILE_ROOT": str(root)})
        self.assertEqual("consent_required", by["claude-code"])
        self.assertEqual([], self.harness_opens(opened))

    def test_unusable_profile_root_withholds_both_sources(self):
        # macrevb-1578-2: a root holding a symbolic link is unusable for the CLI; the fallback closes too.
        for root in (self.dir / "linked", "relative/root", ""):
            if isinstance(root, Path):
                (root / "engine").mkdir(parents=True)
                (root / "engine" / "config").symlink_to(self.home / ".config" / "modelplan")
            r, by, opened = self.run_main({"MODELPLAN_PROFILE_ROOT": str(root)})
            self.assertEqual([], self.harness_opens(opened), root)
            self.assertEqual("consent_required", by["codex"])
            self.assertEqual("consent_required", by["claude-code"])
            self.assertEqual([], r["accounts"])

    def test_a_consent_writer_cannot_commit_between_the_check_and_the_reads(self):
        # macrevb-1578-3: every consent writer takes LOCK_EX on consent.json.lock before it writes.
        import fcntl
        lock = self.home / ".config" / "modelplan" / "consent.json.lock"
        attempts = []

        def writer():
            fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                (self.home / ".config" / "modelplan" / "consent.json").write_text("{}")  # the refusal commits
                attempts.append("committed")
            except BlockingIOError:
                attempts.append("blocked")
            finally:
                os.close(fd)
        r, by, _ = self.run_main({}, spy=writer)
        self.assertEqual(["blocked"], attempts)
        self.assertEqual("ok", by["codex"])  # read before the refusal, which now waits for the reads
        writer()  # the refusal commits once the fallback is done
        r, by, opened = self.run_main({})
        self.assertEqual("consent_required", by["codex"])
        self.assertEqual([], self.harness_opens(opened))

    def test_a_held_writer_lock_closes_the_gate(self):
        import fcntl
        from unittest import mock
        lock = self.home / ".config" / "modelplan" / "consent.json.lock"
        fd = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
        fcntl.flock(fd, fcntl.LOCK_EX)
        try:
            with mock.patch.object(quota, "LOCK_WAIT", 0.1):
                r, by, opened = self.run_main({})
        finally:
            os.close(fd)
        self.assertEqual("consent_required", by["codex"])
        self.assertEqual([], self.harness_opens(opened))


class Pace(unittest.TestCase):
    """The pace contract shared with cli/internal/quota TestPaceCasesSharedWithThePythonReader."""

    def test_shared_cases(self):
        cases = json.loads((FIX / "pace-cases.json").read_text())["cases"]
        self.assertTrue(cases)
        for c in cases:
            resets = NOW + dt.timedelta(minutes=c["resetsInMinutes"]) if "resetsInMinutes" in c else None
            obs = NOW - dt.timedelta(minutes=c.get("observedMinutesAgo", 0))
            w = quota.window(c["kind"], c["used"], resets, obs, 0, c.get("resetMode", "fixed"))
            w["_recent"] = [{"at": obs - dt.timedelta(minutes=x[0]), "used": x[1],
                             "resetsAt": resets + dt.timedelta(minutes=x[2] if len(x) > 2 else 0) if resets else None} for x in c.get("recent", [])]
            quota.eval_window(w, NOW)
            self.assertEqual(c["pace"], w["pace"], c["name"])
            self.assertNotIn("_recent", w)
            if "recent" in c:
                self.assertEqual((c["rate"], c["runsOut"]), (w["recentPercentPerHour"], w["runsOutInMinutes"]), c["name"])


class ClaudeSession(unittest.TestCase):
    """Same key and attribution as cli/internal/quota TestClaudeCodeSnapshotNamesWhoseSessionItIs."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        (self.dir / "observed").mkdir()
        shutil.copy(FIX / "claude-code-snapshot.json", self.dir / "observed" / "claude-code.json")

    def tearDown(self):
        shutil.rmtree(self.dir)

    def attribution(self, session):
        accounts, _ = quota.read_claude_code(str(self.dir), session)
        return accounts[0]["harness"].get("attribution", "")

    def test_attribution(self):
        self.assertEqual(["current-thread", "recent-thread", ""], [self.attribution(s) for s in ("secret-session", "another", "")])

    def test_each_session_reads_its_own(self):
        """Same case as cli/internal/quota TestClaudeCodeSessionsEachReadTheirOwnModelAndEffort."""
        path = self.dir / "observed" / "claude-code.json"
        snap = json.loads(path.read_text())
        b = dict(snap["harness"], effort="high")
        snap.update(sessionKey=quota.session_key("session-b"), harness=b, sessions=[
            {"sessionKey": quota.session_key("session-b"), "observedAt": "2026-10-14T09:59:00Z", "harness": b},
            {"sessionKey": quota.session_key("session-a"), "observedAt": "2026-10-14T09:57:00Z", "harness": dict(b, effort="medium")}])
        path.write_text(json.dumps(snap))
        got = {}
        for s in ("session-a", "session-b", "session-c", ""):
            h = quota.read_claude_code(str(self.dir), s, dt.datetime(2026, 10, 14, 10, tzinfo=dt.timezone.utc))[0][0]["harness"]
            got[s] = (h["effort"], h.get("attribution", ""))
        self.assertEqual({"session-a": ("medium", "current-thread"), "session-b": ("high", "current-thread"),
                          "session-c": ("high", "recent-thread"), "": ("high", "")}, got)

    def test_own_reading_after_an_id_less_render_and_its_age(self):
        """Same cases as cli/internal/quota TestClaudeCodeSessions…: an id-less latest writer, and a kept reading's age at read time."""
        path = self.dir / "observed" / "claude-code.json"
        snap = json.loads(path.read_text())
        latest = dict(snap["harness"], effort="max")
        snap.update(harness=latest, sessions=[
            {"sessionKey": quota.session_key("session-a"), "observedAt": "2026-10-14T09:57:00Z", "harness": dict(latest, effort="medium")}])
        snap.pop("sessionKey", None)
        path.write_text(json.dumps(snap))
        read = lambda s, now: quota.read_claude_code(str(self.dir), s, now)[0][0]["harness"]
        at = lambda t: dt.datetime.fromisoformat(t.replace("Z", "+00:00"))
        h = read("session-a", at("2026-10-14T10:00:00Z"))
        self.assertEqual(("medium", "current-thread"), (h["effort"], h.get("attribution")))
        h = read("session-c", at("2026-10-14T10:00:00Z"))
        self.assertEqual(("max", ""), (h["effort"], h.get("attribution", "")))
        h = read("session-a", at("2026-10-15T09:58:00Z"))
        self.assertEqual(("max", ""), (h["effort"], h.get("attribution", "")))


class Threads(unittest.TestCase):
    """Same fixture and expectation as cli/internal/quota TestCodexThreadsKeepTheirOwnModel."""

    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        shutil.copytree(FIX / "threads", self.dir / "home")
        day = self.dir / "home" / ".codex" / "sessions" / "2026" / "10" / "14"
        names = sorted(os.listdir(day))
        for i, name in enumerate(names):
            t = NOW.timestamp() + (i - len(names)) * 600
            os.utime(day / name, (t, t))
        self.home = str(self.dir / "home" / ".codex")

    def tearDown(self):
        shutil.rmtree(self.dir)

    def codex(self, thread=""):
        return quota.report(str(self.dir / "none"), self.home, str(self.dir / "none.json"), NOW, thread)

    def test_matches_go_expectation(self):
        want = json.loads((FIX / "expected-threads.json").read_text())
        self.assertEqual(want, json.loads(json.dumps(self.codex())))

    def test_background_review_is_not_the_chat(self):
        h = self.codex()["accounts"][0]["harness"]
        self.assertEqual(("gpt-6-sol", "medium", "recent-thread", "cli"), (h["model"], h["effort"], h["attribution"], h["origin"]))

    def test_named_thread_wins(self):
        h = self.codex("01a14000-aaaa-7000-8000-00000000000a")["accounts"][0]["harness"]
        self.assertEqual(("gpt-6-astra", "high", "fast", "current-thread"), (h["model"], h["effort"], h["serviceTier"], h["attribution"]))

    def test_windows_keep_limit_ids_and_their_own_age(self):
        ws = {(w.get("limit", ""), w["kind"]): w for w in self.codex()["accounts"][0]["windows"]}
        self.assertEqual(45, ws[("", "five_hour")]["usedPercent"])
        self.assertEqual((20, 59), (ws[("", "weekly")]["usedPercent"], ws[("", "weekly")]["ageMinutes"]))
        self.assertEqual(10, ws[("codex_sol", "five_hour")]["usedPercent"])

    def test_instructions_never_printed(self):
        text = json.dumps(self.codex())
        self.assertNotIn("secret", text)
        self.assertNotIn("/home/u", text)


if __name__ == "__main__":
    unittest.main()


class ReservePool(unittest.TestCase):
    """GPT Reserve is its own weekly pool (as cli/internal/quota/pool_test.go)."""
    now = dt.datetime(2026, 10, 17, 12, 0, tzinfo=dt.timezone.utc)

    def report(self, main_last):
        d = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, d)
        day = d / "codex" / "sessions" / "2026" / "10" / "17"
        day.mkdir(parents=True)
        week = self.now + dt.timedelta(days=3)

        def tc(at, lid, name, used, minutes, resets):
            rl = {"limit_id": lid, "limit_name": name, "plan_type": "plus",
                  "primary": {"used_percent": used, "window_minutes": minutes, "resets_at": int(resets.timestamp())}, "secondary": None}
            return json.dumps({"timestamp": quota.iso(at), "type": "event_msg", "payload": {"type": "token_count", "rate_limits": rl}})
        main = [tc(self.now - dt.timedelta(minutes=50), "codex", None, 20, 300, self.now + dt.timedelta(hours=2)),
                tc(self.now - dt.timedelta(minutes=50), "codex", None, 30, 10080, week)]
        reserve = [tc(self.now - dt.timedelta(minutes=40), "base_model_inference", "gpt-reserve", 100, 10080, week + dt.timedelta(hours=1))]
        lines = ['{"timestamp":"2026-10-17T11:00:00Z","type":"session_meta","payload":{"id":"t1","source":"cli"}}',
                 '{"timestamp":"2026-10-17T11:01:00Z","type":"turn_context","payload":{"model":"gpt-6-sol","effort":"medium"}}']
        lines += reserve + main if main_last else main + reserve
        (day / "rollout-2026-10-17T11-00-00-t1.jsonl").write_text("\n".join(lines) + "\n")
        r = quota.report(str(d / "none"), str(d / "codex"), str(d / "none.json"), self.now)
        return json.loads(json.dumps(r, default=str))["accounts"][0]

    def test_pool_decides_headroom(self):
        for main_last, pool, room, deciding in ((False, "reserve", "exhausted", "weekly"), (True, None, "spend", "weekly")):
            a = self.report(main_last)
            self.assertEqual({"/five_hour", "/weekly", "reserve/weekly"}, {w.get("limit", "") + "/" + w["kind"] for w in a["windows"]})
            self.assertEqual((pool, room, deciding), (a.get("pool"), a["headroom"], a.get("deciding")))


class Headroom(unittest.TestCase):
    """The longest window decides, in both directions; a tight shorter window is a wait (same cases as Go TestHeadroom)."""

    def room(self, *ws):
        now = NOW
        windows = [{"kind": k, "usedPercent": used, "resetsAt": now + dt.timedelta(minutes=left), "resetMode": "fixed"} for k, used, left in ws]
        a = {"windows": windows, "observedAt": now}
        quota.evaluate(a, now)
        return a["headroom"], a.get("deciding")

    def test_longest_window_decides(self):
        self.assertEqual(("spend", "weekly"), self.room(("five_hour", 80, 150), ("weekly", 30, 5040)))
        self.assertEqual(("conserve", "weekly"), self.room(("five_hour", 10, 150), ("weekly", 70, 5040)))
        self.assertEqual(("normal", "weekly"), self.room(("five_hour", 10, 150), ("weekly", 48, 5040)))
        self.assertEqual(("exhausted", "five_hour"), self.room(("five_hour", 100, 30), ("weekly", 10, 600)))

    def test_owner_example_spends(self):
        self.assertEqual(("spend", "weekly"), self.room(("weekly", 80, 660)))


class ClaudeSubscription(unittest.TestCase):
    """The subscription reference the CLI's status line records travels as it is (identity.go)."""

    def test_reference_is_passed_through(self):
        d = Path(tempfile.mkdtemp())
        try:
            (d / "observed").mkdir()
            snap = json.loads((FIX / "claude-code-snapshot.json").read_text())
            snap["identity"] = {"subscriptionRef": "5d1c0a3b7e9f2468", "fileSize": 120, "fileTime": "2026-10-14T09:00:00Z", "observedAt": "2026-10-14T09:58:00Z"}
            (d / "observed" / "claude-code.json").write_text(json.dumps(snap))
            accts, _ = quota.read_claude_code(str(d))
            self.assertEqual(("5d1c0a3b7e9f2468", "verified", "claude-config"),
                             tuple(accts[0]["subscription"][k] for k in ("subscriptionRef", "status", "basis")))
            snap["identity"]["subscriptionRef"] = "person@example.com"
            (d / "observed" / "claude-code.json").write_text(json.dumps(snap))
            self.assertNotIn("subscription", quota.read_claude_code(str(d))[0][0])
        finally:
            shutil.rmtree(d)


class ResetFreshness(unittest.TestCase):
    def test_before_reset_expired_and_refreshed(self):
        reset = NOW + dt.timedelta(minutes=1)
        w = quota.window("monthly", 80, reset, NOW)
        quota.eval_window(w, NOW)
        self.assertEqual(20, w["remainingPercent"])
        for at in (reset, reset + dt.timedelta(seconds=1)):
            quota.eval_window(w, at)
            self.assertIsNone(w["usedPercent"])
            self.assertIsNone(w["remainingPercent"])
            self.assertEqual("reset_passed", w["unknownReason"])
        w = quota.window("monthly", 5, reset + dt.timedelta(days=30), reset)
        quota.eval_window(w, reset + dt.timedelta(seconds=1))
        self.assertEqual(95, w["remainingPercent"])
        self.assertNotIn("unknownReason", w)
