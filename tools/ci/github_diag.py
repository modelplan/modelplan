# SPDX-License-Identifier: MIT
"""Rate-limit diagnostics for CI reads of GitHub (WP2): tell primary exhaustion, a secondary limit and a permission 403 apart.

Only whitelisted response headers and a short single-line message are kept; never a token, URL query or body dump.
"""
import json
import re
import subprocess

RATE_HEADERS = ('x-ratelimit-remaining', 'x-ratelimit-used', 'x-ratelimit-limit',
                'x-ratelimit-resource', 'x-ratelimit-reset', 'retry-after')


def note(headers, message='', status=None):
    """One line such as 'HTTP 403 x-ratelimit-remaining=0 retry-after=60 message=...' from a header mapping."""
    lowered = {str(k).lower(): str(v) for k, v in (headers or {}).items()}
    parts = ['HTTP ' + str(status)] if status is not None else []
    parts += [f'{name}={re.sub(r"[^A-Za-z0-9._:/-]", "", lowered[name])[:40]}' for name in RATE_HEADERS if name in lowered]
    message = re.sub(r'\s+', ' ', str(message or '')).strip()[:200]
    if message:
        parts.append('message=' + message)
    return ' '.join(parts)


def parse_include(raw):
    """Split the output of `gh api -i` into (status, headers, body bytes); headers are lower-cased."""
    head, _, body = raw.partition(b'\r\n\r\n')
    if not _:
        head, _, body = raw.partition(b'\n\n')
    lines = head.decode('latin-1').splitlines()
    status = None
    if lines and lines[0].startswith('HTTP/'):
        pieces = lines[0].split()
        status = int(pieces[1]) if len(pieces) > 1 and pieces[1].isdigit() else None
    headers = {}
    for line in lines[1:]:
        key, sep, value = line.partition(':')
        if sep:
            headers[key.strip().lower()] = value.strip()
    return status, headers, body


def message_of(body):
    try:
        value = json.loads(body)
        return value.get('message', '') if isinstance(value, dict) else ''
    except (ValueError, TypeError):
        return ''


def probe():
    """After a failed read, ask the free rate_limit endpoint for the remaining budget (never fails the caller)."""
    try:
        result = subprocess.run(['gh', 'api', '--hostname', 'github.com', '-i', 'rate_limit'], capture_output=True, timeout=20)
        status, headers, body = parse_include(result.stdout or b'')
        core = (json.loads(body).get('resources') or {}).get('core') or {}
        extra = f'core-remaining={int(core["remaining"])}/{int(core["limit"])}' if 'remaining' in core and 'limit' in core else ''
        return (note(headers, status=status) + ' ' + extra).strip()
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError):
        return 'rate-limit-probe-unavailable'
