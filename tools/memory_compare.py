#!/usr/bin/env python3
"""Compare frozen HU100 v1.1.0 and a local defense engine, one table at a time.

python3 -B tools/memory_compare.py --output .local/memory.json
Use --suite holdout for all 422 archived jams, --limit N for the first N.
Run the opposite order separately with --reverse to check for host load drift.
"""
import argparse
from collections import Counter, defaultdict
import ctypes as ct
import json
import os
from pathlib import Path
import select
import signal
import subprocess
import sys
import time

import performance_gate as gate
import scorecard as sc
from evaluate import require


REFERENCE = 'hu100-v1.1.0'
HOLDOUT = sc.STORE/'holdout'/'hu100-v1.1.0-restore-01'
TOLERANCE = 1e-8
RESOURCE = ('memory_pressure','range_budget','timeout','no_budget','search_failed','stale')
MIB = 1 << 20
INTERVAL = .025 if sys.platform == 'darwin' else .1


class RUsageV0(ct.Structure):
    # Darwin sys/resource.h, RUSAGE_INFO_V0, all counters in bytes here.
    _fields_ = [('uuid', ct.c_uint8 * 16), ('through_wired_size', ct.c_uint64 * 6),
                ('rss', ct.c_uint64), ('footprint', ct.c_uint64),
                ('start', ct.c_uint64), ('exit', ct.c_uint64)]


class Darwin:
    def __init__(self):
        self.lib = ct.CDLL(None)
        self.lib.proc_pid_rusage.argtypes = [ct.c_int, ct.c_int, ct.POINTER(RUsageV0)]
        self.lib.proc_listchildpids.argtypes = [ct.c_int, ct.c_void_p, ct.c_int]
        self.lib.sysctlbyname.argtypes = [ct.c_char_p, ct.c_void_p, ct.POINTER(ct.c_size_t),
                                         ct.c_void_p, ct.c_size_t]

    def pressure(self):
        level = ct.c_int()
        size = ct.c_size_t(ct.sizeof(level))
        if self.lib.sysctlbyname(b'kern.memorystatus_vm_pressure_level', ct.byref(level),
                                 ct.byref(size), None, 0) == 0:
            return level.value

    def __call__(self, pid):
        usage = RUsageV0()
        ids = (ct.c_int * 64)()
        def read(p):
            if self.lib.proc_pid_rusage(p, 0, ct.byref(usage)) != 0:
                return None
            n = self.lib.proc_listchildpids(p, ids, ct.sizeof(ids))
            if n < 0 or n >= len(ids):
                return None
            return usage.rss, usage.footprint, ids[:n]
        return tree_sample(pid, read, self.pressure())


def posix_sample(pid):
    # RSS only on other POSIX hosts. Shared mappings can be counted multiple times.
    ps = subprocess.check_output(['ps', '-axo', 'pid=,ppid=,rss='], text=True, timeout=1)
    rss, children = {}, defaultdict(list)
    for line in ps.splitlines():
        p, parent, kib = map(int, line.split())
        rss[p] = kib * 1024
        children[parent].append(p)
    return tree_sample(pid, lambda p: (rss[p], None, children[p]) if p in rss else None, None)


def tree_sample(root, read, pressure):
    pending, seen, rss, footprint = [root], set(), 0, 0
    while pending:
        pid = pending.pop()
        if pid in seen:
            continue
        seen.add(pid)
        info = read(pid)
        if info is None:  # Worker changed while enumerating. Exclude incomplete snapshots.
            return dict(pressure=pressure, processes=None, rss_mib=None, footprint_mib=None)
        resident, physical, children = info
        pending.extend(children)
        rss += resident
        if physical is None:
            footprint = None
        elif footprint is not None:
            footprint += physical
    return dict(pressure=pressure, processes=len(seen), rss_mib=rss/MIB,
                footprint_mib=footprint/MIB if footprint is not None else None)


