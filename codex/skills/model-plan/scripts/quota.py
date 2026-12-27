#!/usr/bin/env python3
"""Read the engine's agent-facing quota summary using the installed ModelPlan CLI.

The executable entry point delegates to the consent-fenced read-only engine.
The historical fallback reader helpers below remain for their regression checks.
"""
import argparse
import datetime as dt
import json
import math
import os
from pathlib import Path
import re
import stat
import sys

NOTE = ("Local observations only, read from files on this machine; never sent anywhere. "
        "Percentages are the harness's own usage meters, not token or task counts. "
        "Pace and headroom are estimates that assume the recent rate of use continues.")
STALE_AFTER = 60  # minutes
DEFAULT_MINUTES = {"five_hour": 300, "weekly": 10080, "monthly": 43200}
IDENT = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}")
ROLLOUT = re.compile(r"rollout-.*\.jsonl")
CODEX_FILES, CODEX_TAIL, CODEX_HEAD = 8, 4 << 20, 1 << 20
# Recent rate of use (as in the Go client): look back up to 45 minutes over at least 10, from a
# reading at most 10 minutes old; project a run-out only from a rise of 2 points or more; running
# out within 180 minutes, before the reset, is tight. History: the last hour, one sample per 2 minutes.
RECENT_LOOK, RECENT_MIN_SPAN, RECENT_FRESH, RECENT_MIN_RISE, RUNS_OUT_TIGHT = 45 * 60, 10 * 60, 10 * 60, 2.0, 180
PACE_MARGIN = 5.0  # points: allowance left must lead or trail the time left by this much
RECENT_KEEP, SAMPLE_EVERY = 3600, 120


def iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") if t else None


def parse_time(v):
    if not isinstance(v, str) or not v or len(v) > 40:
        return None
    try:
        t = dt.datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    return t.astimezone(dt.timezone.utc) if t.tzinfo else None


def from_unix(v):
    if type(v) is not int or v <= 0:
        return None
    return dt.datetime.fromtimestamp(v, dt.timezone.utc)


def finite(v, lo, hi):
    return v if type(v) in (int, float) and math.isfinite(v) and lo <= v <= hi else None


def clip(v):
    if not isinstance(v, str):
        return ""
    v = v.strip()
    return v if len(v) <= 80 and IDENT.fullmatch(v) else ""


def round1(v):
    return math.floor(v * 10 + 0.5) / 10 if v >= 0 else -math.floor(-v * 10 + 0.5) / 10


def read_bounded(path, limit):
    try:
        info = os.lstat(path)
    except FileNotFoundError:
        return None, "missing"
    except OSError:
        return None, "unreadable"
    if not stat.S_ISREG(info.st_mode):
        return None, "unsafe_path"
    if info.st_size > limit:
        return None, "too_large"
    try:
        with open(path, "rb") as f:
            return f.read(limit + 1), ""
    except OSError:
        return None, "unreadable"


def window(kind, used, resets_at, observed, minutes=0, mode="fixed", limit=""):
    w = {"kind": kind}
    if limit:
        w["limit"] = limit
    w["usedPercent"] = used
    if minutes:
        w["windowMinutes"] = minutes
    w["resetsAt"] = resets_at
    if mode:
        w["resetMode"] = mode
    w["observedAt"] = observed
    return w


# ---- recent readings of a window ("_recent", never printed: eval_window pops it)

def same_cycle(a, b):
    return a is not None and b is not None and abs((a - b).total_seconds()) < 120


def sample_of(w):
    if w.get("usedPercent") is None or not w.get("observedAt"):
        return None
    return {"at": w["observedAt"], "used": w["usedPercent"], "resetsAt": w.get("resetsAt")}


def thin(ss, w):
    obs = w.get("observedAt")
    keep = sorted((x for x in ss if obs and same_cycle(x["resetsAt"], w.get("resetsAt")) and x["at"] < obs
                   and (obs - x["at"]).total_seconds() <= RECENT_KEEP), key=lambda x: x["at"])
    out = []
    for x in keep:
        if not out or (x["at"] - out[-1]["at"]).total_seconds() >= SAMPLE_EVERY:
            out.append(x)
    return out


def with_history(w, older):
    """w, which replaces older, keeping older's readings (and older itself) as samples."""
    rec = list(older.get("_recent", [])) + list(w.get("_recent", []))
    s = sample_of(older)
    if s:
        rec.append(s)
    w = dict(w)
    w["_recent"] = thin(rec, w)
    return w


def recent_rate(w, recent, now, used, left):
    obs, resets = w.get("observedAt"), w.get("resetsAt")
    if not obs or not resets or (now - obs).total_seconds() > RECENT_FRESH:
        return
    base_at, base_used = obs, used
    for x in recent:
        if same_cycle(x["resetsAt"], resets) and x["at"] <= obs and (obs - x["at"]).total_seconds() <= RECENT_LOOK and x["at"] < base_at:
            base_at, base_used = x["at"], x["used"]
    span, rise = (obs - base_at).total_seconds(), used - base_used
    if span < RECENT_MIN_SPAN or rise < 0:
        return
    rate = rise / (span / 3600)
    w["recentPercentPerHour"] = round1(rate)
    if rise < RECENT_MIN_RISE or used >= 100 or left is None:
        return
    out = max(1, math.ceil((100 - used) / rate * 60 - (now - obs).total_seconds() / 60))
    if out < left:
        w["runsOutInMinutes"] = out


