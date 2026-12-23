#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Simulate bootstrap and a same-delivery publication after the first reply."""
import copy
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sys

home = Path.home()
captures = Path(__file__).resolve().parents[4] / "schema" / "app-cli" / "captures"
stamp = {"storeEpoch": "synthetic", "consentGeneration": 1}
change_during_bootstrap = (home / "change-during-bootstrap").exists()
same_content_push = (home / "same-content-rows-push").exists()
rows_requests = 0


def mixed_rows():
    data = json.loads((captures / "WireRowsSnapshot.json").read_text())
    template = data["projection"]["rows"][0]
    now = datetime.now(timezone.utc)
    observed = (now - timedelta(minutes=1)).isoformat().replace("+00:00", "Z")
    expiry = (now + timedelta(hours=2)).isoformat().replace("+00:00", "Z")
    rows = []
    for index, tool in enumerate(("codex", "grok", "zai", "antigravity", "claude"), 1):
        row = copy.deepcopy(template)
        row.update(id=tool, name={"en": tool, "zh": tool}, vendorKey=tool, order=index,
                   surfaces=["dock", "menu", "settings"], state="fresh", expiresAt=expiry,
                   stateAfterExpiry=None, nextStep=None)
        for key in ("quotaDisplay", "refreshNotBefore"):
            row.pop(key, None)
        account = row["accounts"][0]
        for key in ("quotaDisplay", "widgetRefill", "resetCards", "activity", "today", "nextChangeAt", "refreshNotBefore"):
            account.pop(key, None)
        account.update(subscriptionRef=f"{index:016x}", accountLocator=f"{index:016x}",
                       observedAt=observed, freshUntil=expiry, credits=None, lastFailure=None)
        window = account["windows"][0]
        for key in ("modelScope", "nextChangeAt", "displayUntil", "displayEnds"):
            window.pop(key, None)
        window.update(id="short", role="session", durationSeconds=18000, current=True,
                      observedAt=observed, resetsAt=expiry, validUntil=expiry)
        if tool == "claude":
            row.update(state="needs_keychain", accounts=[], expiresAt=None,
                       reason={"code": "keychain_unavailable", "text": {"en": "Keychain access needed", "zh": "需要钥匙串权限"}},
                       nextStep={"action": "open_settings_keychain", "text": {"en": "Allow Keychain reading", "zh": "允许读取钥匙串"},
                                 "availableAt": None, "disabledReason": None})
        rows.append(row)
    data["projection"]["rows"] = rows
    data["projection"].pop("resetEvents", None)
    data["projection"].pop("forecasts", None)
    return data


current_rows = mixed_rows() if same_content_push else None
release_push = home / "release-same-content-push"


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
        data = json.loads((captures / "WireConsentFacts.json").read_text())
        if same_content_push:
            base = data["scopes"][0]
            data["scopes"] = [dict(base, scope=tool + ".account_usage.saved_login", tool=tool, detected=True,
                                  keychain="unset" if tool == "claude" else None, disabledReason=None)
                              for tool in ("codex", "grok", "zai", "antigravity", "claude")]
    elif method == "rows/subscribe":
        rows_requests += 1
        if change_during_bootstrap and rows_requests == 1:
            # The server reports the last published floor while a newer consent view is being established.
            send({"id": request["id"], "error": {"code": -32023, "message": "consent_changed", "data": stamp}})
            stamp["consentGeneration"] = 2
            continue
        data = current_rows if same_content_push else json.loads((captures / "WireRowsSnapshot.json").read_text())
    elif method == "diagnostics/get":
        if current_rows is not None and release_push.exists():
            release_push.unlink()
            current_rows = dict(current_rows, sequence=current_rows["sequence"] + 1)
            send({"method": "rows/changed", "params": {**stamp, "data": current_rows}})
        elif not same_content_push:
            stamp["consentGeneration"] = 2
        data = json.loads((captures / "WireDiagnostics.json").read_text())
    else:
        raise RuntimeError(f"unexpected method: {method}")
    send({"id": request["id"], "result": {**stamp, "data": data}})