def memory(samples):
    def peak(field):
        return max((s[field] for s in samples if s[field] is not None), default=None)
    return dict(samples=len(samples), incomplete=sum(s['processes'] is None for s in samples),
                max_processes=peak('processes'), peak_tree_rss_mib=peak('rss_mib'),
                peak_tree_footprint_mib=peak('footprint_mib'),
                pressure_samples=dict(Counter(str(s['pressure']) if s['pressure'] is not None
                                              else 'unknown' for s in samples)))


def fixtures(suite):
    if suite == 'jams':
        return [(label, query, None) for _, label, query in gate.jam_fixtures()]
    import defense_recheck
    plan, cases = defense_recheck.blocked(HOLDOUT)
    offline = sc.read(sc.ROOT/'reports/hu100-v1.1.0-holdout-offline.json')
    require(plan['id'] == offline['run'] and len(cases) == len(offline['rows']) == 422 and
            sc.digest(HOLDOUT/'checksums.json') == offline['checksums_sha256'], 'holdout changed')
    result = []
    for (query, info, p_call, _), row in zip(cases, offline['rows']):
        require(all(row[k] == info[k] for k in ('opponent', 'seat', 'index')) and
                abs(row['before']-p_call) < TOLERANCE, 'holdout rows out of order')
        label = '{opponent}/{index}/{seat}'.format(**info)
        result.append((label, query, row))
    return result


def decision(reply, state, reference):
    row = gate.validate(reply, state, 'defense')
    require(row['scheduled'] and row['source'] != 'emergency', 'missing normal jam response')
    adopted = row['source'] == 'experimental_dcfr'
    base = reply['baseline'] if adopted else reply['policy']
    before = gate.validate_dist(base, state).get('c', 0.)
    after = dict(reply['policy']).get('c', 0.)
    if reference is not None:
        require(abs(before-reference['before']) < TOLERANCE, 'holdout base probability drift')
        if adopted:
            require(reference['status'] == 'ok' and abs(after-reference['after']) < TOLERANCE,
                    'adopted probability differs from offline solve')
    row.update(p_call_base=before, p_call=after)
    for k in ('base_ms', 'range_ms', 'solve_ms', 'elapsed_ms', 'memory_level', 'memory_reason',
              'search_peak_mib', 'cache_tables', 'hits', 'search_lanes', 'batch_size'):
        if k in reply:
            row[k] = reply[k]
    if reference is not None:
        row['offline_status'] = reference['status']
        row['offline_p_call'] = reference['after']
    return row


def paired(old, new):
    require(len(old) == len(new) > 0 and all(a['label'] == b['label'] for a,b in zip(old,new)),
            'unaligned decisions')
    pairs = list(zip(old,new))
    both = [(a,b) for a,b in pairs if a['eligible'] and b['eligible']]
    def drift(group, key):
        return max((abs(a[key]-b[key]) for a,b in group), default=None)
    return dict(n=len(pairs), max_base_probability_error=drift(pairs,'p_call_base'),
                both_adopted=len(both), max_common_solve_error=drift(both,'p_call'),
                gained=sum(not a['eligible'] and b['eligible'] for a,b in pairs),
                lost=sum(a['eligible'] and not b['eligible'] for a,b in pairs),
                changed_actions=sum(a['action'] != b['action'] for a,b in pairs),
                changed_policies=sum(abs(a['p_call']-b['p_call']) >= TOLERANCE for a,b in pairs),
                max_final_probability_delta=drift(pairs,'p_call'))


def offline_check(rows):
    """Separate availability under a deadline from errors in completed work."""
    expected = [r for r in rows if r['offline_status'] == 'ok']
    adopted = [r for r in rows if r['eligible']]
    return dict(expected_adoptions=len(expected), actual_adoptions=len(adopted),
                deferred_adoptions=dict(Counter(r['status'] for r in expected if not r['eligible'])),
                status_matches=sum(r['status'] == r['offline_status'] for r in rows),
                inconsistent=sum(r['status'] not in RESOURCE and r['status'] != r['offline_status']
                                 for r in rows),
                max_abs_adopted_error=max((abs(r['p_call']-r['offline_p_call']) for r in adopted),
                                          default=None))