# ---- Claude Code snapshot (written by `modelplan statusline`)

def session_key(session_id):
    """The one-way key `modelplan statusline` stores for a Claude Code session (never the id)."""
    import hashlib
    return hashlib.sha256(("modelplan-session:" + session_id).encode()).hexdigest()[:16] if session_id else ""


def read_claude_code(cache, session="", now=None):
    clock = now  # retention is judged on the caller's clock, as report() gives it
    now = now or dt.datetime.now(dt.timezone.utc)
    st = {"source": "claude-code"}
    raw, status = read_bounded(os.path.join(cache, "observed", "claude-code.json"), 64 << 10)
    if status:
        st["status"] = status
        if status == "missing":
            st["reason"] = "no status-line snapshot yet; install the ModelPlan status line in Claude Code"
        return [], st
    try:
        s = json.loads(raw)
        assert isinstance(s, dict) and s.get("schemaVersion") == 1
        observed = parse_time(s.get("observedAt"))
        h = s.get("harness") if isinstance(s.get("harness"), dict) else {}
        # Whose model and effort these are; the usage windows are the account's either way. The
        # top level is the latest writer's (perhaps another session, or one without an id);
        # "sessions" keeps each recent session's own reading, used while under a day old.
        key = s.get("sessionKey") if isinstance(s.get("sessionKey"), str) else ""
        own, own_at = bool(session) and session_key(session) == key, None
        if session and not own:
            for x in s.get("sessions") or []:
                at = parse_time(x.get("observedAt")) if isinstance(x, dict) else None
                if at and x.get("sessionKey") == session_key(session) and isinstance(x.get("harness"), dict) \
                        and (now - at).total_seconds() < 24 * 3600:
                    h, own, own_at = x["harness"], True, at
                    break
        harness = {k: clip(h.get(k)) for k in ("model", "effort") if clip(h.get(k))}
        if isinstance(h.get("fastMode"), bool):
            harness["fastMode"] = h["fastMode"]
        if clip(h.get("version")):
            harness["version"] = clip(h["version"])
        if own_at:
            harness["observedAt"] = own_at
        if own:
            harness["attribution"] = "current-thread"
        elif session and key:
            harness["attribution"] = "recent-thread"
        # Sessions share windows only on one endpoint: the top level is the latest writer's, "pools"
        # holds the others in use (history as "unix=used,..." in each window's cycle).
        top = s.get("harness") if isinstance(s.get("harness"), dict) else {}
        # key|since|observed|subscription|endpoint|flags|windows
        rows = [f for f in (x.split("|") for x in s.get("readings") or [] if isinstance(x, str)) if len(f) == 7]
        src, endpoint = s, h.get("endpoint") or ""
        known = [f for f in rows if session and not own and f[0] == session_key(session)]
        if known:  # its harness entry is gone, but its newest reading names its endpoint
            newest = max(known, key=lambda f: int(f[2]))[4]
            names = [""] + [p.get("endpoint") or "" for p in [top] + (s.get("pools") or []) if isinstance(p, dict)]
            endpoint = next((e for e in names if session_key(e) == newest), None)
        # Its reading was dropped after it ran on a custom endpoint, or may have been: not known.
        if session and not own and (session_key(session)[:8] in (s.get("elsewhere") or "").split()
                                    or not known and s.get("elsewhereFull") is True):
            endpoint = None
        if endpoint != (top.get("endpoint") or ""):
            src = next((p for p in s.get("pools") or [] if isinstance(p, dict) and (p.get("endpoint") or "") == endpoint), {})
            observed = parse_time(src.get("observedAt")) or observed
        # Windows go only to a session that has reported one on its endpoint itself.
        mine = [f for f in rows if session and f[0] == session_key(session) and f[4] == session_key(endpoint)]
        ident = s.get("identity") if isinstance(s.get("identity"), dict) else {}
        kept_ref = s.get("windowsRef") if src is s else src.get("subscriptionRef")
        if src is s and not kept_ref and s.get("windowsUnbound") is not True and endpoint == "":
            kept_ref = ident.get("subscriptionRef")  # saved before windows carried their own
        other_account = bool(endpoint == "" and kept_ref and ident.get("subscriptionRef") and kept_ref != ident["subscriptionRef"])
        if mine and not mine[0][6]:
            src = {}
        windows = []
        for w in src.get("windows") or []:
            kind = w.get("kind") if w.get("kind") in ("five_hour", "weekly", "spend") else "unknown"
            x = window(kind, finite(w.get("usedPercent"), 0, 1000), parse_time(w.get("resetsAt")),
                       parse_time(w.get("observedAt")) or observed, finite(w.get("windowMinutes"), 1, 10**6) or 0)
            for k in ("usedUsd", "limitUsd"):
                if finite(w.get(k), 0, 1e9) is not None:
                    x[k] = w[k]
            recent = src.get("recent") if isinstance(src.get("recent"), dict) else {}
            samples = recent.get(kind) if isinstance(recent.get(kind), list) else []
            history = src.get("history") if isinstance(src.get("history"), dict) else {}
            if isinstance(history.get(kind), str) and history[kind]:
                pairs = [f.split("=") for f in history[kind].split(",")]
                samples = [{"at": from_unix(int(f[0])).isoformat(), "used": float(f[1]), "resetsAt": w.get("resetsAt")} for f in pairs]
            # Snapshots also retain a sparse day; keep the newest readings for the burst rate.
            x["_recent"] = [{"at": parse_time(r.get("at")), "used": finite(r.get("used"), 0, 1000), "resetsAt": parse_time(r.get("resetsAt"))}
                            for r in samples[-64:] if isinstance(r, dict) and parse_time(r.get("at")) and finite(r.get("used"), 0, 1000) is not None]
            # Disputed by an open session, or recorded under another account: never surplus.
            x["_disputed"], x["_from_session"] = src.get("conflict") is True or other_account, True
            windows.append(x)
        # A window goes at its own reset or 24 hours after its observation, whichever is first.
        held = windows
        if clock:
            windows = [x for x in windows if not (x["resetsAt"] and x["resetsAt"] <= clock)
                       and not (x["observedAt"] and (clock - x["observedAt"]).total_seconds() >= 24 * 3600)]
        if held:  # the age of the last response, not of the last render, also once all are withdrawn
            observed = max((x["observedAt"] for x in windows or held if x["observedAt"]), default=observed)
    except (ValueError, AssertionError, AttributeError, TypeError):
        st["status"] = "invalid"
        return [], st
    st["status"] = "ok"
    if not windows:
        st["reason"] = "Claude Code's last reading is older than 24 hours or its window has reset" if held else \
            "Claude Code reported no usage windows (API key or not yet a response this session)"
    acct = {"source": "claude-code", "observedAt": observed, "harness": harness, "windows": windows}
    # The subscription the CLI's status line recorded (a random local reference, never an identity):
    # the account these windows were recorded under, while it is the signed-in one. A custom endpoint's
    # windows, and ones recorded before any account was known, do not inherit the signed-in account.
    ref = ident.get("subscriptionRef")
    if endpoint == "" and kept_ref == ref and isinstance(ref, str) and re.fullmatch(r"[0-9a-f]{16}", ref) and parse_time(ident.get("observedAt")) \
            and os.environ.get("MODELPLAN_IDENTITY", "").lower() not in ("off", "0", "false"):
        acct["subscription"] = {"subscriptionRef": ref, "status": "verified", "basis": "claude-config", "observedAt": parse_time(ident["observedAt"])}
    return [acct], st


