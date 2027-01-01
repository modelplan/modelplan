#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""#4346: walk one app update from an installed older version, on a throwaway hosted Mac (README.md).

The signed packages and their feed are used byte for byte. updates.modelplan.ai is sent to a local HTTPS server and the
real host is blocked before an app starts. Only a refusal case serves an edited copy of a feed. Nothing is signed or
uploaded, and the throwaway key's value is never printed.
"""
import argparse
import datetime
import hashlib
import json
import os
import plistlib
import re
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tarfile
import threading
import time
import xml.etree.ElementTree as ET
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent / "walkthrough"), str(HERE.parents[1] / "tools/distribution")]
import update_feed  # noqa: E402
import walkthrough  # noqa: E402

HOST = "updates.modelplan.ai"
PROVIDER = "api.z.ai"  # where a saved GLM key is used; the local host answers for it, so the throwaway key goes nowhere else
PROVIDER_PATH = "/api/monitor/usage/quota/limit"
CONFIGURED_FEED = "https://%s/macos/appcast.xml" % HOST
BETA_FEED = update_feed.beta_feed_url(CONFIGURED_FEED)
FEED_PATH = "/macos/appcast-beta.xml"
BUNDLE_ID = "ai.modelplan.app"
APP = Path("/Applications/ModelPlan.app")
EXECUTABLE = "Contents/MacOS/ModelPlan"
KEY_SERVICE = "ai.modelplan.reader-keys"
KEY_FILE = "Library/Caches/modelplan/reader-keys-v1.json"
KEY_SCOPE = "zai.account_usage.api_key"  # a key moves to the Keychain only when the person has allowed this scope
SETTINGS = "Library/Application Support/ModelPlan/settings.json"
CONSENT = ".config/modelplan/consent.json"
# Everything the app, its engine and the updater keep in the home folder: one snapshot per starting build.
PROFILE = ("Library/Application Support/ModelPlan", "Library/Caches/modelplan", "Library/Caches/" + BUNDLE_ID,
           "Library/HTTPStorages/" + BUNDLE_ID, "Library/Preferences/%s.plist" % BUNDLE_ID, "Library/Logs/ModelPlan",
           ".config/modelplan", ".codex", ".zcode")
# beta.3; newer builds before a find; newer builds after one (the key's title, then its label)
CHECK_TITLES = ("Check for updates", "Check for Updates", "Install…", "Install the new version")
SPARKLE = "{%s}" % update_feed.NS
SEED = {
    "declared": [{"planId": "synthetic-ok", "remainingPercent": 80, "resetMinutes": 120}],
    "codex": {"plan": "plus", "subscriptionRef": "aaaaaaaaaaaaaaaa", "windows": [
        {"kind": "five_hour", "windowMinutes": 300, "remainingPercent": 63, "resetMinutes": 240}]},
    "consent": {"allow": ["codex.local_history", KEY_SCOPE]},
    "files": [{"path": ".zcode/README", "text": "Rehearsal: makes the tool visible, so that its scope can be allowed.\n"}],
    "history": {"days": 30, "cwds": ["~/work/example"],
                "models": [{"model": "gpt-6.2-sol", "inputTokens": 240000, "outputTokens": 6000}]},
}


class Stop(Exception):
    """The rehearsal cannot go on; the message is the reason. Nothing falls back to the live host."""


# Packages: every fact is read from the package itself.

def signature_facts(text):
    """Team and first authority from `codesign -dvv`."""
    found = {}
    for line in text.splitlines():
        key, _, value = line.partition("=")
        if key in ("TeamIdentifier", "Authority", "Identifier"):
            found.setdefault(key, value)
    return {"team": found.get("TeamIdentifier"), "authority": found.get("Authority"), "signedID": found.get("Identifier")}


def package_facts(info, codesign, gatekeeper):
    facts = {"bundleID": info.get("CFBundleIdentifier"), "version": info.get("CFBundleShortVersionString"),
             "build": info.get("CFBundleVersion"), "key": info.get("SUPublicEDKey"), "feed": info.get("SUFeedURL"),
             "channel": info.get("ModelPlanUpdateChannel"), "ownerTest": info.get("ModelPlanOwnerTestBuild") is True,
             "source": info.get("ModelPlanPublicSource"), "notarized": "source=Notarized Developer ID" in gatekeeper}
    facts.update(signature_facts(codesign))
    facts["carriesUpdater"] = bool(facts["feed"] and facts["key"])
    return facts


def package_problems(facts, committed_key):
    want = {"bundleID": BUNDLE_ID, "signedID": BUNDLE_ID, "key": committed_key, "feed": CONFIGURED_FEED,
            "channel": "beta", "notarized": True, "ownerTest": False}
    problems = ["%s is %r" % (name, facts.get(name)) for name, value in want.items() if facts.get(name) != value]
    if not str(facts.get("authority")).startswith("Developer ID Application:") or facts.get("team") in (None, "not set"):
        problems.append("not signed with a Developer ID Application certificate")
    return problems


def read_package(app):
    app = Path(app)
    info = plistlib.loads((app / "Contents/Info.plist").read_bytes())
    subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
    signed = subprocess.run(["codesign", "-dvv", str(app)], capture_output=True, text=True, check=True).stderr
    gate = subprocess.run(["spctl", "-a", "-vv", str(app)], capture_output=True, text=True)
    return package_facts(info, signed, gate.stdout + gate.stderr if gate.returncode == 0 else "")


def verify_sums(folder):
    """The run's own SHA256SUMS, for the archive and the feed. Returns {name: digest}."""
    folder, digests = Path(folder), {}
    for line in (folder / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split(None, 1)
        name = name.strip().lstrip("*")
        if Path(name).name != name:
            raise Stop("SHA256SUMS names a path")
        if not (folder / name).exists():
            raise Stop(name + " is missing")
        if hashlib.sha256((folder / name).read_bytes()).hexdigest() != digest:
            raise Stop(name + " differs from SHA256SUMS")
        digests[name] = digest
    return digests


# Feeds

def feed_offer(data):
    rss = update_feed.parse_feed(data, BETA_FEED)
    found = update_feed.items(rss)
    if len(found) != 1:
        raise Stop("the feed holds %d releases, not one" % len(found))
    item, enclosure = found[0], found[0].find("enclosure")
    notes = next((d.text or "" for d in item.findall("description") if d.get(update_feed.XML_LANG) == "en"), "")
    return {"build": item.findtext(SPARKLE + "version"), "version": item.findtext(SPARKLE + "shortVersionString"),
            "archive": enclosure.get("url").rsplit("/", 1)[1], "length": int(enclosure.get("length")),
            "signature": enclosure.get(SPARKLE + "edSignature"), "notes": notes}


def edited_feed(data, build=None, signature=None):
    """A copy for a refusal case only: another build number, or another well-formed signature."""
    rss = update_feed.parse_feed(data, BETA_FEED)
    item = update_feed.items(rss)[0]
    if build is not None:
        item.find(SPARKLE + "version").text = build
        rss.find("channel").find(update_feed.HIGHEST_BUILD).text = build
    if signature is not None:
        if not update_feed.signature_ok(signature):
            raise ValueError("the wrong signature must be well-formed")
        item.find("enclosure").set(SPARKLE + "edSignature", signature)
    return ET.tostring(rss, encoding="utf-8", xml_declaration=True)


def notes_probe(notes):
    """The first words of the notes, without Markdown marks, to look for in the update window."""
    return " ".join(re.sub(r"[*_`#]", "", notes).split()[:4])


# The local update host

class Feed:
    """HTTPS for the update host's name. The log has one line per request, so it proves what the app fetched."""

    def __init__(self, log, certificate, key, port=443):
        self.log, self.port = Path(log), port
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(certificate, key)
        self.case, self.feed, self.archive, self.cut, self.server = "", b"", None, False, None
        self.key = None  # compared with what the provider's name receives; only the answer is logged

    def offer(self, case, feed, archive=None, cut=False):
        self.case, self.feed, self.archive, self.cut = case, feed, archive and Path(archive), cut

    def quota(self, authorization):
        """The provider's answer to a saved key, and whether it was the throwaway key. The header itself is never kept."""
        same = bool(self.key) and authorization in (self.key, "Bearer " + self.key)
        limit = {"type": "TOKENS_LIMIT", "unit": 3, "number": 5, "percentage": 40, "nextResetTime": int((time.time() + 7200) * 1000)}
        body = {"code": 200, "success": True, "msg": "ok", "data": {"limits": [limit], "level": "pro"}} if same \
            else {"code": 401, "success": False, "msg": "no"}
        return same, json.dumps(body).encode()

    def answer(self, path):
        if path == FEED_PATH:
            return self.feed, "application/xml"
        if self.archive is not None and path == "/macos/" + self.archive.name:
            return self.archive.read_bytes(), "application/zip"
        return None, "text/plain"

    def start(self):
        owner = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.headers.get("Host", "").split(":")[0] == PROVIDER:
                    same, sent = owner.quota(self.headers.get("Authorization", ""))
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(sent)))
                    self.end_headers()
                    owner.write({"case": owner.case, "host": PROVIDER, "path": self.path.split("?")[0], "status": 200, "savedKey": same})
                    self.wfile.write(sent)
                    self.close_connection = True
                    return
                body, kind = owner.answer(self.path)
                status, sent = 200 if body is not None else 404, body or b""
                self.send_response(status)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(sent)))
                self.end_headers()
                cut = owner.cut and kind == "application/zip"
                if cut:
                    sent = sent[:len(sent) // 2]
                line = {"case": owner.case, "path": self.path, "status": status, "bytes": len(sent), "cut": cut,
                        "sha256": hashlib.sha256(sent).hexdigest(), "agent": self.headers.get("User-Agent", "")}
                owner.write(line)
                self.wfile.write(sent)
                self.close_connection = True

            def log_message(self, *_):
                pass

        class Server(ThreadingHTTPServer):
            address_family = socket.AF_INET6
            daemon_threads = True

            def server_bind(self):
                self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
                super().server_bind()

            def handle_error(self, *_):  # a client that hangs up is no server fault
                pass

        self.server = Server(("::", self.port), Handler)
        self.port = self.server.server_address[1]
        self.server.socket = self.context.wrap_socket(self.server.socket, server_side=True)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def write(self, line):
        with self.log.open("a", encoding="utf-8") as log:
            log.write(json.dumps(line, sort_keys=True) + "\n")

    def stop(self):
        if self.server:
            self.server.shutdown()
            self.server.server_close()
            self.server = None

    def entries(self, case):
        lines = self.log.read_text(encoding="utf-8").splitlines() if self.log.exists() else []
        return [entry for entry in map(json.loads, lines) if entry["case"] == case]

    def requests(self, case):
        return [entry for entry in self.entries(case) if entry.get("host") != PROVIDER]

    def key_uses(self, case):
        """One bool per read with a saved key: was it the throwaway key?"""
        return [entry["savedKey"] for entry in self.entries(case) if entry.get("host") == PROVIDER]


def make_certificate(folder):
    """A two-day test authority and a certificate for the update host. Trusted only on the Mac that made it."""
    folder = Path(folder)
    config = folder / "openssl.cnf"
    config.write_text("[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=ModelPlan update rehearsal\n"
                      "[ca]\nbasicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n"
                      "[leaf]\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n"
                      "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid\n"
                      "subjectAltName=DNS:%s,DNS:%s\n" % (HOST, PROVIDER))

    def openssl(*arguments):
        subprocess.run(["openssl", *map(str, arguments)], check=True, capture_output=True, cwd=folder)
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-sha256", "-days", 2, "-config", config, "-extensions", "ca",
            "-keyout", "ca.key", "-out", "ca.pem")
    openssl("req", "-newkey", "rsa:2048", "-nodes", "-config", config, "-subj", "/CN=" + HOST, "-keyout", "leaf.key", "-out", "leaf.csr")
    openssl("x509", "-req", "-sha256", "-days", 2, "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
            "-extfile", config, "-extensions", "leaf", "-out", "leaf.pem")
    return folder / "ca.pem", folder / "leaf.pem", folder / "leaf.key"


