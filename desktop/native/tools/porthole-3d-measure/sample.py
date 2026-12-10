#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Porthole 3D measurement sampler (design 5.2). Real Apple-silicon Mac, Python 3 stdlib only.
# Samples once a second: cumulative CPU time + physical footprint (proc_pid_rusage) of the ModelPlan app,
# its WebContent process(es), the GPU process and WindowServer, plus IOAccelerator "Device Utilization %".
# Walks the phase list; each phase is announced and starts on Enter (or from a timeline with --auto-advance).
# Ported from live-field-spike/sample.py: Usage/TB structs, usage(), gpu() (ioreg regex), the
# responsibility_get_pid_responsible_for_pid attribution with birth-after-app fallback.
import argparse, ctypes, json, pathlib, re, subprocess, sys, threading, time

PHASES = [
    dict(id='closed0', name='Porthole closed (baseline)', seconds=60, cls='closed',
         todo='Porthole closed, cockpit visible and idle. Do not touch anything. This phase is the baseline for all deltas.'),
    dict(id='idle3', name='One subscription, 3 rockets, idle', seconds=120, cls='idle',
         todo='Open the porthole with a single subscription that shows 3 rockets. Leave the pointer outside the cockpit.'),
    dict(id='idle5', name='All, 5 rockets, idle', seconds=120, cls='idle',
         todo='Switch the porthole to "All" (5 rockets). Leave it idle.'),
    dict(id='idle8', name='Crowded, 8 rockets, idle', seconds=120, cls='idle',
         todo='Switch to the crowded subscription (8 rockets). Leave it idle.'),
    dict(id='switch', name='Switching every 5 s', seconds=60, cls='switch',
         todo='Cycle the 3-rocket, All and 8-rocket subscriptions, one switch every 5 s for the whole phase (12 switches).'),
    dict(id='mapstill', name='Model Map open, still', seconds=60, cls='map_still',
         todo='Open the enlarged Model Map (porthole pauses). Do not touch it.'),
    dict(id='mapdrag', name='Model Map drag', seconds=20, cls='map_drag',
         todo='Keep the Model Map open and drag it continuously for the whole phase.'),
    dict(id='lowpower', name='Battery + Low Power Mode', seconds=60, cls='still',
         todo='Close the Model Map, leave the porthole open. Unplug power, turn Low Power Mode on. Idle.'),
    dict(id='covered', name='Cockpit fully covered', seconds=60, cls='still',
         todo='Restore normal power mode if you want clean later phases. Cover the cockpit completely with another window.'),
    dict(id='closed1', name='Porthole closed again', seconds=60, cls='closed',
         todo='Uncover the cockpit and close the porthole. Idle.'),
    dict(id='toggle', name='Open/close x10', seconds=0, cls='toggle', rounds=10, roundSeconds=10,
         todo='Open then close the porthole. Ten rounds; the porthole must be CLOSED at the end of each round.'),
]

class Usage(ctypes.Structure):
    _fields_ = [('uuid', ctypes.c_ubyte * 16)] + [(n, ctypes.c_uint64) for n in ('user', 'system', 'idle', 'interrupt', 'pageins', 'wired', 'rss', 'footprint', 'birth', 'exit')]
class TB(ctypes.Structure): _fields_ = [('numer', ctypes.c_uint32), ('denom', ctypes.c_uint32)]

def load_libc():
    lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
    lib.proc_pid_rusage.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p]
    tb = TB(); lib.mach_timebase_info(ctypes.byref(tb))
    try:
        lib.responsibility_get_pid_responsible_for_pid.argtypes = [ctypes.c_int]
        lib.responsibility_get_pid_responsible_for_pid.restype = ctypes.c_int
        resp = lib.responsibility_get_pid_responsible_for_pid
    except AttributeError:
        resp = None
    return lib, tb, resp

def usage(lib, tb, pid):
    u = Usage()
    if lib.proc_pid_rusage(pid, 0, ctypes.byref(u)): return None
    return {'pid': pid, 'birth': u.birth, 'footprint': u.footprint, 'cpuNs': (u.user + u.system) * tb.numer / tb.denom}

def gpu():
    try:
        text = subprocess.check_output(['ioreg', '-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator'], text=True, timeout=5)
    except Exception:
        return None
    found = {k: int(v) for k, v in re.findall(r'"(Device Utilization %|Renderer Utilization %|Tiler Utilization %)"=(\d+)', text)}
    return found or None

def processes():
    rows = subprocess.check_output(['ps', '-axo', 'pid=,comm='], text=True).splitlines()
    out = {}
    for r in rows:
        parts = r.strip().split(None, 1)
        if len(parts) == 2 and parts[0].isdigit(): out[int(parts[0])] = parts[1]
    return out