# ---- Codex session logs

def dirs_desc(p):
    try:
        return sorted((e.path for e in os.scandir(p) if e.is_dir(follow_symlinks=False)), reverse=True)
    except OSError:
        return []


def newest_rollouts(root, n):
    found = []
    for y in dirs_desc(root):
        for m in dirs_desc(y):
            for d in dirs_desc(m):
                try:
                    for e in os.scandir(d):
                        if e.is_file(follow_symlinks=False) and ROLLOUT.fullmatch(e.name):
                            found.append((e.stat().st_mtime, e.path))
                except OSError:
                    pass
                if len(found) >= n * 2:
                    break
            else:
                continue
            break
        else:
            continue
        break
    found.sort(reverse=True)
    return [p for _, p in found[:n]]


def kind_of(minutes):
    if 240 <= minutes <= 360:
        return "five_hour"
    if 9000 <= minutes <= 11000:
        return "weekly"
    if 40000 <= minutes <= 46000:
        return "monthly"
    return "unknown"


def origin_of(v):
    """Where a thread came from: cli, vscode, exec, ... or subagent:review, internal:guardian."""
    if isinstance(v, str):
        return clip(v)
    if isinstance(v, dict) and len(v) == 1:
        (k, inner), = v.items()
        if not isinstance(inner, str):
            inner = min(inner) if isinstance(inner, dict) and inner else ""
        return clip(k + ":" + inner)
    return ""


def background(origin, model):
    return origin.startswith("subagent") or origin.startswith("internal") or model == "codex-auto-review"