def sudo(*command, **options):
    return subprocess.run(["sudo", "-n", *map(str, command)], check=True, capture_output=True, text=True, timeout=60, **options)


def redirect_host(authority, folder):
    """Block the real addresses first, then send the name to this Mac, then trust the test authority."""
    real = {}
    for name in (HOST, PROVIDER):
        found = subprocess.run("dig +short A %s; dig +short AAAA %s" % (name, name), shell=True, capture_output=True, text=True).stdout
        real[name] = [line for line in found.split() if re.fullmatch(r"[0-9.]+|[0-9a-f:]*:[0-9a-f:]+", line)]
        if not real[name]:
            raise Stop("the real addresses of %s are unknown, so it cannot be blocked" % name)
    rules = Path(folder) / "pf.conf"
    rules.write_text("block drop out quick proto { tcp udp } to { %s }\n" % " ".join(sorted({a for each in real.values() for a in each})))
    sudo("pfctl", "-ef", rules)
    sudo("tee", "-a", "/etc/hosts", input="".join("\n127.0.0.1 %s\n::1 %s\n" % (name, name) for name in (HOST, PROVIDER)))
    sudo("dscacheutil", "-flushcache")
    sudo("killall", "-HUP", "mDNSResponder")
    sudo("security", "add-trusted-cert", "-d", "-r", "trustRoot", "-k", "/Library/Keychains/System.keychain", authority)
    return real


