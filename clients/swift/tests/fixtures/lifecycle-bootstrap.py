#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Simulate unchanged sequences and a consent change during bootstrap."""
import json
from pathlib import Path
import sys

home = Path.home()
captures = Path(__file__).resolve().parents[4] / "schema" / "app-cli" / "captures"
stamp = {"storeEpoch": "synthetic", "consentGeneration": 1}
change_during_bootstrap = (home / "change-during-bootstrap").exists()
rows_requests = 0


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
    elif method == "rows/subscribe":
        rows_requests += 1
        if change_during_bootstrap and rows_requests == 1:
            # The server reports the last published floor while a newer consent view is being established.
            send({"id": request["id"], "error": {"code": -32023, "message": "consent_changed", "data": stamp}})
            stamp["consentGeneration"] = 2
            continue
        data = json.loads((captures / "WireRowsSnapshot.json").read_text())
    elif method == "diagnostics/get":
        stamp["consentGeneration"] = 2
        data = json.loads((captures / "WireDiagnostics.json").read_text())
    else:
        raise RuntimeError(f"unexpected method: {method}")
    send({"id": request["id"], "result": {**stamp, "data": data}})