def scan_rollout(path):
    """First line (session_meta) and the tail: latest snapshot per limit id, latest turn context."""
    try:
        with open(path, "rb") as f:
            first = f.readline(CODEX_HEAD)
            size = os.fstat(f.fileno()).st_size
            f.seek(size - CODEX_TAIL if size > CODEX_TAIL else 0)
            data = f.read()
    except OSError:
        return None
    r = {"path": path, "origin": "", "plan": "", "pool": "", "observed": None, "harness": None, "credits": None, "windows": {}}
    try:
        row = json.loads(first)
        if isinstance(row, dict) and row.get("type") == "session_meta" and isinstance(row.get("payload"), dict):
            r["origin"] = origin_of(row["payload"].get("source"))
    except ValueError:
        pass
    for line in data.splitlines():
        if b'"rate_limits"' not in line and b'"turn_context"' not in line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if not isinstance(row, dict) or not isinstance(row.get("payload"), dict):
            continue
        p, ts = row["payload"], parse_time(row.get("timestamp"))
        if row.get("type") == "turn_context" and ts:
            mode = p.get("collaboration_mode") if isinstance(p.get("collaboration_mode"), dict) else {}
            settings = mode.get("settings") if isinstance(mode.get("settings"), dict) else {}
            h = {"model": clip(p.get("model")), "effort": clip(p.get("effort")) or clip(settings.get("reasoning_effort")),
                 "serviceTier": clip(p.get("service_tier"))}
            h = {k: v for k, v in h.items() if v}
            if h.get("model") or h.get("effort"):
                h["observedAt"] = ts
                r["harness"] = h
        elif row.get("type") == "event_msg" and p.get("type") == "token_count" and isinstance(p.get("rate_limits"), dict) and ts:
            rl = p["rate_limits"]
            r["observed"] = ts
            if clip(rl.get("plan_type")):
                r["plan"] = clip(rl["plan_type"])
            if isinstance(rl.get("credits"), dict):
                r["credits"] = credits_from(rl["credits"], ts)  # the latest turn's say, none included
            lim = codex_limit(rl.get("limit_id"), rl.get("limit_name"))
            r["pool"] = lim  # the allowance this thread's latest turn drew from
            for cw in (rl.get("primary"), rl.get("secondary")):
                if not isinstance(cw, dict):
                    continue
                minutes = cw.get("window_minutes")
                minutes = minutes if type(minutes) is int and 0 < minutes < 10**6 else 0
                if type(cw.get("resets_at")) is int:
                    resets = from_unix(cw["resets_at"])
                elif type(cw.get("resets_in_seconds")) is int and cw["resets_in_seconds"] >= 0:
                    resets = ts + dt.timedelta(seconds=cw["resets_in_seconds"])
                else:
                    resets = None
                kind = kind_of(minutes)
                w = window(kind, finite(cw.get("used_percent"), 0, 1000), resets, ts, minutes, "fixed", lim)
                key = (lim, kind, minutes)
                r["windows"][key] = with_history(w, r["windows"][key]) if key in r["windows"] else w
    if r["observed"] is None and r["harness"] is None:
        return None
    return r


def credits_from(c, ts):
    """Usage credits (bought or granted), drawn on once a plan window is used up; None without any."""
    has, unlimited = c.get("has_credits") is True, c.get("unlimited") is True
    if not has and not unlimited:
        return None
    out = {"unit": "credits", "observedAt": ts}  # Codex usage credits are credits, as in the Go reader
    if unlimited:
        out["unlimited"] = True
    bal = c.get("balance")
    try:
        bal = float(bal) if type(bal) in (int, float, str) and not isinstance(bal, bool) else None
    except ValueError:
        bal = None
    if bal is not None and math.isfinite(bal) and 0 <= bal < 1e12:
        out["balance"] = bal
    elif not unlimited:
        return None  # credits with no figure tell the user nothing they can check
    return out


def find_thread(root, thread):
    suffix, days = "-" + thread + ".jsonl", 0
    for y in dirs_desc(root):
        for m in dirs_desc(y):
            for d in dirs_desc(m):
                days += 1
                if days > 62:
                    return ""
                try:
                    for e in os.scandir(d):
                        if e.is_file(follow_symlinks=False) and ROLLOUT.fullmatch(e.name) and e.name.endswith(suffix):
                            return e.path
                except OSError:
                    pass
    return ""


def merge_codex(rs):
    """Plan and observedAt from the newest snapshot; windows newest per limit/kind/length."""
    snaps = [r for r in rs if r["observed"]]
    if not snaps:
        return None
    newest = max(snaps, key=lambda r: r["observed"])
    acct = {"source": "codex", "observedAt": newest["observed"], "windows": []}
    if newest["plan"]:
        acct["plan"] = newest["plan"]
    if newest["credits"]:
        acct["credits"] = dict(newest["credits"])
    pos = {}
    for r in [newest] + snaps:
        if r["plan"] and newest["plan"] and r["plan"] != newest["plan"]:
            continue
        for k, w in r["windows"].items():
            if k in pos:
                if w["observedAt"] > acct["windows"][pos[k]]["observedAt"]:
                    acct["windows"][pos[k]] = with_history(w, acct["windows"][pos[k]])
                elif r is not newest:  # another thread's readings of the same meter
                    acct["windows"][pos[k]] = with_history(acct["windows"][pos[k]], w)
                continue
            pos[k] = len(acct["windows"])
            acct["windows"].append(w)
    return acct