def require_redirect(real):
    for name, addresses in real.items():
        here = {entry[4][0] for entry in socket.getaddrinfo(name, 443, proto=socket.IPPROTO_TCP)}
        if not here <= {"127.0.0.1", "::1"}:
            raise Stop(name + " still leads elsewhere")
        for address in addresses:
            target = "[%s]" % address if ":" in address else address
            reached = subprocess.run(["curl", "-sk", "-m", "5", "-o", "/dev/null", "--resolve", "%s:443:%s" % (name, target),
                                      "https://%s/" % name], capture_output=True)
            if reached.returncode == 0:
                raise Stop("the real %s still answers" % name)


# The update window (Sparkle 2.9.6, English titles)

STATES = (("error", "Update Error!"), ("current", "You’re up to date!"), ("ready", "Install and Relaunch"), ("offer", "Install Update"))


def button_named(tree, words):
    return next((node for node, _ in walkthrough.nodes(tree) if node.get("role") == "AXButton"
                 and words in (node.get("title"), node.get("label")) and walkthrough.visible(node)), None)


def unexpected_quit(tree):
    return any("quit unexpectedly" in str(node.get("value")) for node, _ in walkthrough.nodes(tree))


def update_window(tree):
    """(state, words) of the update window, or (None, [])."""
    for state, words in STATES:
        for window in tree.get("windows") or []:
            texts = [str(node[key]) for node, _ in walkthrough.walk(window) for key in ("title", "label", "value") if node.get(key)]
            if words in texts:
                return state, list(dict.fromkeys(texts))
    return None, []


# The profile: what must be the same after the update

def settings_changes(before, after):
    """Names of settings that had a value before and have another now. New names are fine."""
    old, new = before.get("settings", {}), after.get("settings", {})
    return sorted(name for name, value in old.items() if new.get(name) != value)


def key_place(item, on_disk):
    return {(True, False): "Keychain", (False, True): "file", (True, True): "both", (False, False): "nowhere"}[(item, bool(on_disk))]


def history_totals(ledger):
    """Imported use per day, as a person sees it. A new build may add fields and rows, never change these numbers."""
    totals = {}
    for row in ledger.get("rows") or []:
        for name in ("turns", "observedRequests", "observedOutputTokens"):
            totals[(row.get("day"), name)] = totals.get((row.get("day"), name), 0) + row.get(name, 0)
    return totals


def history_changes(before, after):
    old, new = history_totals(before), history_totals(after)
    return sorted({day for (day, name), value in old.items() if new.get((day, name)) != value})


def same_place(before, after, slack=2):
    """Edge, width and centre along the edge, as the walkthrough's restart check: a new build may draw the widget taller."""
    def place(frame):
        return frame[0], frame[2], frame[1] + frame[3] / 2
    return bool(before and after) and all(abs(a - b) <= slack for a, b in zip(place(before), place(after)))


