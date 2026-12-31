# SPDX-License-Identifier: MIT
"""Realistic seed parts for the dogfood walk (walkthrough/dogfood.json, WALKTHROUGH.md "Dogfood seed").

Pure builders (tested in tests/test_walkthrough.py) plus the file writes walkthrough.py calls. Everything here is
invented data written through the files the bundled CLI already reads; nothing reaches a provider.
"""
import datetime
import gzip
import hashlib
import json
import re
import uuid
from pathlib import Path

TIME_RE = re.compile(r"^@now(?:([+-])(\d+)([mhd]))?$")
UNITS = {"m": 60, "h": 3600, "d": 86400}


def stamp(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def at(now, spec):
    """'@now', '@now-90m', '@now+3d' -> an RFC 3339 stamp relative to now; anything else is returned unchanged."""
    m = TIME_RE.match(spec) if isinstance(spec, str) else None
    if not m:
        return spec
    seconds = 0 if not m.group(1) else int(m.group(2)) * UNITS[m.group(3)] * (1 if m.group(1) == "+" else -1)
    return stamp(now + datetime.timedelta(seconds=seconds))


def resolve_times(value, now):
    """Every '@now...' string inside a JSON value becomes a stamp, so seed files stay valid whenever the walk runs."""
    if isinstance(value, dict):
        return {k: resolve_times(v, now) for k, v in value.items()}
    if isinstance(value, list):
        return [resolve_times(v, now) for v in value]
    return at(now, value)


def declared_windows(plan, now, observed):
    """local.json windows of one declared plan: the old one-window form or a 'windows' list."""
    windows = plan.get("windows") or [{"kind": "five_hour", "remainingPercent": plan["remainingPercent"],
                                       "resetMinutes": plan["resetMinutes"]}]
    return [{"planId": plan["planId"], "kind": w["kind"], "remainingPercent": w["remainingPercent"],
             "resetMode": w.get("resetMode", "rolling"), "observedAt": observed,
             "resetAt": stamp(now + datetime.timedelta(minutes=w["resetMinutes"]))} for w in windows]


def declared_reset_cards(plans, now):
    return [{"planId": p["planId"], "kind": c["kind"], "count": c["count"],
             "expiresAt": stamp(now + datetime.timedelta(minutes=c["expiresMinutes"]))}
            for p in plans for c in p.get("resetCards", [])]


def codex_extras(codex, now, observed):
    """Banked resets (credits) and usage credits (points) on the Codex reading (codexaccount.go accountSnap)."""
    extra = {}
    credits = codex.get("credits")
    if credits:
        expiry = stamp(now + datetime.timedelta(minutes=credits["expiresMinutes"]))
        ids = [hashlib.sha256(("dogfood-credit-%d" % n).encode()).hexdigest() for n in range(credits["count"])]
        extra["credits"] = {"count": credits["count"], "expiries": [expiry] * credits["count"], "identityObserved": True,
                            "identityComplete": True, "items": [{"id": i, "expiresAt": expiry} for i in ids]}
    if "usageCredits" in codex:
        extra["usageCredits"] = {"balance": codex["usageCredits"], "observedAt": observed}
        extra["usageRead"] = True
    return extra


TURN_SECONDS = 40   # one turn every 40 s; each turn's last event (task_complete) is 30 s after its start
TURN_LAST = 31      # seconds from a turn's start (start + 1 s) to its task_complete


def rollout_seconds(session):
    """Seconds from a rollout's first line (session_meta) to its last one (the last turn's task_complete)."""
    return TURN_SECONDS * (max(1, session.get("turns", 1)) - 1) + TURN_LAST


def rollout_lines(session, start):
    """One Codex rollout: session_meta (cwd), then per turn task_started, turn_context, token_count, task_complete.
    The last line is at start + rollout_seconds(session)."""
    def line(moment, kind, payload):
        # The Codex timing reader recognizes the compact header that Codex writes.
        return json.dumps({"timestamp": moment.strftime("%Y-%m-%dT%H:%M:%S.000Z"), "type": kind, "payload": payload},
                          separators=(",", ":"))
    out = [line(start, "session_meta", {"cwd": session["cwd"], "id": session_id(session, start)})]
    total = {"input_tokens": 0, "cached_input_tokens": 0, "output_tokens": 0, "reasoning_output_tokens": 0}
    turns = max(1, session.get("turns", 1))
    for n in range(turns):
        t = start + datetime.timedelta(seconds=TURN_SECONDS * n + 1)
        last = {"input_tokens": session.get("inputTokens", 0) // turns, "cached_input_tokens": session.get("cachedTokens", 0) // turns,
                "output_tokens": session.get("outputTokens", 0) // turns, "reasoning_output_tokens": 0}
        for k in total:
            total[k] += last[k]
        context = {"model": session["model"], "effort": session.get("effort", "medium"), "cwd": session["cwd"]}
        if session.get("fast"):
            context["service_tier"] = "fast"
        out += [line(t, "event_msg", {"type": "task_started"}), line(t, "turn_context", context),
                line(t + datetime.timedelta(seconds=20), "event_msg", {"type": "token_count", "info": {"last_token_usage": last, "total_token_usage": dict(total)}}),
                line(t + datetime.timedelta(seconds=30), "event_msg", {"type": "task_complete", "duration_ms": 30000})]
    return out


def history_sessions(history, now):
    """A deterministic 30-day history: per day one session per listed model, tokens following a weekly rhythm."""
    sessions = []
    for day in range(1, history.get("days", 30)):
        weight = (3, 1, 0, 2, 5, 4, 6)[day % 7]
        if weight == 0:
            continue
        for i, model in enumerate(history["models"]):
            sessions.append({"model": model["model"], "effort": model.get("effort", "medium"), "cwd": history["cwds"][(day + i) % len(history["cwds"])],
                             "turns": 2, "inputTokens": model["inputTokens"] * weight, "cachedTokens": model["inputTokens"] * weight // 2,
                             "outputTokens": model["outputTokens"] * weight, "start": now - datetime.timedelta(days=day, hours=i + 1)})
    return sessions


def session_id(session, start):
    """A seed session keeps one id whenever it is (re)written (its index in the seed), so a refresh replaces its rollout;
    a history session is identified by its start."""
    if session.get("id"):
        return session["id"]
    if "seedIndex" in session:
        key = "seed|%d|%s|%s" % (session["seedIndex"], session["cwd"], session["model"])
    else:
        key = "%s|%s|%s" % (session["cwd"], session["model"], start.isoformat())
    return str(uuid.uuid5(uuid.NAMESPACE_URL, key))


def rollout_path(home, session, start):
    sid = session_id(session, start)
    return Path(home) / ".codex/sessions" / start.strftime("%Y/%m/%d") / ("rollout-%s-%s.jsonl" % (start.strftime("%Y-%m-%dT%H-%M-%S"), sid))


def seed_session_start(session, now):
    """A seed session's last activity is minutesAgo before now (never after now): its start is that minus its turns.
    A session with startedMinutesAgo is anchored by its first event instead.
    A session with localDay (0 is the launch day) and localHour sits on that local calendar day instead, because the
    engine groups history by local days; an hour of today that has not come yet becomes now.
    A relative session marked sameDay never starts before today's local midnight."""
    local = now.astimezone()
    midnight = datetime.datetime.combine(local.date(), datetime.time()).astimezone()
    if "localDay" in session:
        day = local.date() + datetime.timedelta(days=session["localDay"])
        begin = datetime.datetime.combine(day, datetime.time(session["localHour"])).astimezone()
        latest = now - datetime.timedelta(seconds=rollout_seconds(session))
        return min(begin, max(latest, midnight)).astimezone(datetime.timezone.utc)
    if "startedMinutesAgo" in session:
        start = now - datetime.timedelta(minutes=session["startedMinutesAgo"])
    else:
        start = now - datetime.timedelta(minutes=session.get("minutesAgo", 2), seconds=rollout_seconds(session))
    return max(start, midnight.astimezone(datetime.timezone.utc)) if session.get("sameDay") else start


def write_sessions(home, seed, now, live_only=False):
    """Writes the seed's sessions and, unless live_only, its history. A seed session's last line is minutesAgo before
    now, so a live one (minutesAgo of a few minutes) is inside the live strip's 5-minute window and never in the future.
    Rewriting a seed session (the d-freshen refresh) removes its earlier rollout, so each one is on disk exactly once."""
    written = []
    sessions = [dict(s, seedIndex=i, start=seed_session_start(s, now)) for i, s in enumerate(seed.get("sessions", []))]
    if live_only:
        sessions = [s for s in sessions if s.get("live")]
    elif seed.get("history"):
        sessions += history_sessions(seed["history"], now)
    root = Path(home) / ".codex/sessions"
    for s in sessions:
        if s["cwd"] == "~" or s["cwd"].startswith("~/"):   # a cwd under the walk's HOME (the home dir itself, scratch chats)
            s = dict(s, cwd=str(home) + s["cwd"][1:])
        path = rollout_path(home, s, s["start"])
        if "seedIndex" in s and root.is_dir():
            for old in root.glob("*/*/*/rollout-*-%s.jsonl" % session_id(s, s["start"])):
                if old != path:
                    old.unlink()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("\n".join(rollout_lines(s, s["start"])) + "\n", encoding="utf-8")
        written.append(path)
    return written


def freshened_seed(seed):
    # Every session stays in the list, in order: a session's id comes from its index, so the rewrite replaces its rollout.
    return dict(seed, history=None, sessions=[dict(s, turns=1, minutesAgo=s.get("minutesAgo", 2) / 3) if s.get("live") else s for s in seed.get("sessions", [])])


def freshen_ready_after(seed):
    """Seconds after recording starts before every freshened turn can have finished."""
    live = (s for s in freshened_seed(seed)["sessions"] if s.get("live"))
    return max((s["minutesAgo"] * 60 + rollout_seconds(s) for s in live), default=0) + 5


def freshen_sessions(home, seed, now):
    """The d-freshen rewrite: the seed's live sessions as one short recent turn each."""
    return write_sessions(home, freshened_seed(seed), now, live_only=True)


def freshen_codex_reading(home, now):
    """The seeded Codex reading as one read at `now`: only its observation times move, every value and reset stays.

    The engine reads Codex itself five minutes after observedAt. The runner has no codex command, so that read fails and
    rightly ends the reading's reminders (#4347). A reading the engine already replaced is an error, not repaired here."""
    path = Path(home) / "Library/Caches/modelplan/observed/codex-account.json"
    reading = json.loads(path.read_text(encoding="utf-8"))
    if reading["status"] != "ok":
        raise ValueError("the engine's own Codex read failed before the refresh")
    observed = stamp(now)
    for part in (reading, *reading["windows"], *filter(None, [reading.get("usageCredits")])):
        part["observedAt"] = observed
    # The running engine watches the directory, not the file (watchedStamps in shared_backend.go), so the file must be
    # replaced: an in-place write would go unseen until something else changes there.
    fresh = path.with_name(".codex-account.walkthrough")
    fresh.write_text(json.dumps(reading), encoding="utf-8")
    fresh.replace(path)
    return observed


def write_files(home, files, now):
    """Plain files of the seed (Claude settings, a fake kiro-cli, reader state), relative to HOME, never outside it."""
    root = Path(home).resolve()
    for f in files:
        path = (root / f["path"]).resolve()
        if root not in path.parents:
            raise ValueError("seed file outside HOME: %s" % f["path"])
        path.parent.mkdir(parents=True, exist_ok=True)
        body = json.dumps(resolve_times(f["json"], now)) if "json" in f else f["text"]
        path.write_text(body, encoding="utf-8")
        if "mode" in f:
            path.chmod(int(f["mode"], 8))


def identity(manifest):
    """publicationId of a manifest (sync.go manifestIdentity): the fixed core order, raw subobjects compacted."""
    core = "{%s}" % ",".join('"%s":%s' % (k, json.dumps(manifest[k], separators=(",", ":"), ensure_ascii=False))
                             for k in ("schemaVersion", "comparisonVersion", "methods", "components"))
    return hashlib.sha256(core.encode("utf-8")).hexdigest()[:24]


def decode_object(raw):
    if raw.startswith(b"MPGZ1\x00"):
        return gzip.decompress(raw[10:])
    return raw


def pack_value(value, shapes):
    """A plain JSON value as a record-table node: each object is {"o": [shape index, values...]} with a new shape."""
    if isinstance(value, dict):
        shapes.append(list(value))
        shape = len(shapes) - 1
        return {"o": [shape] + [pack_value(v, shapes) for v in value.values()]}
    if isinstance(value, list):
        return [pack_value(v, shapes) for v in value]
    return value


def append_packed_resets(table, events):
    """Appends events to data.resets of a schemaVersion 2 client, whose data is a record table (record_table.go). The
    table holds exactly its own five keys, so the events go into the packed tree."""
    if table["format"] != "record-table-v1":
        raise ValueError("unknown record table: %s" % table["format"])

    def resolve(node):
        while isinstance(node, dict) and "r" in node:
            node = table["records"][node["r"]]
        return node

    root = resolve(table["data"])["o"]
    slot = table["shapes"][root[0]].index("resets") + 1
    root[slot] = resolve(root[slot]) + [pack_value(e, table["shapes"]) for e in events]


def add_reset_events(cache, events, now):
    """Adds announced/confirmed reset news to the synced public data (the client object's data.resets, plain or packed),
    re-addressing the object, manifest and state the way the CLI verifies them. Checks the unmodified manifest's identity
    first and changes nothing when this code does not reproduce it. Returns a detail dict for the manifest."""
    cache = Path(cache)
    try:
        state = json.loads((cache / "state.json").read_text(encoding="utf-8"))
        old_id = state["publicationId"]
        manifest = json.loads((cache / "releases" / old_id / "manifest.json").read_text(encoding="utf-8"))
        if identity(manifest) != old_id:
            return {"patched": False, "why": "manifest identity not reproduced"}
        client_ref = manifest["components"]["client"]
        body = decode_object((cache / "objects" / (client_ref["hash"] + ".json")).read_bytes())
        if hashlib.sha256(body).hexdigest() != client_ref["hash"]:
            return {"patched": False, "why": "client object hash mismatch"}
        client = json.loads(body)
        added = resolve_times(events, now)
        if client.get("schemaVersion") == 2:
            append_packed_resets(client["data"], added)
        else:
            client["data"]["resets"] = list(client["data"].get("resets") or []) + added
        new_body = json.dumps(client, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        new_hash = hashlib.sha256(new_body).hexdigest()
        (cache / "objects" / (new_hash + ".json")).write_bytes(new_body)
        client_ref["hash"], client_ref["bytes"] = new_hash, len(new_body)
        new_id = identity(manifest)
        manifest["publicationId"] = new_id
        manifest_bytes = json.dumps(manifest, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        (cache / "releases" / new_id).mkdir(parents=True, exist_ok=True)
        (cache / "releases" / new_id / "manifest.json").write_bytes(manifest_bytes)
        state.update(publicationId=new_id, manifestHash=hashlib.sha256(manifest_bytes).hexdigest(), componentHash=new_hash,
                     component="client", nextCheckAt=stamp(now + datetime.timedelta(hours=24)))
        tmp = cache / "state.json.dogfood"
        tmp.write_text(json.dumps(state, indent=2), encoding="utf-8")
        tmp.replace(cache / "state.json")
        return {"patched": True, "events": len(events), "publicationId": new_id}
    except (OSError, ValueError, KeyError, TypeError, IndexError) as error:
        return {"patched": False, "why": "%s: %s" % (type(error).__name__, error)}


def targets_for(seed, language):
    """Target replacements of the seed for this language (step labels differ in zh-Hans and with realistic names)."""
    return dict(seed.get("walk", {}).get("targets", {}).get(language, {}))


def retarget(value, mapping):
    if not mapping:
        return value
    if isinstance(value, dict):
        return {k: retarget(v, mapping) for k, v in value.items()}
    if isinstance(value, list):
        return [retarget(v, mapping) for v in value]
    if isinstance(value, str) and value.startswith("window-of:") and value not in mapping:
        return "window-of:" + retarget(value.removeprefix("window-of:"), mapping)
    return mapping.get(value, value) if isinstance(value, str) else value


def profile_actions(actions, profile):
    """An action with 'profiles' runs only for those profiles. The default profile is synthetic."""
    return [dict(a, then=profile_actions(a["then"], profile)) if "then" in a else a
            for a in actions if profile in a.get("profiles", (profile,))]


def select_steps(steps, seed, language):
    """The steps a seed walks: a seed with walk.only walks those ids (in steps.json order), the others every step
    without a 'profiles' list; a step with 'profiles' runs only for a seed whose walk.profile is listed. Actions are
    filtered the same way (profile_actions)."""
    walk = seed.get("walk", {})
    profile, only = walk.get("profile"), walk.get("only")
    chosen = [dict(s, actions=profile_actions(s.get("actions", []), profile or "synthetic")) if s.get("actions") else s
              for s in steps if (s["id"] in only if only else not s.get("profiles"))
              and (not s.get("profiles") or profile in s["profiles"])]
    return retarget(chosen, targets_for(seed, language))