class Sampler(threading.Thread):
    def __init__(self, app_name, app_pid):
        super().__init__(daemon=True)
        self.lib, self.tb, self.resp = load_libc()
        self.app_name, self.app_pid = app_name, app_pid
        self.samples, self.stop_flag, self.warned, self.ours = [], threading.Event(), set(), {}
    def role_of(self, pid, comm, app):
        base = comm.rsplit('/', 1)[-1]
        if pid == app['pid']: return 'App'
        if base == 'WindowServer': return 'WindowServer'
        if 'com.apple.WebKit.' not in base: return None
        if pid not in self.ours:   # attribution as in the spike: responsible pid, else started after the app
            r = self.resp(pid) if self.resp else -1
            u = usage(self.lib, self.tb, pid) or {}
            self.ours[pid] = (r == app['pid']) or (self.resp is None and u.get('birth', 0) >= app['birth'])
        if not self.ours[pid]: return None
        return {'WebContent': 'WebContent', 'GPU': 'GPU'}.get(base.replace('com.apple.WebKit.', ''))
    def find_app(self, procs):
        if self.app_pid: return self.app_pid
        hits = [p for p, c in procs.items() if c.rsplit('/', 1)[-1] == self.app_name]
        return hits[0] if hits else None
    def run(self):
        while not self.stop_flag.is_set():
            t = time.time(); procs = processes(); pid = self.find_app(procs)
            app = usage(self.lib, self.tb, pid) if pid else None
            if app is None:
                if 'app' not in self.warned: print('warning: app process not found', file=sys.stderr); self.warned.add('app')
            else:
                rows = []
                for p, comm in procs.items():
                    role = self.role_of(p, comm, app)
                    if not role: continue
                    u = usage(self.lib, self.tb, p)
                    if u is None:
                        if role not in self.warned: print('warning: cannot read %s (WindowServer needs sudo)' % role, file=sys.stderr); self.warned.add(role)
                        continue
                    rows.append(dict(u, role=role))
                self.samples.append({'t': t, 'procs': rows, 'gpu': gpu()})
            self.stop_flag.wait(max(0, 1 - (time.time() - t)))

def read_frames(path):
    out = []
    if not path: return out
    try:
        for line in open(path):
            try: out.append(json.loads(line))
            except ValueError: pass
    except OSError:
        pass
    return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default='porthole-3d-samples.json')
    ap.add_argument('--app-name', default='ModelPlan', help='executable name of the app process')
    ap.add_argument('--pid', type=int, help='app pid instead of looking it up by name')
    ap.add_argument('--phases', help='comma list of phase ids (default all): ' + ','.join(p['id'] for p in PHASES))
    ap.add_argument('--auto-advance', metavar='TIMELINE.json', help='JSON {"phaseId": setupSeconds, ...}; default 10 s setup per phase')
    ap.add_argument('--frames-log', help='app frame-counter log, one JSON per line {"t":unix_ms,"frames":n,"draws":n,"state":"..."}')
    args = ap.parse_args()
    if sys.platform != 'darwin': sys.exit('sample.py needs macOS (proc_pid_rusage).')
    want = args.phases.split(',') if args.phases else [p['id'] for p in PHASES]
    unknown = set(want) - {p['id'] for p in PHASES}
    if unknown: sys.exit('unknown phases: ' + ','.join(sorted(unknown)))
    plan = [p for p in PHASES if p['id'] in want]
    timeline = json.load(open(args.auto_advance)) if args.auto_advance else None
    s = Sampler(args.app_name, args.pid); s.start()
    bounds, gpu_live = [], None
    def wait_start(p):
        print('\n== %s: %s (%s)\n   DO: %s' % (p['id'], p['name'], ('%d s' % p['seconds']) if p['seconds'] else '%d rounds x %d s' % (p['rounds'], p['roundSeconds']), p['todo']))
        if timeline is not None:
            d = timeline.get(p['id'], 10); print('   starting in %s s' % d); time.sleep(d)
        else:
            input('   Press Enter when ready, the phase starts at once... ')
    try:
        for p in plan:
            wait_start(p)
            b = {'id': p['id'], 'name': p['name'], 'cls': p['cls'], 'start': time.time()}
            if p['seconds']: time.sleep(p['seconds'])
            else:
                b['rounds'] = [time.time()]
                for i in range(p['rounds']):
                    if timeline is None: input('   round %d/%d: open, close, then press Enter... ' % (i + 1, p['rounds']))
                    else: time.sleep(p['roundSeconds'])
                    b['rounds'].append(time.time())
            b['end'] = time.time(); bounds.append(b); print('   done')
    except KeyboardInterrupt:
        print('\ninterrupted, writing what was collected')
    s.stop_flag.set(); s.join(3)
    meta = {'host': subprocess.run(['sysctl', '-n', 'machdep.cpu.brand_string'], capture_output=True, text=True).stdout.strip(),
            'os': subprocess.run(['sw_vers', '-productVersion'], capture_output=True, text=True).stdout.strip(),
            'vm': subprocess.run(['sysctl', '-n', 'kern.hv_vmm_present'], capture_output=True, text=True).stdout.strip() == '1',
            'app': args.app_name, 'startedAt': bounds[0]['start'] if bounds else None}
    pathlib.Path(args.out).write_text(json.dumps({'meta': meta, 'phases': bounds, 'samples': s.samples, 'frames': read_frames(args.frames_log)}))
    print('wrote', args.out, '(%d samples)' % len(s.samples))

if __name__ == '__main__': main()