def codex_limit(limit_id, name):
    """"" for Codex's main allowance (limit id codex), "reserve" for GPT Reserve, else the limit id."""
    limit_id, name = clip(limit_id), clip(name)
    if limit_id == "base_model_inference" or name == "gpt-reserve":
        return "reserve"
    return "" if limit_id == "codex" else limit_id


def codex_harness(rs, own):
    """The thread's model and effort, and its pool: the allowance it last drew from."""
    pick = None
    for r in rs:
        h = r["harness"]
        if not h:
            continue
        if r["path"] == own:
            pick = r
            break
        if background(r["origin"], h.get("model", "")):
            continue
        if pick is None or h["observedAt"] > pick["harness"]["observedAt"]:
            pick = r
    if pick is None:
        return None, ""
    h = dict(pick["harness"])
    h["attribution"] = "current-thread" if pick["path"] == own else "recent-thread"
    if pick["origin"]:
        h["origin"] = pick["origin"]
    return h, pick["pool"]


def read_codex(home, thread=""):
    """Account windows merged across recent rollouts (every thread reports the same meters);
    model and effort from one thread: the named one when found, else the newest interactive
    thread, marked recent-thread. Background threads never supply them."""
    st = {"source": "codex"}
    root = os.path.join(home, "sessions")
    files = newest_rollouts(root, CODEX_FILES)
    own = ""
    thread = clip(thread or "")
    if thread:
        own = find_thread(root, thread)
        if own and own not in files:
            files.insert(0, own)
    if not files:
        st.update(status="missing", reason="no Codex session logs found")
        return [], st
    rs = [r for r in (scan_rollout(f) for f in files) if r]
    acct = merge_codex(rs)
    if acct is None:
        st.update(status="empty", reason="recent Codex sessions carry no rate-limit snapshot (API key login or no turn yet)")
        return [], st
    h, pool = codex_harness(rs, own)
    if h:
        acct["harness"] = h
    if pool:
        acct["pool"] = pool
    st["status"] = "ok"
    return [acct], st


# ---- user-maintained local.json

def read_local(path, now):
    st = {"source": "user"}
    raw, status = read_bounded(path, 128 << 10)
    if status:
        st["status"] = status
        return [], st
    try:
        d = json.loads(raw)
    except ValueError:
        st["status"] = "invalid"
        return [], st
    if not isinstance(d, dict) or type(d.get("schemaVersion")) is not int or d["schemaVersion"] != 1:
        st["status"] = "unsupported_schema" if isinstance(d, dict) else "invalid"
        return [], st
    accounts, order = {}, []

    def acct(pid):
        if pid not in accounts:
            accounts[pid] = {"source": "user", "plan": pid, "observedAt": None, "windows": [], "cards": []}
            order.append(pid)
        return accounts[pid]

    rows = {k: d.get(k, []) for k in ("plans", "resetCards", "windows")}
    if any(not isinstance(v, list) or len(v) > 100 for v in rows.values()):
        st["status"] = "invalid"
        return [], st
    for key, items in rows.items():
        for r in items:
            if not isinstance(r, dict) or not isinstance(r.get("planId"), str) or not IDENT.fullmatch(r["planId"]):
                st["status"] = "invalid"
                return [], st
    for r in rows["plans"]:
        acct(r["planId"])
    for r in rows["resetCards"]:
        c = r.get("count")
        acct(r["planId"])["cards"].append({
            "kind": r.get("kind") if r.get("kind") in ("five_hour", "weekly") else "unknown",
            "count": c if type(c) is int and 0 <= c <= 100000 else None,
            "expiresAt": parse_time(r.get("expiresAt")),
        })
    for r in rows["windows"]:
        rem = finite(r.get("remainingPercent"), 0, 100)
        observed = parse_time(r.get("observedAt"))
        used = 100 - rem if rem is not None else None
        if observed is None or observed > now:
            used, observed = None, None
        kind = r.get("kind") if r.get("kind") in ("five_hour", "weekly", "monthly") else "unknown"
        mode = r.get("resetMode") if r.get("resetMode") in ("fixed", "rolling") else "unknown"
        a = acct(r["planId"])
        a["windows"].append(window(kind, used, parse_time(r.get("resetAt")), observed, 0, mode))
        if observed and (a["observedAt"] is None or observed > a["observedAt"]):
            a["observedAt"] = observed
    st["status"] = "ok"
    out = []
    for pid in order:
        a = accounts[pid]
        if not a["cards"]:
            del a["cards"]
        out.append(a)
    return out, st


# ---- evaluation (same rules as the Go client)

