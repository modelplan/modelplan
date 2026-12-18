# SPDX-License-Identifier: MIT
"""Run U14 engine scenarios by ID and emit a part-B evidence bundle."""
import argparse
from pathlib import Path
import subprocess

from candidate import dirty_paths, generate_bundle, git, regular_bytes
from contracts import ROOT, digest, encoded, load_json, new_directory, write_private
from engine_build import build_tools
from engine_process import DIAGNOSTICS, EngineDiagnostics, EngineFailure
from engine_runner import admission, backpressure, empty_states, plain_smoke, zero_rows, verify_baseline, shared_state, null_selectors, ADMISSION_COMPONENTS
from shape_home import build_home

REPO = ROOT.parent.parent
ADMISSION_IDS = ('U2a-admission', *ADMISSION_COMPONENTS)
ENGINE_IDS = ('U3-null-selectors', *ADMISSION_COMPONENTS, 'U3-shared-state', 'U14-protocol-smoke', 'U3-backpressure', 'U2a-admission',
              'U14-zero-rows-omitted', 'U14-zero-rows-null', 'U14-zero-rows-reported',
              'U14-zero-rows-corrupt', 'U14-empty-states')


def schema_check(validator, messages):
    trace = DIAGNOSTICS.get()
    if trace is not None:
        trace.operation = 'wire-schema-check'
    raw = b''.join(encoded(message).replace(b'\n', b'') + b'\n' for message in messages)
    checked = subprocess.run([str(validator), str(REPO)], input=raw, capture_output=True, timeout=30)
    if checked.returncode:
        raise EngineFailure('real-wire-schema-rejected', 0, checked.returncode)


