#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Reads the sample.py JSON and budgets.json, prints a Markdown table per phase with PASS/FAIL against design 5.1.
# Style ported from live-field-spike/report.py: per-pid CPU delta / wall time as % of one core, median footprint,
# median GPU "Device Utilization %", fps from frame counters. Exit 1 when any check FAILs.
import argparse, json, pathlib, statistics, sys

ROLES = ['App', 'WebContent', 'GPU', 'WindowServer']

def pct(xs, q):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(round(q * (len(xs) - 1))))] if xs else None

def cpu_series(samples):
    """Per-interval CPU % of one core by role (pids present in both samples of the interval)."""
    out = []
    for a, b in zip(samples, samples[1:]):
        dt = b['t'] - a['t']
        if dt <= 0: continue
        first = {p['pid']: p for p in a['procs']}; row = dict.fromkeys(ROLES, 0.0)
        for p in b['procs']:
            q = first.get(p['pid'])
            if q and q['birth'] == p['birth']: row[p['role']] = row.get(p['role'], 0.0) + 100 * (p['cpuNs'] - q['cpuNs']) / 1e9 / dt
        out.append(row)
    return out

def footprint(sample): return sum(p['footprint'] for p in sample['procs']) / 2**20

def inside(samples, lo, hi): return [s for s in samples if lo <= s['t'] <= hi]

def verdict(ok): return 'n/a' if ok is None else ('PASS' if ok else 'FAIL')

def frame_rate(frames, lo, hi):
    # The app logs per-interval counts (frames since its previous line, the last frame's draw commands), not running
    # totals: sum the intervals after the first line over the time they cover.
    f = [x for x in frames if lo * 1000 <= x['t'] <= hi * 1000]
    if len(f) < 2 or f[-1]['t'] == f[0]['t']: return None, None, None
    n = sum(x.get('frames', 0) for x in f[1:])
    draws = [x['draws'] for x in f[1:] if x.get('frames', 0) > 0 and 'draws' in x]
    dr = max(draws) if draws else None
    return n / ((f[-1]['t'] - f[0]['t']) / 1000), n, dr

def main():
    here = pathlib.Path(__file__).resolve().parent
    ap = argparse.ArgumentParser()
    ap.add_argument('samples'); ap.add_argument('--budgets', default=str(here / 'budgets.json'))
    args = ap.parse_args()
    data = json.load(open(args.samples)); budgets = json.load(open(args.budgets)); S = data['samples']; frames = data.get('frames', [])
    meta = data.get('meta', {}); vm = meta.get('vm')
    phases = data['phases']; base = next((p for p in phases if p['id'] == 'closed0'), None)
    base_cpu = dict.fromkeys(ROLES, 0.0); base_mem = 0.0; base_gpu = 0.0
    if base:
        bs = inside(S, base['start'], base['end']); series = cpu_series(bs)
        base_cpu = {r: statistics.median([x[r] for x in series]) if series else 0.0 for r in ROLES}
        base_mem = statistics.median([footprint(s) for s in bs]) if bs else 0.0
        g = [s['gpu']['Device Utilization %'] for s in bs if s.get('gpu') and 'Device Utilization %' in s['gpu']]
        base_gpu = statistics.median(g) if g else 0.0
    print('# Porthole 3D measurement\n\nhost: %s, macOS %s, vm: %s' % (meta.get('host'), meta.get('os'), vm))
    if not base: print('\nNOTE: phase closed0 missing, deltas are absolute values.')
    if vm: print('\nNOTE: virtual machine, GPU utilization is not reported and CPU numbers are indicative only.')
    print('\nBaseline (closed0): CPU %s, footprint %.1f MB, GPU %s%%\n' % (', '.join('%s %.2f' % (r, v) for r, v in base_cpu.items()), base_mem, base_gpu))
    print('| phase | CPU median % | CPU p95 % | by role (median) | GPU % delta | mem MB delta | fps | draws/frame | verdict |')
    print('|---|---:|---:|---|---:|---:|---:|---:|---|')
    fails = 0
    for p in phases:
        cls = budgets['classes'].get(p['cls'], {})
        ss = inside(S, p['start'], p['end'])
        series = cpu_series(ss)
        role_med = {r: statistics.median([x[r] for x in series]) - base_cpu[r] for r in ROLES} if series else {}
        tot = [sum(x[r] - base_cpu[r] for r in ROLES) for x in series]
        cpu_med, cpu_p95 = (statistics.median(tot), pct(tot, .95)) if tot else (None, None)
        g = [s['gpu']['Device Utilization %'] for s in ss if s.get('gpu') and 'Device Utilization %' in s['gpu']]
        gpu_d = statistics.median(g) - base_gpu if g else None
        mem_d = statistics.median([footprint(s) for s in ss]) - base_mem if ss else None
        fps, n, dpf = frame_rate(frames, p['start'], p['end'])
        checks = []
        if 'cpuMedianMax' in cls and cpu_med is not None: checks.append(cpu_med <= cls['cpuMedianMax'])
        if 'cpuP95Max' in cls and cpu_p95 is not None: checks.append(cpu_p95 <= cls['cpuP95Max'])
        if 'gpuMax' in cls: checks.append(None if gpu_d is None else gpu_d <= cls['gpuMax'])
        if 'memMaxMB' in cls and mem_d is not None: checks.append(mem_d <= cls['memMaxMB'])
        if 'framesMax' in cls: checks.append(None if n is None else n <= cls['framesMax'])
        if 'fpsMin' in cls: checks.append(None if fps is None else cls['fpsMin'] <= fps <= cls['fpsMax'])
        if p['cls'] == 'toggle': checks = []
        known = [c for c in checks if c is not None]
        v = 'n/a' if not known else ('PASS' if all(known) else 'FAIL')
        if not ss: v = 'n/a'
        fails += v == 'FAIL'
        f = lambda x, d=2: '-' if x is None else ('%.*f' % (d, x))
        print('| %s | %s | %s | %s | %s | %s | %s | %s | %s |' % (p['id'], f(cpu_med), f(cpu_p95), ', '.join('%s %.2f' % (r, v_) for r, v_ in role_med.items()) or '-', f(gpu_d, 0), f(mem_d, 1), f(fps, 1), f(dpf, 1), v))
        if p['cls'] == 'idle' and 'cpuTarget' in cls and cpu_med is not None:
            print('|  | target <= %s%%: %s | | | | | | | |' % (cls['cpuTarget'], 'met' if cpu_med <= cls['cpuTarget'] else 'not met'))
    for p in phases:
        if p['cls'] != 'toggle' or not p.get('rounds'): continue
        marks = []
        for t in p['rounds']:
            tail = inside(S, t - 3, t)
            if tail: marks.append(statistics.median([footprint(s) for s in tail]))
        print('\n## Open/close x%d memory growth\n' % (len(p['rounds']) - 1))
        if len(marks) < 2: print('not enough samples'); continue
        growth, lim = marks[-1] - marks[0], budgets['growth']['memGrowthMaxMB']
        v = verdict(growth <= lim); fails += v == 'FAIL'
        print('footprint at each close (MB): ' + ', '.join('%.1f' % m for m in marks))
        print('\ngrowth start to round %d: %+.1f MB (limit +%s MB): **%s**' % (len(marks) - 1, growth, lim, v))
    print('\nResult: %s' % ('FAIL (%d)' % fails if fails else 'no FAIL (n/a rows were not measurable here)'))
    sys.exit(1 if fails else 0)

main()