def eval_window(w, now):
    observed = w.get("observedAt")
    recent = w.pop("_recent", [])
    disputed, from_session = w.pop("_disputed", False), w.pop("_from_session", False)
    w["remainingPercent"] = w["resetsInMinutes"] = w["elapsedPercent"] = w["projectedPercent"] = None
    w["ageMinutes"] = int(max(0, (now - observed).total_seconds() / 60)) if observed else None
    if observed and (now - observed).total_seconds() / 60 > STALE_AFTER:
        w["stale"] = True
    w["recentPercentPerHour"] = w["runsOutInMinutes"] = None
    if not w.get("windowMinutes"):
        if DEFAULT_MINUTES.get(w["kind"]):
            w["windowMinutes"] = DEFAULT_MINUTES[w["kind"]]
    w["pace"] = "unknown"
    w.pop("unknownReason", None)
    if w.get("resetsAt") and w["resetsAt"] <= now:
        w["usedPercent"] = None
        w.pop("usedUsd", None)
        w["pace"], w["unknownReason"] = "reset_passed", "reset_passed"
        return
    used = w.get("usedPercent")
    if used is None:
        return
    w["remainingPercent"] = round1(max(0, 100 - used))
    left = None
    if w.get("resetsAt"):
        secs = (w["resetsAt"] - now).total_seconds()
        left = math.ceil(secs / 60)
        w["resetsInMinutes"] = left
    if used >= 100:
        w["pace"] = "exhausted"
        return
    if not w.get("resetsAt") or not w.get("windowMinutes") or w.get("resetMode") == "rolling":
        if used >= 90:
            w["pace"] = "tight"
        return
    length = float(w["windowMinutes"])
    elapsed = max(0.0, min(1.0, 1 - left / length))
    w["elapsedPercent"] = round1(elapsed * 100)
    if elapsed > 0 and (elapsed >= 0.1 or used >= 50):
        w["projectedPercent"] = round1(used / elapsed)
    proj = w["projectedPercent"]
    recent_rate(w, recent, now, used, left)
    out = w["runsOutInMinutes"]
    # One measure: allowance left against time left in the window. Tight needs the window underway
    # (a fifth gone or half used), or a recent burst that runs it out within three hours, before the
    # reset, whatever the average. A burst that runs it out later never makes it surplus. A nearly
    # full window is not tight while less of it remains to wait (8% left, 6% of the week to go).
    rem, time_left = 100 - used, left / length * 100
    if (rem < time_left - PACE_MARGIN and (elapsed >= 0.2 or used >= 50)) or (out is not None and out <= RUNS_OUT_TIGHT) or (rem < 10 and rem < time_left):
        w["pace"] = "tight"
    elif out is None and not (from_session and (disputed or w.get("stale"))) and rem >= time_left + PACE_MARGIN and rem >= 5:
        w["pace"] = "surplus"
    else:
        w["pace"] = "on_track"


def headroom(ws):
    """Exhausted decides; else the longest window with a known pace decides, in both directions.
    A tight shorter window under a relaxed longer one is a short wait, never conserve."""
    ordered = sorted(ws, key=lambda w: -(w.get("windowMinutes") or 0))
    for w in ordered:
        if w["pace"] == "exhausted":
            return "exhausted", w["kind"]
    for w in ordered:
        verdict = {"tight": "conserve", "surplus": "spend", "on_track": "normal"}.get(w["pace"])
        if verdict:
            return verdict, w["kind"]
    return "unknown", ""


def evaluate(a, now):
    obs = a.get("observedAt")
    a["stale"] = bool(obs) and (now - obs).total_seconds() / 60 > STALE_AFTER
    for w in a["windows"]:
        eval_window(w, now)
    # Headroom is the pool's: the allowance the session draws from (Codex keeps GPT Reserve apart).
    pool = [w for w in a["windows"] if w.get("limit", "") == a.get("pool", "")] or a["windows"]
    a["headroom"], deciding = headroom(pool)
    if deciding:
        a["deciding"] = deciding
    if a.get("credits"):
        a["credits"]["ageMinutes"] = int(max(0, (now - a["credits"]["observedAt"]).total_seconds() / 60))


def ordered_account(a):
    keys = ["source", "plan", "observedAt", "stale", "harness", "windows", "cards", "subscription", "credits", "headroom", "deciding", "pool"]
    out = {k: a[k] for k in keys if k in a and not (k in ("plan", "deciding", "pool") and not a[k]) and not (k == "harness" and not a[k])}
    if out.get("observedAt") is None:
        out["observedAt"] = dt.datetime(1, 1, 1, tzinfo=dt.timezone.utc)
    return out


def jsonable(v):
    if isinstance(v, dt.datetime):
        return "0001-01-01T00:00:00Z" if v.year == 1 else iso(v)
    if isinstance(v, dict):
        return {k: jsonable(x) for k, x in v.items()}
    if isinstance(v, list):
        return [jsonable(x) for x in v]
    return v


def default_cache(env=None, home=None):
    env = os.environ if env is None else env
    if env.get("MODELPLAN_CACHE"):
        return env["MODELPLAN_CACHE"]
    home = Path.home() if home is None else Path(home)
    if sys.platform == "darwin":
        return str(home / "Library" / "Caches" / "modelplan")
    if os.name == "nt":
        return os.path.join(env.get("LOCALAPPDATA", str(home)), "modelplan")
    return os.path.join(env.get("XDG_CACHE_HOME") or str(home / ".cache"), "modelplan")


