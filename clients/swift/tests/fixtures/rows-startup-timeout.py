#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Script the startup subscription as timeout, busy, then success on one child."""

import json
from pathlib import Path
import sys
import time

home = Path.home()
captures = Path(__file__).resolve().parents[4] / "schema" / "app-cli" / "captures"
stamp = {"storeEpoch": "synthetic", "consentGeneration": 1}
rows_requests = 0
bootstrap_id = None
bootstrap_cancelled = False


def trace(event):
    with (home / "rows-startup-trace").open("a") as log:
        log.write(event + "\n")


def reply(request, data):
    print(json.dumps({"jsonrpc": "2.0", "id": request["id"], **data}), flush=True)


for line in sys.stdin:
    request = json.loads(line)
    method = request["method"]
    if method == "$/cancel":
        if request["params"]["id"] == bootstrap_id:
            bootstrap_cancelled = True
            trace("bootstrap cancel received")
        continue
    if method == "shutdown":
        break
    if method == "initialize":
        stamp["sessionId"] = request["params"]["sessionId"]
        with (home / "rows-sessions").open("a") as sessions:
            sessions.write(stamp["sessionId"] + "\n")
        trace("initialize received")
        data = {"protocolVersion": "1.0", "serverVersion": "0.6.0", "capabilities": ["rows", "consent"]}
    elif method == "consent/get":
        data = json.loads((captures / "WireConsentFacts.json").read_text())
    elif method == "rows/subscribe":
        rows_requests += 1
        if rows_requests == 1:
            bootstrap_id = request["id"]
            trace("bootstrap rows held")
            (home / "rows-bootstrap-held").touch()
            continue
        if rows_requests == 2:
            trace("first retry received")
            assert bootstrap_cancelled, "the retry must follow the bootstrap timeout"
            reply(request, {"error": {"code": -32013, "message": "busy", "data": stamp}})
            trace("busy reply sent")
            continue
        trace(f"rows request {rows_requests} waiting for release")
        marker = home / "rows-success-pending"
        marker.write_text(stamp["sessionId"])
        marker.replace(home / "rows-success-request")
        while not (home / "rows-release").exists():
            time.sleep(0.01)
        data = json.loads((captures / "WireRowsSnapshot.json").read_text())
    else:
        raise RuntimeError(f"unexpected method: {method}")
    reply(request, {"result": {**stamp, "data": data}})
    if method == "rows/subscribe":
        trace("rows reply sent")