def run(destination, selected=None):
    catalog = load_json(ROOT / 'scenarios.json')['scenarios']
    known = {item['id'] for item in catalog}
    selected = set(ENGINE_IDS if selected is None else selected)
    if not selected <= known:
        raise EngineFailure('unknown-scenario-id')
    output_path = Path(destination).absolute()
    if output_path.resolve().is_relative_to(REPO.resolve()):
        scratch = REPO / '.tmp'
        ignored = subprocess.run(['git', 'check-ignore', '-q', str(output_path)], cwd=REPO,
                                 capture_output=True, timeout=10).returncode == 0
        if not output_path.resolve().is_relative_to(scratch.resolve()) or scratch.resolve() != scratch or not ignored:
            raise EngineFailure('output-must-be-outside-checkout-or-in-ignored-scratch')
    if selected.intersection(ADMISSION_IDS):
        selected.update(ADMISSION_IDS)
    # Reject before a run starts: part-B evidence never binds a dirty subject.
    if dirty_paths(REPO, git):
        raise EngineFailure('source-must-be-clean-and-committed')
    output = new_directory(destination)
    builds = output / 'build'
    evidence = output / 'reports'
    evidence.mkdir(mode=0o700)
    results, checks, failures = [], [], {}
    baseline = plain = helper = helper_version = None
    executed_ids = selected.intersection(ENGINE_IDS)
    if executed_ids <= {'U14-protocol-smoke'}:
        primary_role = 'plain'
    elif executed_ids <= set(ADMISSION_IDS) | {'U14-protocol-smoke'}:
        primary_role = 'providers'
    else:
        primary_role = 'fixture'

    def bind(result, roles):
        identities = tools['metadata']['binaries']
        result['binaryBindings'] = {role: identities[role] for role in roles}
        if roles == ['providers']:
            require_provider = identities['providers']
            if require_provider['constructorChanged'] or require_provider['linksHistoryFixture']:
                raise EngineFailure('admission-constructor-was-replaced')
        return result

    def record(id, result, check=False):
        if result['outcome'] in ('fail', 'timeout'):
            failures[id] = result
        path = evidence / (id + '.json')
        write_private(path, encoded(result))
        target = checks if check else results
        target.append({'id': id, 'outcome': result['outcome'], 'evidence': [str(path)]})

    trace = EngineDiagnostics()
    try:
        with trace:
            trace.operation = 'prepare-build-directory'
            builds.mkdir(mode=0o700)
            trace.operation = 'build-home'
            baseline = build_home(load_json(ROOT / 'examples/synthetic-shape.json'), output / 'home')
            trace.operation = 'build-tools'
            tools = build_tools(REPO, builds)
            record('runner-build', {'outcome': 'pass', **tools['metadata']}, check=True)
            trace.operation = 'verify-baseline'
            verify_baseline(output / 'home', baseline)
            trace.operation = 'plain-smoke'
            smoke = plain_smoke(tools['plain'], output / 'home')
            trace.operation = 'verify-baseline'
            verify_baseline(output / 'home', baseline, mutable=('.config/modelplan/consent.json',))
            trace.operation = 'wire-schema-check'
            schema_check(tools['validator'], smoke.pop('wireMessages'))
            trace.operation = 'bind-binaries'
            binary = str(tools[primary_role])
            version = smoke['serverVersion']
            record('unmodified-binary', bind(smoke, ['plain']), check=True)
            plain, helper, helper_version = smoke, binary, version
    except Exception as exc:
        # Any setup error after the evidence directory exists must reach the bundle.
        record('runner-setup', trace.failure(exc), check=True)

    admission_results = None
    if plain is not None:
        for id in sorted(selected):
            if id not in ENGINE_IDS:
                continue
            trace = EngineDiagnostics()
            try:
                with trace:
                    if id in ADMISSION_IDS:
                        if admission_results is None:
                            home = output / 'home-U2a-admission'
                            scenario_baseline = build_home(load_json(ROOT / 'examples/synthetic-shape.json'), home)
                            report = admission(tools['providers'], home, load_json(ROOT / 'examples/admission-plan.json'))
                            schema_check(tools['validator'], report.pop('wireMessages'))
                            verify_baseline(home, scenario_baseline)
                            admission_results = {'U2a-admission': bind(report, ['providers'])}
                            for component, component_result in report['subscenarios'].items():
                                admission_results[component] = bind({**component_result,
                                    'productionConstructorUnchanged': True, 'productionU2Executed': True,
                                    'proofScope': report['proofScope'], 'testedLevel': 'L1 engine-only',
                                    'L2DeviceOutcome': 'not-run', 'cleanup': 'exited'}, ['providers'])
                        result = admission_results[id]
                    elif id == 'U14-protocol-smoke':
                        result = dict(plain)
                    else:
                        home = output / ('home-' + id)
                        scenario_baseline = build_home(load_json(ROOT / 'examples/synthetic-shape.json'), home)
                        verify_baseline(home, scenario_baseline)
                        roles = ['fixture']
                        if id == 'U3-shared-state':
                            result = shared_state(tools['fixture'], home)
                        elif id == 'U3-null-selectors':
                            result = null_selectors(tools['fixture'], home)
                        elif id == 'U3-backpressure':
                            result = backpressure(tools['fixture'], home)
                        elif id == 'U14-empty-states':
                            result = empty_states(tools['plain'], home, tools['fixture'])
                            roles = ['plain', 'fixture']
                        else:
                            result = zero_rows(tools['fixture'], home, id.removeprefix('U14-zero-rows-'))
                        schema_check(tools['validator'], result.pop('wireMessages'))
                        bind(result, roles)
                        verify_baseline(home, scenario_baseline, mutable=('.config/modelplan/consent.json',))
            except (EngineFailure, AssertionError, OSError, subprocess.SubprocessError, ValueError, KeyError) as exc:
                result = trace.failure(exc)
                if id in ADMISSION_IDS and admission_results is None:
                    admission_results = {component: {'outcome': 'not-run', 'dependency': 'admission-group-failed'}
                                         for component in ADMISSION_IDS}
                    admission_results['U2a-admission'] = result
            record(id, result)
    available = []
    if plain is not None:
        available = ['app-server', 'engine', 'fake-providers', 'recording-transport',
                     'sensitive-queries', 'pipe-backpressure']
    spec = {'schemaVersion': 1, 'candidateId': 'u14-engine-' + git(REPO, 'rev-parse', 'HEAD')[:12],
            'profile': 'production-engine-recording-providers', 'intendedLevel': 'L1',
            'build': {'type': 'community', 'configuration': 'debug'},
            'sources': [{'repository': 'modelplan/modelplan', 'path': str(REPO)}],
            'artifacts': {'app': None, 'helper': helper, 'helperVersion': helper_version,
                          'officialVisualsManifest': None, 'visualBaselines': []},
            'publicationRevision': None, 'display': {'state': 'unsupported'},
            'availableCapabilities': available, 'results': results, 'checks': checks}
    manifest = generate_bundle(spec, baseline, output / 'bundle')
    summary = {'sourceSha': manifest['sources'][0]['sha'],
               'proofScope': 'production U2 state and guarded readers; scoped recording-provider and fault overlays',
               'primaryBinaryRole': primary_role,
               'manifestSha256': digest(regular_bytes(output / 'bundle/manifest.json')),
               'scenarios': {item['id']: item['outcome'] for item in manifest['scenarios']},
               'checks': {item['id']: item['outcome'] for item in manifest['checks']}}
    if failures:
        summary['failures'] = failures
    write_private(output / 'summary.json', encoded(summary))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True, help='new temporary run directory outside checkout')
    parser.add_argument('--scenarios', nargs='+', help='registry scenario IDs; omitted runs all engine IDs')
    args = parser.parse_args()
    try:
        summary = run(args.output, args.scenarios)
    except (ValueError, OSError, EngineFailure, subprocess.SubprocessError) as exc:
        parser.exit(1, f'U14 run rejected ({type(exc).__name__})\n')
    bad = any(value in ('fail', 'timeout') for value in (*summary['scenarios'].values(), *summary['checks'].values()))
    print('U14 engine run: ' + ('fail' if bad else 'pass') + '; see bundle/manifest.json and summary.json')
    if bad:
        parser.exit(1)


if __name__ == '__main__':
    main()