# ---- consent (PRIV-04)
#
# The CLI is the consent authority: it applies the user's reader choices, refusals, Forget and the
# MODELPLAN_READERS / MODELPLAN_HISTORY switches. This fallback cannot evaluate those decisions, so it
# reads harness files only when there is nothing to evaluate: no consent store exists in the profile
# whose files it reads (nothing was ever granted or refused there) and no switch turns reading off.
# Otherwise it fails closed and reads only the user's own local.json.
#
# One profile: the consent store, the Claude Code snapshot cache and local.json all come from the same
# profile, resolved as the CLI's profile package does (MODELPLAN_PROFILE_ROOT wins; a relative root or a
# root holding a symbolic link is unusable and closes everything).
#
# One fence: the decision and every harness read happen under a shared lock on the consent store's own
# lock file (consent.json.lock), the lock every ModelPlan consent writer holds exclusively while it
# commits. A first refusal therefore either lands before the check (and is seen) or waits until the
# reads are done; it can never land between the check and a read.

def profile_linked(root):
    """profile.linked: a symbolic link anywhere below root, or any unreadable entry, makes it unusable.
    A root that does not exist yet is usable (the CLI creates it)."""
    try:
        st = os.lstat(root)
    except FileNotFoundError:
        return False
    except OSError:
        return True
    if not stat.S_ISDIR(st.st_mode):
        return False
    stack = [root]
    while stack:
        try:
            with os.scandir(stack.pop()) as it:
                for e in it:
                    if e.is_symlink():
                        return True
                    if e.is_dir(follow_symlinks=False):
                        stack.append(e.path)
        except OSError:
            return True
    return False


def profile_dirs(env=None, home=None):
    """(config dir, cache dir) as the CLI resolves them (profile.ConfigDir / CacheDir); (None, None) when
    MODELPLAN_PROFILE_ROOT is set but unusable."""
    env = os.environ if env is None else env
    home = str(Path.home()) if home is None else home
    if "MODELPLAN_PROFILE_ROOT" in env:
        root = env["MODELPLAN_PROFILE_ROOT"]
        if not root or not os.path.isabs(root):
            return None, None
        root = os.path.normpath(root)
        if profile_linked(root):
            return None, None
        return os.path.join(root, "engine", "config"), os.path.join(root, "engine", "cache")
    return os.path.join(home, ".config", "modelplan"), default_cache(env, home)


def switches_gate(env):
    if env.get("MODELPLAN_READERS", "").strip().lower() not in ("", "automatic", "passive"):
        return "readers_off"
    if env.get("MODELPLAN_HISTORY", "") == "off":
        return "history_off"
    return ""


def store_gate(config):
    """"" when the profile has no consent store, else why the fallback must not read."""
    try:
        os.lstat(os.path.join(config, "consent.json"))
    except FileNotFoundError:
        return ""
    except OSError:
        return "consent_unavailable"
    return "consent_store_present"


def consent_gate(env=None, home=None):
    """"" when this fallback may read harness files, else a fixed reason it must not. Unfenced: main
    reads only inside harness_fence, which repeats this decision under the consent lock."""
    env = os.environ if env is None else env
    gate = switches_gate(env)
    if gate:
        return gate
    config, _ = profile_dirs(env, home)
    if config is None:
        return "profile_unusable"
    return store_gate(config)


LOCK_WAIT = 2.0  # seconds, as long as a consent writer waits for the lock