def measure(engine, model, cases):
    sampler = Darwin() if sys.platform == 'darwin' else posix_sample
    cmd = [engine, 'batch', '--mode','defense', '--model',model, '--seed',str(gate.SEED),
           '--threads',str(sc.THREADS), '--limit-ms',str(sc.BUDGET)]
    rows, samples = [], []
    load = os.getloadavg()
    start = time.perf_counter()
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, start_new_session=True)
    try:
        for index, (label, q, reference) in enumerate([('cold',gate.COLD[2],None), *cases]):
            require(set(q) == {'button','board','actions','hand'}, 'unexpected engine input field')
            observed = [sampler(proc.pid)]
            if index:
                start = time.perf_counter()
            end = start + gate.DEADLINE_MS/1000
            proc.stdin.write(json.dumps(q).encode()+b'\n')
            proc.stdin.flush()
            # Wait on the response pipe between snapshots. Never poll by sleeping.
            while time.perf_counter() < end:
                if select.select([proc.stdout], [], [], INTERVAL)[0]:
                    break
                observed.append(sampler(proc.pid))
            reply = gate.read_reply(proc.stdout, end)
            ms = 1000*(time.perf_counter()-start)
            observed.append(sampler(proc.pid))
            samples.extend(observed)
            state = gate.replay(q)
            if index:
                row = decision(reply, state, reference)
            else:
                row = gate.validate(reply, state, 'defense')
                require(row['source'] == 'river_v3', 'failed warmup')
            row.update(label=label, street=state['street'], wall_ms=ms, memory=memory(observed),
                       pressure_before=observed[0]['pressure'], pressure_after=observed[-1]['pressure'])
            rows.append(row)
            if index and index % 50 == 0:
                print(f'completed {index}/{len(cases)}', file=sys.stderr, flush=True)
        proc.stdin.close()
        require(proc.wait(timeout=3) == 0, 'unclean engine exit')
        os.set_blocking(proc.stdout.fileno(), False)
        require(os.read(proc.stdout.fileno(),1) == b'', 'unexpected extra output or open pipe')
    finally:
        if proc.poll() is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=3)
        proc.stdin.close()
        proc.stdout.close()
    warm = rows[1:]
    summary = gate.summarize(warm)
    summary.update(fallbacks=len(warm)-summary['adopted'],
                   solved=sum(r['status'] in ('ok','risk_rejected','iteration_limit') for r in warm),
                   resource_fallbacks=sum(r['status'] in RESOURCE for r in warm),
                   memory=memory(samples), cold_ms=rows[0]['wall_ms'],
                   pressure_at_request=dict(Counter(str(r['pressure_before']) if r['pressure_before']
                                                    is not None else 'unknown' for r in warm)))
    if 'offline_status' in warm[0]:
        summary['offline'] = offline_check(warm)
    return dict(load_before=load, load_after=os.getloadavg(), summary=summary, rows=rows)