def leaks(folder, secret):
    return sorted(p.name for p in Path(folder).rglob("*") if p.is_file() and secret.encode() in p.read_bytes())


def summary(result):
    lines = ["## App update rehearsal", ""]
    for role, facts in result.get("packages", {}).items():
        lines.append("- %s: %s build %s, team %s, channel %s, feed `%s`" % tuple(
            [role] + [facts.get(k) for k in ("version", "build", "team", "channel", "feed")]))
    lines += ["- %s: `%s`" % item for item in sorted(result.get("digests", {}).items())]
    lines += ["", "| Case | Row | Result | Detail |", "|---|---|---|---|"]
    for row in result["rows"]:
        detail = re.sub(r"\s+", " ", str(row["detail"])).replace("|", "\\|")[:400]
        lines.append("| %s | %s | %s | %s |" % (row["case"], row["row"], row["status"], detail))
    if result.get("stopped"):
        lines += ["", "**Stopped:** " + result["stopped"]]
    return "\n".join(lines) + "\n"


class Rehearsal:
    def __init__(self, host, feed, out, home):
        self.host, self.feed, self.out, self.home = host, feed, Path(out), Path(home)
        self.case, self.pid, self.shots, self.key = "", None, 0, "rehearsal-" + secrets.token_hex(16)
        self.forced = False  # the last quit needed a signal, so the app's "quit unexpectedly" question is this script's doing
        self.result = {"rows": [], "packages": {}, "digests": {}}

    def row(self, row, ok, detail=""):
        status = ok if isinstance(ok, str) else "pass" if ok else "fail"
        self.result["rows"].append({"case": self.case, "row": row, "status": status, "detail": detail})
        print(("%s | %s | %s | %s" % (self.case, row, status, detail)).replace(self.key, "[redacted]"), flush=True)

    # The app as a person sees it

    def pids(self):
        found = subprocess.run(["pgrep", "-f", "^%s/%s" % (APP, EXECUTABLE)], capture_output=True, text=True).stdout.split()
        return [int(pid) for pid in found]

    def tree(self):
        try:
            return self.host.helper("tree", self.pid)
        except walkthrough.WalkthroughError:
            return {}

    def shot(self, name):
        self.shots += 1
        stem = "%02d-%s-%s" % (self.shots, self.case, name)
        try:
            self.host.capture(self.out / (stem + ".png"))
        except (subprocess.SubprocessError, OSError):
            pass
        if self.pid:
            (self.out / (stem + ".json")).write_text(json.dumps(self.tree(), indent=1), encoding="utf-8")

    def until(self, probe, seconds, step=0.5):
        deadline = time.time() + seconds
        while True:
            value = probe()
            if value or time.time() >= deadline:
                return value
            time.sleep(step)

    def find(self, target, seconds=20):
        return self.until(lambda: walkthrough.resolve(self.tree(), target), seconds)

    def click(self, target, seconds=20, button="click"):
        node = self.find(target, seconds)
        if not node:
            self.shot("missing")
            raise Stop("%s: %s is not on screen" % (self.case, target))
        self.host.helper(button, *walkthrough.centre(node["frame"]))
        time.sleep(1)

    def press(self, title):
        """The result says little when the press opens a dialog or ends the app: the reply comes too late. Read the screen."""
        done = self.host.helper("press", self.pid, "title", title).get("pressed")
        time.sleep(1)
        return done

    def button(self, title):
        return button_named(self.tree(), title)

    def launch(self):
        subprocess.run(["open", str(APP)], check=True)
        found = self.until(self.pids, 30)
        if not found:
            raise Stop(self.case + ": the app did not start")
        self.pid = found[0]

    def settle(self):
        """Through the first run and the tour's question, until the widget has rested for a few seconds."""
        quiet, deadline = 0, time.time() + 150
        while time.time() < deadline:
            tree = self.tree()
            on = lambda target: walkthrough.resolve(tree, target)
            if unexpected_quit(tree):
                quiet = 0
                if not self.forced:
                    self.shot("quit-unexpectedly")
                    self.row("the app was not cut off", False, "it says that it quit unexpectedly last time")
                self.press("Not Now")
            elif on("ax:firstRun.done"):
                quiet = 0
                if on("ax:scope.firstRun.pickOne"):
                    self.click("ax^:scope.firstRun.tool.", 2)
                elif not on("ax:firstRun.doneReason"):
                    self.click("ax:firstRun.done", 2)
            elif on("first-run-window"):  # newer builds: closing the page allows nothing
                quiet = 0
                x, y, w, h = on("first-run-window")["frame"]
                self.host.helper("click", x + w * walkthrough.FIRST_RUN_PLATE[0], y + h * walkthrough.FIRST_RUN_PLATE[1])
                self.host.helper("key", "cmd-w")
            elif on("ax:tour.skipInvite"):
                quiet = 0
                self.host.helper("press", self.pid, "id", "tour.skipInvite")
            elif on(walkthrough.WIDGET_TILES):
                quiet += 1
                if quiet >= 8:
                    return
            time.sleep(1)
        self.shot("not-settled")
        raise Stop(self.case + ": the widget did not appear")

    def widget(self):
        node = self.find("window-of:" + walkthrough.WIDGET_TILES, 45)
        return node and node["frame"]

    def quit(self):
        """Through the menu, as a person quits; a signal only when that fails."""
        self.pid = next(iter(self.pids()), None)
        if self.pid:
            try:
                for answer in ("Cancel Update", "OK", "Remind Me Later"):  # an update window still open holds the menu
                    if walkthrough.resolve(self.tree(), "label:" + answer):
                        self.press(answer)
                self.click("status-item", 5, "rightclick")
                self.press("Quit ModelPlan")
            except (Stop, walkthrough.WalkthroughError):
                pass
            self.forced = not self.until(lambda: not self.pids(), 15)
            if self.forced:
                print("%s | the menu did not quit the app; using a signal" % self.case, flush=True)
        for sign in (signal.SIGTERM, signal.SIGKILL):
            for pid in self.pids():
                try:
                    os.kill(pid, sign)
                except ProcessLookupError:
                    pass
            if self.until(lambda: not self.pids(), 10):
                break
        self.pid = None
        # An update helper left by a refused case belongs to this app and this case only.
        subprocess.run(["pkill", "-f", BUNDLE_ID + "/org.sparkle-project.Sparkle"], capture_output=True)

    def check_for_updates(self):
        """Settings > About > Check for updates, then the answer of the update window."""
        self.click("status-item", 30, "rightclick")
        if not self.press("Settings…"):
            self.shot("no-settings-item")
            raise Stop(self.case + ": the menu has no Settings… item")
        if self.until(lambda: walkthrough.resolve(self.tree(), "ax:settings.sidebar")
                      or walkthrough.resolve(self.tree(), "ax:section-about"), 30) is None:
            self.shot("no-settings")
            raise Stop(self.case + ": Settings did not open")
        if walkthrough.resolve(self.tree(), "ax:section-about"):
            self.host.helper("press", self.pid, "id", "section-about")
            if not self.until(lambda: any(self.button(t) for t in CHECK_TITLES), 8):
                self.click("ax:section-about", 5)
        else:
            about, side = self.find("ax:settings.pane.about", 10), self.find("ax:settings.sidebar", 5)
            if not (about and side):
                self.shot("no-about")
                raise Stop(self.case + ": Settings has no About page")
            # The widget rests on the left edge and may lie over the word, so press the free right part of the row.
            self.host.helper("click", side["frame"][0] + side["frame"][2] * 0.8, walkthrough.centre(about["frame"])[1])
        title = self.until(lambda: next((t for t in CHECK_TITLES if self.button(t)), None), 20)
        if not title:
            self.shot("no-check-button")
            raise Stop(self.case + ": About has no Check for updates")
        pressed = time.time()
        node = self.button(title)
        if node.get("title") == title:
            self.press(title)
        else:  # a drawn key may carry the words as its label only
            self.host.helper("click", *walkthrough.centre(node["frame"]))
        found = self.answer(100)  # a host that does not answer is given up after the system's 60 seconds
        self.waited = round(time.time() - pressed)
        return found

    def answer(self, seconds, but=()):
        found = self.until(lambda: (lambda state: state if state[0] and state[0] not in but else None)(update_window(self.tree())), seconds)
        self.shot(found[0] if found else "no-answer")
        return found or (None, [])

    def sparkle_log(self, since):
        shown = subprocess.run(["log", "show", "--start", since, "--style", "compact", "--predicate",
                                'subsystem BEGINSWITH "org.sparkle-project"'], capture_output=True, text=True, timeout=180).stdout
        (self.out / ("sparkle-%s.log" % self.case)).write_text(shown, encoding="utf-8")
        return [line for line in shown.splitlines() if re.search(r"error|refus|signature|downgrade", line, re.I)]

    # Profiles

    def reset(self, package, snapshot=None):
        self.quit()
        shutil.rmtree(APP, ignore_errors=True)
        for name in PROFILE:
            path = self.home / name
            shutil.rmtree(path, ignore_errors=True) if path.is_dir() else path.unlink() if path.exists() else None
        subprocess.run(["defaults", "delete", BUNDLE_ID], capture_output=True)
        while subprocess.run(["security", "delete-generic-password", "-s", KEY_SERVICE], capture_output=True).returncode == 0:
            pass
        subprocess.run(["killall", "cfprefsd"], capture_output=True)
        if snapshot:
            with tarfile.open(snapshot) as saved:
                saved.extractall(self.home)
        subprocess.run(["ditto", str(package), str(APP)], check=True)

    def prepare(self, package, snapshot):
        """The one snapshot of a starting build: first run done, settings chosen, history imported, a throwaway key saved."""
        self.reset(package)
        cli = APP / "Contents/Helpers/modelplan"
        env = walkthrough.seed_profile(self.host, cli, self.home, SEED, datetime.datetime.now(datetime.timezone.utc))
        self.launch()
        self.settle()
        self.shot("first-run-done")
        self.quit()
        path = self.home / SETTINGS
        document = json.loads(path.read_text(encoding="utf-8"))
        document["settings"].update(dockEdge="left", dockAlongFraction=0.3, language="en", followsSystemLanguage=False)
        path.write_text(json.dumps(document), encoding="utf-8")
        imported = self.host.run([str(cli), "history", "--import", "--days", "30", "--json", "--offline"], env, timeout=180)
        report = json.loads(imported.stdout) if imported.returncode == 0 else {}
        said = ", ".join("%s %s %s" % (each.get("source"), each.get("status"), each.get("turns", 0)) for each in report.get("sources") or [])
        # The app may have imported it by itself before; then the command adds nothing. The store is what counts.
        self.history = Path(report.get("file") or self.home / "Library/Caches/modelplan/observed/imported.json")
        ledger = json.loads(self.history.read_text(encoding="utf-8")) if self.history.exists() else {}
        turns = sum(value for (_, name), value in history_totals(ledger).items() if name == "turns")
        self.row("history is imported", turns > 0, "%d turns in the store; the command said: %s" % (turns, said or "exit %d" % imported.returncode))
        if not turns:
            raise Stop("no history was imported, so nothing can be kept")
        self.launch()
        self.settle()
        self.quit()
        # Seed the legacy file last so the starting app can migrate it on launch.
        key = self.home / KEY_FILE
        key.write_text(json.dumps({"schemaVersion": 1, "providers": {"zai": {"key": self.key, "region": "global"}}}))
        key.chmod(0o600)
        with tarfile.open(snapshot, "w") as saved:
            for name in PROFILE:
                if (self.home / name).exists():
                    saved.add(self.home / name, arcname=name)

    def state(self):
        login = subprocess.run(["sudo", "-n", "sfltool", "dumpbtm"], capture_output=True, text=True).stdout
        return {"settings": json.loads((self.home / SETTINGS).read_text(encoding="utf-8")),
                "consent": json.loads((self.home / CONSENT).read_text(encoding="utf-8")), "history": json.loads(self.history.read_text(encoding="utf-8")) if self.history.exists() else {},
                "keyFiles": self.key_files(),
                "keyItem": subprocess.run(["security", "find-generic-password", "-s", KEY_SERVICE], capture_output=True).returncode == 0,
                "loginItem": BUNDLE_ID in login}

    def key_files(self):
        """Files of the app, the engine or the updater that hold the key, wherever they are. Names only."""
        return sorted({name for part in PROFILE if (self.home / part).is_dir() for name in leaks(self.home / part, self.key)}
                      | {Path(part).name for part in PROFILE if (self.home / part).is_file() and self.key.encode() in (self.home / part).read_bytes()})

    def key_record(self):
        """The old file after a move: an entry that says where the key is, without the key."""
        path = self.home / KEY_FILE
        entry = json.loads(path.read_text(encoding="utf-8"))["providers"].get("zai", {}) if path.exists() else {}
        return entry.get("keychain") is True and "key" not in entry

    def key_used(self, earlier, seconds):
        """Whether a read after `earlier` reads reached the provider's name with the saved key."""
        self.until(lambda: len(self.feed.key_uses(self.case)) > earlier, seconds, 2)
        later = self.feed.key_uses(self.case)[earlier:]
        return bool(later) and all(later), "%d reads, %d with the saved key" % (len(later), sum(later))

    def key_rows(self, when, facts, earlier, *, role):
        """Place first, then use: the engine reads on its own schedule, at most every ten minutes."""
        # Only the original beta.3 start predates migration. Every candidate must use the Keychain.
        if role != "start" or facts["build"] != "8230":
            self.until(lambda: self.state()["keyItem"] and not self.key_files(), 90, 3)
            state = self.state()
            self.row("the saved key is in the Keychain " + when, state["keyItem"] and self.key_record(), key_place(state["keyItem"], state["keyFiles"]))
            self.row("no file holds the key " + when, not state["keyFiles"], ", ".join(state["keyFiles"]) or "the old file only says that the Keychain has it")
        else:
            state = self.state()
            self.row("the saved key is in its file " + when, not state["keyItem"] and bool(state["keyFiles"]), key_place(state["keyItem"], state["keyFiles"]))
        self.row("the saved key works " + when, *self.key_used(earlier, 720))

    # Cases

    def begin(self, case, package, snapshot):
        self.case = case
        self.reset(package, snapshot)
        self.since = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    def usable(self, build):
        """The installed app is still the old build, its seal holds and it starts."""
        facts = read_package(APP)
        self.quit()
        self.launch()
        self.settle()
        self.row("the old app stays usable", facts["build"] == build and facts["notarized"], "build %s starts" % facts["build"])

    def fetched(self, *paths):
        seen = self.feed.requests(self.case)
        names = [entry["path"].rsplit("/", 1)[1] for entry in seen if entry["status"] == 200]
        wanted = [path.rsplit("/", 1)[1] for path in paths]
        self.row("the local host served the app", all(name in names for name in wanted) and all("Sparkle" in e["agent"] or "ModelPlan" in e["agent"] for e in seen),
                 "; ".join(sorted({"%s (%s)" % (e["path"], e["agent"]) for e in seen})) or "no request")

    def install(self):
        self.press("Install Update")
        return self.answer(180, but=("offer",))

    def refused(self, start, archive, expected):
        self.launch()
        self.settle()
        state, words = self.check_for_updates()
        self.row("the feed's offer is shown", state == "offer", state)
        if state == "offer":
            state, words = self.install()
            if state == "ready":  # some checks run only after the last yes
                self.press("Install and Relaunch")
                state, words = self.answer(60, but=("ready",))
        errors = self.sparkle_log(self.since)
        self.row("the archive is refused", state == "error" and any(re.search(expected, line, re.I) for line in errors + words),
                 " / ".join((errors or words)[-3:]) or "no error seen")
        self.fetched(FEED_PATH, "/macos/" + archive)
        self.usable(start["build"])

    def update(self, start, target, offer):
        self.launch()
        self.settle()
        self.key_rows("before the update", start, 0, role="start")
        before, place, old = self.state(), self.widget(), self.pid
        state, words = self.check_for_updates()
        self.row("the update is offered", state == "offer" and any(offer["version"] in word for word in words), state)
        self.row("the notes are shown", any(notes_probe(offer["notes"]) in word for word in words), notes_probe(offer["notes"]))
        if state != "offer":
            raise Stop("no offer, so there is nothing to install")
        state, words = self.install()
        self.row("it is ready after the download", state == "ready", state)
        if state != "ready":
            self.sparkle_log(self.since)
            raise Stop("the update could not be installed")
        uses = len(self.feed.key_uses(self.case))
        self.press("Install and Relaunch")
        started = self.until(lambda: [pid for pid in self.pids() if pid != old], 90)
        self.sparkle_log(self.since)
        self.row("the app starts again by itself", bool(started), "new process" if started else "no new process")
        if not started:
            raise Stop("the app did not start again")
        self.pid = started[0]
        facts = read_package(APP)
        self.row("the new build is installed", facts == target, "build %s, notarized %s" % (facts["build"], facts["notarized"]))
        self.forced = False
        self.settle()
        after_place = self.widget()
        time.sleep(15)  # the first start of the new build moves its stores
        self.shot("after-update")
        after = self.state()
        changed = settings_changes(before["settings"], after["settings"])
        self.row("settings are kept", not changed, "changed: " + ", ".join(changed) if changed else "%d values" % len(before["settings"]["settings"]))
        self.row("the widget keeps its place", same_place(place, after_place), "%s -> %s" % (place, after_place))
        self.row("reading permissions are kept", before["consent"] == after["consent"],
                 "same record" if before["consent"] == after["consent"] else "the record differs")
        days = history_changes(before["history"], after["history"])
        self.row("imported history is kept", bool(before["history"].get("rows")) and not days,
                 "changed days: " + ", ".join(days) if days else "%d days with the same numbers" % len({d for d, _ in history_totals(before["history"])}))
        self.row("Open at Login is kept", before["loginItem"] == after["loginItem"], "registered: %s" % after["loginItem"])
        self.row("macOS permission questions", "not-run", "Notifications and Accessibility need a person; see the pictures for any question shown")
        self.fetched(FEED_PATH, "/macos/" + offer["archive"])
        self.key_rows("after the update", target, uses, role="target")
        self.shot("after-key")

    def check_start(self, old, feed):
        """Without a target: the profile, the way to About and the use of the key, on the installed older version alone."""
        self.case = "start-only"
        self.feed.offer(self.case, feed, None)
        snapshot = self.out.parent / "start.tar"
        self.prepare(old["app"], snapshot)
        self.begin(self.case, old["app"], snapshot)
        self.launch()
        self.settle()
        self.key_rows("before the update", self.result["packages"]["start"], 0, role="start")
        state, _ = self.check_for_updates()
        self.row("the published version is the newest", state == "current", state)

    def run(self, old, new):
        """`old` and `new`: {app, feed, archive, offer}. The update comes first, so its answer is there within minutes."""
        old_app, new_app = old["app"], new["app"]
        old_facts, new_facts = self.result["packages"]["start"], self.result["packages"]["target"]
        old_offer, new_offer = old["offer"], new["offer"]
        snapshots = self.out.parent / "snapshots"
        snapshots.mkdir()
        self.case = "prepare-start"
        self.feed.offer(self.case, old["feed"], old["archive"])
        self.prepare(old_app, snapshots / "start.tar")

        def begin(case, app, snapshot, feed, archive, cut=False):
            self.begin(case, app, snapshots / snapshot)
            self.feed.offer(case, feed, archive, cut)

        def wrong_signature():
            begin("wrong-signature", old_app, "start.tar", edited_feed(new["feed"], signature=old_offer["signature"]), new["archive"])
            self.refused(old_facts, new_offer["archive"], "signature")

        def no_feed():
            begin("no-connection", old_app, "start.tar", new["feed"], new["archive"])
            self.feed.stop()
            try:
                self.launch()
                self.settle()
                state, words = self.check_for_updates()
            finally:
                self.feed.start()
            self.row("the failed check is said", state == "error", "after %d s: %s" % (self.waited, " / ".join(words[-3:])))
            self.usable(old_facts["build"])
            state, _ = self.check_for_updates()
            self.row("a later check works", state == "offer", state)

        def cut_download():
            begin("cut-download", old_app, "start.tar", new["feed"], new["archive"], cut=True)
            self.launch()
            self.settle()
            state, words = self.check_for_updates()
            if state == "offer":
                state, words = self.install()
            self.row("the lost download is said", state == "error", " / ".join(words[-3:]))
            self.row("the download was cut", any(e["cut"] for e in self.feed.requests(self.case)), "")
            self.usable(old_facts["build"])

        def withdrawn():
            feed = update_feed.withdraw(new["feed"], feed=BETA_FEED, version=new_offer["build"])
            begin("withdrawn", old_app, "start.tar", feed, new["archive"])
            self.launch()
            self.settle()
            state, _ = self.check_for_updates()
            self.row("a fresh check no longer offers it", state == "current", state)
            self.fetched(FEED_PATH)

        def update():
            begin("update", old_app, "start.tar", new["feed"], new["archive"])
            self.update(old_facts, new_facts, new_offer)

        def lower():
            self.case = "prepare-target"
            self.feed.offer(self.case, new["feed"], new["archive"])
            self.prepare(new_app, snapshots / "target.tar")
            begin("lower-offer", new_app, "target.tar", old["feed"], old["archive"])
            self.launch()
            self.settle()
            state, _ = self.check_for_updates()
            self.row("a lower build is not offered", state == "current", state)
            self.fetched(FEED_PATH)
            begin("lower-archive", new_app, "target.tar", edited_feed(old["feed"], build="99999999"), old["archive"])
            self.refused(new_facts, old_offer["archive"], "downgrade")

        for case in (update, wrong_signature, no_feed, cut_download, withdrawn, lower):
            try:
                case()
            except (Stop, walkthrough.WalkthroughError, subprocess.SubprocessError, OSError, ValueError, KeyError) as error:
                self.row("the case was walked to its end", False, "%s: %s" % (type(error).__name__, error))
                self.shot("stopped")


