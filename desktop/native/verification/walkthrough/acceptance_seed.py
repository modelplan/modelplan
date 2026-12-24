# SPDX-License-Identifier: MIT
"""Adapt the shared acceptance scenario to the packaged walk's synthetic HOME."""


def load_scenario(seed, name):
    case = seed["cases"][name]
    accounts = seed["accounts"][:case["accountCount"]]
    five, week, extra = (seed["windows"][key] for key in ("five", "week", "extra"))

    def window(spec, remaining, kind):
        return {"kind": kind, "windowMinutes": spec["minutes"], "remainingPercent": remaining,
                "resetMinutes": spec["resetMinutes"], "resetMode": "fixed"}

    native = {
        "schemaVersion": seed["schemaVersion"], "declared": [],
        "walk": {"profile": "acceptance-" + name, "skipFreshProfile": True,
                 "readingsExpected": bool(accounts) and not case.get("pending", False)},
        "readersOff": case.get("readersOff", False),
    }
    if case.get("pending"):
        native["files"] = [{"path": ".codex/config.toml", "text": ""},
                           {"path": ".claude/settings.json", "json": {}},
                           {"path": ".cursor/cli-config.json", "json": {}}]
        return native
    if not accounts:
        return native

    codex, *declared = accounts
    native["codex"] = {
        "plan": "plus", "subscriptionRef": codex["ref"],
        "observedSecondsAgo": case.get("observedMinutesAgo", seed["quotaObservedMinutesAgo"]) * 60,
        "windows": [
            window(dict(five, resetMinutes=case.get("resetMinutes", five["resetMinutes"])),
                   case.get("remaining", codex["remaining"]), "five_hour"),
            window(week, case.get("weeklyRemaining", codex["remaining"]), "weekly"),
            dict(window(extra, extra["remaining"], "unknown"), limit="models", modelIds=["model-a"]),
        ],
    }
    if case.get("overageAllowed"):
        native["codex"]["windows"][0]["overageAllowed"] = True
    if case.get("runsOutMinutes") and native["codex"]["windows"][0]["resetMinutes"] is not None:
        # Solve the CLI's cycle-average equation for the observation age. The current
        # percent and reset stay fixed, and the forecast arrives at the shared target.
        reading = native["codex"]["windows"][0]
        remaining = reading["remainingPercent"]
        elapsed_at_launch = reading["windowMinutes"] - reading["resetMinutes"]
        observed_minutes_ago = (remaining * elapsed_at_launch - (100 - remaining) * case["runsOutMinutes"]) / 100
        native["codex"]["observedSecondsAgo"] = round(observed_minutes_ago * 60)
    if "resetCredits" in case:
        native["codex"]["credits"] = case["resetCredits"]
    if case.get("notice"):
        native["codex"]["windows"] = native["codex"]["windows"][1:2]
        notice = seed["notice"]
        native["resetEvents"] = [{
            "id": notice["id"], "provider": notice["provider"].lower(), "eventType": "reset_credit_issued",
            "status": "upstream-announced", "publishedAt": notice["publishedAt"],
            "schedule": notice["schedule"],
        }]
    for account in declared:
        remaining = case.get("geminiRemaining", account["remaining"]) if account.get("payAsYouGo") else account["remaining"]
        windows = [window(five, remaining, "five_hour")]
        if not account.get("payAsYouGo"):
            windows.append(window(week, remaining, "weekly"))
        native["declared"].append({"planId": "synthetic-" + account["source"], "name": account["name"], "windows": windows})

    # D244 uses the verified ref for Codex and the row ID plus route for each manual plan.
    order = [codex["ref"], *["declared:" + plan["planId"] + "#manual" for plan in native["declared"]]]
    subscriptions = {"order": order}
    if "hiddenIndex" in case:
        subscriptions["hiddenIDs"] = [order[case["hiddenIndex"]]]
    preferences = {"subscriptions": subscriptions}
    if "redBelow" in case:
        preferences["redBelow"] = case["redBelow"]
    native["files"] = [{
        "path": "Library/Application Support/ModelPlan/settings.json",
        "json": {"schemaVersion": 1, "sparse": True, "core": {"favouriteModelIDs": []}, "settings": preferences},
    }]

    if case.get("where"):
        where = seed["where"]
        native["sessions"] = [{"model": "model-a", "cwd": "~/Workshop", "minutesAgo": where["lastObservedMinutesAgo"],
                               "inputTokens": tokens, "sameDay": True} for tokens in where["sessionTokens"]]
        native["sessions"][0]["startedMinutesAgo"] = where["firstObservedMinutesAgo"]
    else:
        native["sessions"] = [
            {"model": record["model"], "cwd": "~/Workshop",
             "localDay": record["day"], "localHour": record["hour"],
             "inputTokens": record["priced"] + record.get("unpriced", 0)}
            for record in seed["usageLedger"] if record["account"] == 0
        ]
    native["consent"] = {"allow": ["codex.local_history"]}
    native["importSessions"] = True
    return native
