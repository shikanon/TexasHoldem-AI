#!/usr/bin/env python3
"""macOS offline microbenchmark of 9 public HU100 tables, with fresh processes.

make build/range_memory
python3 -B tools/range_memory.py --output .local/range-memory.json
python3 -B tools/range_memory.py --reverse --output .local/range-memory-reverse.json
"""
import argparse
from hashlib import sha256
import json
import math
from pathlib import Path
import platform
import statistics
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory


ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT/'build/range_memory'
MODEL = ROOT/'.local/models/river-compact.onnx'
BASE = 'a6237917115b194655b1ea31ed61ed0c05b3c62169fb44fdedec770d793a32cf'
PROFILES = {'legacy': (3, 3, 64), 'shared5': (1, 5, 16), 'shared6': (1, 6, 16)}
PUBLIC = dict(button=0, board='AhJh4sTh2c',
              actions='r250,r1125,c,r1125,c,x,x,r3375,r7750'.split(','))
RECORD = struct.Struct('=HBBid')
MIB = 1 << 20


def require(test, message):
    if not test:
        raise ValueError(message)


def digest(path):
    h = sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def assets():
    return {str(p.relative_to(ROOT)): digest(p) for p in
            (WORKER, MODEL, ROOT/'.local/onnx/lib/libonnxruntime.1.dylib',
             ROOT/'tools/range_memory.cpp', ROOT/'tools/range_memory.py', ROOT/'src/river.cpp')}


def sysctl(name):
    return subprocess.check_output(['sysctl', '-n', name], text=True, timeout=5).strip()


def run_worker(profile, rounds, path):
    # The C++ worker also polls pressure during model load and every round.
    require(int(sysctl('kern.memorystatus_vm_pressure_level')) in (1, 2),
            'critical or unknown memory pressure, refusing to start')
    data = subprocess.check_output([WORKER, profile, str(rounds), MODEL, path],
                                   cwd=ROOT, timeout=30+90*rounds)
    result = json.loads(data)
    require(result['profile'] == profile and result['intra'] == 2 and
            (result['sessions'], result['lanes'], result['batch']) == PROFILES[profile],
            'profile mismatch')
    require(result['public'] == PUBLIC and result['tables'] == 9 and len(result['rounds']) == rounds,
            'incomplete or changed scenario')
    return result


def compare(reference, current):
    require(len(reference) == len(current) > 0, 'incomplete policy stream')
    maximum = 0.
    for old, new in zip(RECORD.iter_unpack(reference), RECORD.iter_unpack(current)):
        require(old[:4] == new[:4], 'different combo, action or action order')
        require(0 <= old[4] <= 1 and 0 <= new[4] <= 1, 'invalid probability')
        maximum = max(maximum, abs(old[4] - new[4]))
    return maximum


def summarize(result, path, reference):
    rows = result['rounds']
    with path.open('rb') as f:
        for row in rows:
            require(row['actions'] * RECORD.size == len(reference), 'action count drift')
            row['max_abs_probability_error'] = compare(reference, f.read(len(reference)))
            require(row['wall_ms'] > 0 and math.isfinite(row['wall_ms']), 'invalid elapsed time')
        require(not f.read(1), 'unexpected trailing policy records')
    peak = max(r['sampled_peak_bytes'] for r in [result['load'], *rows])
    result['summary'] = dict(
        sampled_peak_mib=peak/MIB,
        macos_lifetime_peak_mib=result['lifetime_peak_bytes']/MIB,
        after_release_mib=rows[-1]['released_bytes']/MIB,
        first_wall_ms=rows[0]['wall_ms'],
        warm_median_ms=statistics.median(r['wall_ms'] for r in rows[1:]) if len(rows)>1 else None,
        worst_wall_ms=max(r['wall_ms'] for r in rows),
        all_actions_identical=True,
        max_abs_probability_error=max(r['max_abs_probability_error'] for r in rows))


def benchmark(rounds, reverse=False):
    require(sys.platform == 'darwin', 'macOS physical footprint is required')
    require(1 <= rounds <= 12, 'expected 1..12 rounds')
    inputs = assets()
    require(inputs[str(MODEL.relative_to(ROOT))] == BASE, 'unexpected compact weights')
    order = list(PROFILES)
    if reverse:
        order.reverse()
    host = dict(cpu=sysctl('machdep.cpu.brand_string'), memory_bytes=int(sysctl('hw.memsize')),
                os=platform.platform())
    with TemporaryDirectory(prefix='hu100-range-') as tmp:
        files = {p: Path(tmp)/(p+'.bin') for p in order}
        results = {p: run_worker(p, rounds, files[p]) for p in order}
        count = results['legacy']['rounds'][0]['actions']
        require(10748 <= count <= 10748*9, 'invalid action count')
        with files['legacy'].open('rb') as f:
            reference = f.read(count * RECORD.size)
        require(len(reference) == count*RECORD.size, 'truncated legacy reference')
        for name in order:
            summarize(results[name], files[name], reference)
    require(assets() == inputs, 'benchmark inputs changed during measurement')
    maximum = max(r['summary']['max_abs_probability_error'] for r in results.values())
    return dict(schema='hu100-range-memory-v1', host=host, inputs=inputs,
                scope='One search worker per profile. Full ranges and jam policy only. '
                      'No controller, fallback, cache, solver or wall-time admission gate.',
                fixture_label='AcJd', hole_cards_supplied=False, public=PUBLIC, rounds=rounds,
                pressure_flags={'1': 'normal', '2': 'warning', '4': 'critical, abort'},
                process_order=order, profiles=results, all_actions_identical=True,
                unblocked_combos_per_round=10748, probabilities_per_round=count,
                comparison='Every table, combo and ordered action against legacy round 1',
                max_abs_probability_error=maximum, within_1e_8=maximum <= 1e-8,
                river_test_tolerance=1e-4, passed=maximum <= 1e-4)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--rounds', type=int, default=4)
    parser.add_argument('--reverse', action='store_true')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    try:
        if args.output and args.output.exists():
            raise ValueError('choose a new output file')
        report = benchmark(args.rounds, args.reverse)
        payload = json.dumps(report, indent=2, allow_nan=False)
        if args.output:
            with args.output.open('x') as destination:
                print(payload, file=destination)
            print(json.dumps({k: v['summary'] for k, v in report['profiles'].items()}))
        else:
            print(payload)
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
    sys.exit(0 if report['passed'] else 1)