class harness_fence:
    """with harness_fence(config, env) as gate: the gate, decided and kept under a shared lock on
    <config>/consent.json.lock until the block ends. No lock (an unusable profile, no fcntl, a writer
    holding it past LOCK_WAIT) closes the gate."""

    def __init__(self, config, env=None):
        self.config, self.env, self.fd = config, os.environ if env is None else env, None

    def __enter__(self):
        gate = switches_gate(self.env)
        if gate:
            return gate
        if self.config is None:
            return "profile_unusable"
        try:
            import fcntl
            import time
        except ImportError:
            return "consent_unavailable"
        try:
            # The CLI keeps this lock file in place for good (lock_unix.go); creating it is what any
            # ModelPlan process does before it takes the lock.
            os.makedirs(self.config, 0o700, exist_ok=True)
            self.fd = os.open(os.path.join(self.config, "consent.json.lock"), os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
        except OSError:
            return "consent_unavailable"
        deadline = time.monotonic() + LOCK_WAIT
        while True:
            try:
                fcntl.flock(self.fd, fcntl.LOCK_SH | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    return "consent_busy"
                time.sleep(0.02)
            except OSError:
                return "consent_unavailable"
        return store_gate(self.config)

    def __exit__(self, *exc):
        if self.fd is not None:
            os.close(self.fd)  # closing the descriptor releases the lock
            self.fd = None
        return False


GATE_REASONS = {
    "readers_off": "MODELPLAN_READERS turns local readers off",
    "history_off": "MODELPLAN_HISTORY turns local history off",
    "profile_unusable": "MODELPLAN_PROFILE_ROOT is not an absolute path or holds a symbolic link",
    "consent_unavailable": "ModelPlan's consent store cannot be checked",
    "consent_busy": "ModelPlan is saving reader choices; try again",
    "consent_store_present": "ModelPlan reader choices exist; only the modelplan CLI applies them (install or repair it)",
}


def withheld(source, gate):
    return [], {"source": source, "status": "consent_required", "reason": GATE_REASONS.get(gate, gate)}


def report(cache, codex_home, local_file, now, codex_thread="", claude_session="", gate=""):
    accounts, sources = [], []
    readings = (withheld("claude-code", gate), withheld("codex", gate)) if gate else (
        read_claude_code(cache, claude_session, now), read_codex(codex_home, codex_thread))
    local = read_local(local_file, now) if local_file else ([], {"source": "user", "status": "profile_unusable"})
    for found, st in (*readings, local):
        accounts += found
        sources.append(st)
    for a in accounts:
        evaluate(a, now)
    return jsonable({"schemaVersion": 1, "evaluatedAt": now, "accounts": [ordered_account(a) for a in accounts],
                     "sources": sources, "note": NOTE})


def legacy_main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--now", help="evaluate at this ISO time (testing)")
    ap.add_argument("--cache", help="ModelPlan cache folder (default: the profile's, as the CLI resolves it)")
    ap.add_argument("--codex-home", default=os.environ.get("CODEX_HOME") or str(Path.home() / ".codex"))
    ap.add_argument("--local", help="local.json (default: the profile's config folder)")
    args = ap.parse_args(argv)
    # The consent store, the snapshot cache and local.json come from one profile. Under
    # MODELPLAN_PROFILE_ROOT the profile's own folders win, as in the CLI; another folder is refused.
    config, cache = profile_dirs()
    if "MODELPLAN_PROFILE_ROOT" in os.environ and (args.cache or args.local):
        ap.error("--cache and --local are not accepted with MODELPLAN_PROFILE_ROOT (the profile's own folders are used)")
    cache = args.cache or cache
    local = args.local or (os.path.join(config, "local.json") if config else "")
    now = parse_time(args.now) if args.now else dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
    if now is None:
        ap.error("--now must be an ISO time with a timezone")
    # Codex sets CODEX_THREAD_ID and Claude Code CLAUDE_CODE_SESSION_ID for the commands a thread
    # runs: read that thread's own model and effort.
    thread, session = os.environ.get("CODEX_THREAD_ID", ""), os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    with harness_fence(config) as gate:
        out = report(cache or "", args.codex_home, local, now, thread, session, gate)
    json.dump(out, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")


def find_cli(pin):
    """Mirror the plugin's pinned copy, search order and minimum version."""
    import subprocess
    home = Path.home()
    cache = home / ".cache" / "modelplan-cli"
    pinned = cache / pin / "modelplan"
    if os.name != "nt" and pinned.is_file() and os.access(pinned, os.X_OK):
        return pinned
    exe = "modelplan.exe" if os.name == "nt" else "modelplan"
    search = (os.environ.get("PATH") or os.environ.get("Path") or "").split(os.pathsep)
    search.extend([os.environ.get("MODELPLAN_BIN") or home / ".local" / "bin",
                   cache, "/opt/homebrew/bin", "/usr/local/bin"])
    minimum = tuple(map(int, pin.split(".")))
    first = None
    for directory in filter(None, search):
        candidate = Path(directory) / exe
        if not candidate.is_file() or not os.access(candidate, os.X_OK):
            continue
        if first is None:
            first = candidate
        try:
            result = subprocess.run([candidate, "version"], capture_output=True, text=True,
                                    timeout=3, check=True)
            version = re.search(r"\d+\.\d+\.\d+", result.stdout)
            if version and tuple(map(int, version.group().split("."))) >= minimum:
                return candidate
        except (OSError, ValueError, subprocess.SubprocessError):
            continue
    return first


def main(argv=None):
    """Read the engine's agent summary, with no independent reader fallback."""
    import subprocess
    ap = argparse.ArgumentParser(description=main.__doc__)
    ap.parse_args(argv)
    unavailable = {"schemaVersion": 1, "status": "unavailable", "reason": "engine_unavailable", "rows": []}
    # Use the installed CLI or the plugin's pinned copy, without installing anything.
    pin = json.loads((Path(__file__).resolve().parent.parent / "cli-pin.json").read_text())["version"]
    cli = find_cli(pin)
    out = unavailable
    if cli:
        try:
            result = subprocess.run([cli, "agent-quota", "--json"], capture_output=True, text=True, timeout=8, check=True)
            report = json.loads(result.stdout)
            if report.get("schemaVersion") == 1 and report.get("status") in ("ok", "unavailable") and isinstance(report.get("rows"), list):
                out = report
        except (OSError, ValueError, AttributeError, subprocess.SubprocessError):
            pass
    print(json.dumps(out, ensure_ascii=False))


if __name__ == "__main__":
    main()
