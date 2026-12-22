#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Simulate bootstrap failures and an interrupted epoch confirmation."""
import copy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys
import time

home = Path.home()
captures = Path(__file__).resolve().parents[4] / "schema" / "app-cli" / "captures"
stamp = {"storeEpoch": "synthetic", "consentGeneration": 1}
change_during_bootstrap = (home / "change-during-bootstrap").exists()
rows_requests = 0
cancel_consent = (home / "cancel-startup-consent").exists()
consent_requests = 0
hold_epoch_confirmation = (home / "hold-epoch-confirmation").exists()
probe_in_flight = home / "epoch-confirmation-in-flight"
replacement = hold_epoch_confirmation and probe_in_flight.exists()
if replacement:
    stamp["storeEpoch"] = "replacement"


def mixed_rows():
    data = json.loads((captures / "WireRowsSnapshot.json").read_text())
    template = data["projection"]["rows"][0]
    now = datetime.now(timezone.utc)
    observed = (now - timedelta(seconds=60)).isoformat().replace("+00:00", "Z")
    expiry = (now + timedelta(hours=2)).isoformat().replace("+00:00", "Z")
    rows = []
    for order, tool in enumerate(("codex", "grok", "zai", "antigravity", "claude"), 1):
        row = copy.deepcopy(template)
        row.update(id=tool, name={"en": tool, "zh": tool}, vendorKey=tool, order=order,
                   state="fresh", expiresAt=expiry, surfaces=["dock", "menu", "settings"])
        for key in ("quotaDisplay", "refreshNotBefore"):
            row.pop(key, None)
        row.update(stateAfterExpiry=None, nextStep=None)
        account = row["accounts"][0]
        for key in ("quotaDisplay", "widgetRefill", "resetCards", "activity", "today", "nextChangeAt", "refreshNotBefore"):
            account.pop(key, None)
        account.update(subscriptionRef=f"{order:016x}", accountLocator=f"{order:016x}",
                       observedAt=observed, freshUntil=expiry, credits=None, lastFailure=None)
        window = account["windows"][0]
        for key in ("modelScope", "nextChangeAt", "displayUntil", "displayEnds"):
            window.pop(key, None)
        window.update(id="short", role="session", durationSeconds=18000, current=True,
                      observedAt=observed, resetsAt=expiry, validUntil=expiry)
        if tool == "claude":
            row.update(state="needs_keychain", accounts=[], reason={"code": "keychain_unavailable",
                       "text": {"en": "Keychain access needed", "zh": "需要钥匙串权限"}})
            row["expiresAt"] = None
            row["nextStep"] = {"action": "open_settings_keychain", "text": {"en": "Allow Keychain reading", "zh": "允许读取钥匙串"},
                               "availableAt": None, "disabledReason": None}
        rows.append(row)
    data["projection"]["rows"] = rows
    data["projection"].pop("resetEvents", None)
    data["projection"].pop("forecasts", None)
    return data


def send(message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


for line in sys.stdin:
    request = json.loads(line)
    method = request["method"]
    if method == "shutdown":
        break
    if method == "$/cancel":
        continue
    if method == "initialize":
        stamp["sessionId"] = request["params"]["sessionId"]
        data = {"protocolVersion": "1.0", "serverVersion": "0.6.0", "capabilities": ["rows", "consent", "diagnostics"]}
    elif method == "consent/get":
        consent_requests += 1
        if hold_epoch_confirmation and not replacement and stamp["storeEpoch"] == "replacement":
            # Leave the confirmation unanswered, but keep processing shutdown.
            probe_in_flight.touch()
            continue
        if cancel_consent:
            if consent_requests == 1:
                send({"id": request["id"], "error": {"code": -32800, "message": "canceled", "data": stamp}})
                continue
            (home / "consent-retried").touch()
            while not (home / "consent-release").exists():
                time.sleep(0.01)
        data = json.loads((captures / "WireConsentFacts.json").read_text())
        if cancel_consent:
            base = data["scopes"][0]
            data["scopes"] = [dict(base, scope=tool + ".account_usage.saved_login", tool=tool,
                                  detected=True, keychain="unset" if tool == "claude" else None,
                                  disabledReason=None) for tool in ("codex", "grok", "zai", "antigravity", "claude")]
    elif method == "rows/subscribe":
        rows_requests += 1
        if change_during_bootstrap and rows_requests == 1:
            # The server reports the last published floor while a newer consent view is being established.
            send({"id": request["id"], "error": {"code": -32023, "message": "consent_changed", "data": stamp}})
            stamp["consentGeneration"] = 2
            continue
        data = mixed_rows() if cancel_consent else json.loads((captures / "WireRowsSnapshot.json").read_text())
    elif method == "diagnostics/get":
        if hold_epoch_confirmation and not replacement:
            stamp["storeEpoch"] = "replacement"
        else:
            stamp["consentGeneration"] = 2
        data = json.loads((captures / "WireDiagnostics.json").read_text())
    else:
        raise RuntimeError(f"unexpected method: {method}")
    send({"id": request["id"], "result": {**stamp, "data": data}})