def target_problems(build, above, withheld):
    """A real rehearsal takes only a build that may be published and that is newer than every package people have."""
    problems = [] if int(build) > above else ["build %s is not higher than %d, the starting build" % (build, above)]
    return problems + ["build %s is withheld" % build for entry in withheld if str(entry["build"]) == build]


def published(folder, unpacked):
    """The files of one release as its run made them: {feed, archive, app, digests, offer}."""
    folder = Path(folder)
    digests = verify_sums(folder)
    feed = (folder / "appcast-beta.xml").read_bytes()
    offer = feed_offer(feed)
    archive = folder / offer["archive"]
    if not {"appcast-beta.xml", archive.name} <= set(digests) or archive.stat().st_size != offer["length"]:
        raise Stop("the feed and the archive of %s do not belong together" % offer["build"])
    subprocess.run(["ditto", "-x", "-k", str(archive), str(unpacked)], check=True)
    return {"feed": feed, "archive": archive, "app": Path(unpacked) / "ModelPlan.app", "digests": digests, "offer": offer}


def write_evidence(out, result, secret):
    report, notes = out / "result.json", out / "SUMMARY.md"
    report.write_text(json.dumps(result, indent=1, sort_keys=True), encoding="utf-8")
    notes.write_text(summary(result), encoding="utf-8")
    leaked = leaks(out, secret)
    if leaked:
        for name in leaked:
            (out / name).unlink()
        # Both reports can repeat the same unsafe detail. Replace them with a fixed failure.
        result["stopped"] = "The throwaway key was found in the evidence. Affected files were removed."
        failure = {"stopped": result["stopped"], "rows": []}
        report.write_text(json.dumps(failure), encoding="utf-8")
        notes.write_text(summary(failure), encoding="utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--start", type=Path, required=True, help="published files of the installed older version")
    parser.add_argument("--start-build", required=True, help="the build number the older version must have")
    parser.add_argument("--above", type=int, default=0, help="the target's build must be higher than this one")
    parser.add_argument("--target", type=Path, help="signed files of the higher build; without it only the start is checked")
    parser.add_argument("--helper", type=Path, required=True, help="the built walkthrough_input.swift")
    parser.add_argument("--work", type=Path, required=True, help="a new folder; only its out/ is evidence")
    args = parser.parse_args(argv)
    if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
        parser.error("this replaces the app and its data: it runs only on a throwaway hosted Mac")
    out = args.work / "out"
    out.mkdir(parents=True)
    ca, leaf, key = make_certificate(args.work)
    feed = Feed(out / "requests.jsonl", leaf, key)
    host = walkthrough.Host(str(args.helper))
    rehearsal = Rehearsal(host, feed, out, Path.home())
    feed.key = rehearsal.key
    result = rehearsal.result
    try:
        old = published(args.start, args.work / "old")
        new = published(args.target, args.work / "new") if args.target else None
        committed = (HERE.parents[1] / "update/sparkle-public-key.txt").read_text().strip()
        rehearsal.case = "packages"
        for role, files in (("start", old), ("target", new)) if new else (("start", old),):
            facts = result["packages"][role] = read_package(files["app"])
            problems = package_problems(facts, committed)
            if facts["build"] != files["offer"]["build"]:
                problems.append("its feed names build " + files["offer"]["build"])
            if role == "start" and facts["build"] != args.start_build:
                problems.append("it is not build " + args.start_build)
            if role == "target":
                withheld = json.loads((HERE.parents[1] / "tools/distribution/withheld-builds.json").read_text(encoding="utf-8"))
                problems += target_problems(facts["build"], args.above, withheld)
            rehearsal.row(role + " package", not problems, "; ".join(problems) or "build %s" % facts["build"])
            result["digests"].update({role + " " + name: digest for name, digest in files["digests"].items()})
            if problems:
                raise Stop("a package is not what it should be")
        if new and result["packages"]["start"]["team"] != result["packages"]["target"]["team"]:
            raise Stop("the packages have different teams")
        if new and int(result["packages"]["target"]["build"]) <= int(result["packages"]["start"]["build"]):
            raise Stop("the target is not a higher build")
        real = redirect_host(ca, args.work)
        feed.start()
        require_redirect(real)
        rehearsal.row("the real update host is blocked", True, "%d addresses" % len(real[HOST]))
        walkthrough.set_display(host)
        rehearsal.run(old, new) if new else rehearsal.check_start(old, old["feed"])
        require_redirect(real)
        rehearsal.case = "packages"
        rehearsal.row("the real update host stayed blocked", True, "")
    except (Stop, walkthrough.WalkthroughError, subprocess.SubprocessError, OSError, ValueError, KeyError) as error:
        output = getattr(error, "stderr", None) or b""
        output = output.decode(errors="replace") if isinstance(output, bytes) else output
        result["stopped"] = ("%s: %s %s" % (type(error).__name__, error, output)).strip()[:600]
    finally:
        rehearsal.quit()
        feed.stop()
    write_evidence(out, result, rehearsal.key)
    return 1 if result.get("stopped") or any(row["status"] == "fail" for row in result["rows"]) else 0


if __name__ == "__main__":
    sys.exit(main())
