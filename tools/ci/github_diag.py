# SPDX-License-Identifier: MIT
"""Rate-limit diagnostics for CI reads of GitHub (WP2): tell primary exhaustion, a secondary limit and a permission 403 apart.

Only whitelisted response headers, a numeric status and a fixed category are kept; upstream message text is never copied.
"""
import json
import re
import subprocess

RATE_HEADERS = ('x-ratelimit-remaining', 'x-ratelimit-used', 'x-ratelimit-limit',
                'x-ratelimit-resource', 'x-ratelimit-reset', 'retry-after')
RATE_RESOURCES = frozenset({'core', 'search', 'code_search', 'graphql', 'integration_manifest',
                            'dependency_snapshots', 'dependency_sbom', 'actions_runner_registration',
                            'code_scanning_upload', 'code_scanning_autofix', 'scim', 'source_import'})
UNSIGNED_DECIMAL = re.compile(r'[0-9]{1,20}')


def note(headers, message='', status=None):
    """Format rate counters, epoch seconds, retry seconds and known resource names."""
    lowered = {str(k).lower(): str(v).strip(' \t') for k, v in (headers or {}).items()}
    parts = ['HTTP ' + str(status)] if status is not None else []
    for name in RATE_HEADERS:
        value = lowered.get(name, '')
        valid = value in RATE_RESOURCES if name == 'x-ratelimit-resource' else UNSIGNED_DECIMAL.fullmatch(value)
        if valid:
            parts.append(f'{name}={value}')
    text = str(message or '')
    if status is None:  # gh prints "HTTP 403" in its stderr; keep only the number
        found = re.search(r'HTTP (\d{3})\b', text)
        if found:
            parts.insert(0, 'HTTP ' + found.group(1))
    category = category_of(text)
    if category:
        parts.append('category=' + category)
    return ' '.join(parts)


def category_of(message):
    """A stable refusal category from upstream text. The text itself is never copied: it may carry sensitive values."""
    text = re.sub(r'\s+', ' ', str(message or '')).lower()
    if not text.strip():
        return ''
    if 'secondary' in text or 'abuse' in text:
        return 'secondary-rate-limit'
    if 'rate limit' in text:
        return 'primary-rate-limit'
    if 'not accessible' in text or 'forbidden' in text or 'permission' in text or 'bad credentials' in text or 'requires authentication' in text:
        return 'permission'
    if 'not found' in text:
        return 'not-found'
    return 'refused'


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