def compare(args):
    snap = sc.version(REFERENCE)
    reference = sc.VERSIONS/REFERENCE
    model = reference/sc.MODEL
    engines = dict(old=reference/sc.ENGINE, new=args.candidate.resolve())
    identity = sc.read(sc.ROOT/'versions'/REFERENCE/'release.json')
    require(identity['mode'] == snap['mode'] == 'defense' and
            identity['engine_sha256'] == snap['files'][sc.ENGINE] and
            identity['model_sha256'] == snap['files'][sc.MODEL] == sc.BASE, 'invalid reference')
    cases = fixtures(args.suite)
    if args.limit is not None:
        require(1 <= args.limit <= len(cases), 'invalid prefix size')
        cases = cases[:args.limit]
    order = ['new','old'] if args.reverse else ['old','new']
    inputs = dict(model=model, runtime=sc.ROOT/sc.ORT, old_runtime=reference/sc.ORT, **engines)
    hashes = {k:sc.digest(path) for k,path in inputs.items()}
    require(hashes['runtime']==hashes['old_runtime']==snap['files'][sc.ORT], 'runtime mismatch')
    protocol = dict(schema='hu100-memory-compare-v1', mode='defense', seed=gate.SEED,
                    threads=sc.THREADS, limit_ms=sc.BUDGET, suite=args.suite, n=len(cases),
                    input_sha256=gate.fingerprint([(k,q) for k,q,_ in cases]),
                    sample_interval_ms=INTERVAL*1000, complex_lt_ms=gate.COMPLEX_MS,
                    deadline_ms=gate.DEADLINE_MS, probability_tolerance=TOLERANCE,
                    scripts=sc.hashed(sc.ROOT,['tools/memory_compare.py','tools/performance_gate.py']))
    results = dict(started=sc.now(), host=gate.host(), order=order, sha256=hashes,
                   protocol=protocol, protocol_sha256=gate.fingerprint(protocol),
                   scope='Serial independent jams after one cold request per engine. Tree peaks '
                         'include startup, sampled at boundaries and while waiting. RSS includes '
                         'shared mappings. Pressure is host-wide. No claim of peak coverage or strength.')
    for side in order:
        print('running', side, len(cases), file=sys.stderr, flush=True)
        results[side] = measure(engines[side],model,cases)
    require(hashes == {k:sc.digest(path) for k,path in inputs.items()}, 'engine, model or runtime changed')
    stats = paired(results['old']['rows'][1:],results['new']['rows'][1:])
    stats['base_matches'] = stats['max_base_probability_error'] < TOLERANCE
    error = stats['max_common_solve_error']
    stats['common_solves_match'] = error < TOLERANCE if error is not None else None
    failures = []
    for side in order:
        s = results[side]['summary']
        mem = s['memory']
        if s['ge_3000'] or s['cold_ms'] > gate.DEADLINE_MS:
            failures.append(side+'/latency')
        field = 'peak_tree_footprint_mib' if sys.platform == 'darwin' else 'peak_tree_rss_mib'
        if not mem[field] or mem[field] > gate.MAX_MIB:
            failures.append(side+'/memory')
        if s.get('offline',{}).get('inconsistent'):
            failures.append(side+'/offline_policy')
    new = results['new']['summary']
    # A fallback-only engine can look fast and tiny. A full run must
    # demonstrate that at least one actual search policy was served.
    if args.limit is None and not new['adopted']:
        failures.append('new/no_adoptions')
    mem = new['memory']
    if (sys.platform == 'darwin' and set(mem['pressure_samples']) == {'2'} and
            (mem['peak_tree_footprint_mib'] or 0) >= 512):
        failures.append('new/warning_footprint')
    if not stats['base_matches'] or stats['common_solves_match'] is False:
        failures.append('policy_drift')
    results.update(comparison=stats, failures=failures, completed=sc.now())
    return results


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--output', required=True, type=Path)
    p.add_argument('--candidate', type=Path, default=sc.ROOT/sc.ENGINE)
    p.add_argument('--suite', choices=['jams','holdout'], default='jams')
    p.add_argument('--limit', type=int, help='first N fixtures, in predeclared order')
    p.add_argument('--reverse', action='store_true', help='run the candidate first')
    args = p.parse_args()
    try:
        with args.output.open('x') as f:
            report = compare(args)
            json.dump(report, f, indent=2, allow_nan=False)
            f.write('\n')
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as exc:
        p.error(str(exc))
    print(json.dumps(dict(comparison=report['comparison'], failures=report['failures'],
                          **{k:report[k]['summary'] for k in report['order']}), allow_nan=False))
    return int(bool(report['failures']))


if __name__ == '__main__':
    sys.exit(main())
