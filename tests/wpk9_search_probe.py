"""Fixed-root diagnostics. Terminal controls have no downstream rollout."""
import argparse
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import time
from wepoker9_engine_test import MODES
from wepoker9_search_test import facing
from wpk9_search_test import ENGINE, ENV, four_way


STYLES = ('normal', 'fold', 'call', 'raise', 'mixed')


def roots(ante, mode):
    flop = dict(four_way(ante=ante, mode=mode), hole='JcTh', board='Js8s2d', seat=8)
    flop['actions'] += [[1, 'x'], [2, 'r36'], [7, 'c']]
    yield 'four_way_flop', flop
    stacks = flop['stack'].copy()
    stacks[2] = ante+18+36
    yield 'all_in_flop', dict(flop, stack=stacks)
    river = dict(facing(22, True), mode=mode, continuation='research',
                 rounding='floor', profile=flop['profile'])
    river['stack'][8] = ante+12+22
    yield 'heads_up_turn', dict(river, actions=river['actions'][:11], stack=[600]*9,
                                board='7s4sJd3c', hole='AsTs')
    yield 'river_control', river


def issue(child, q):
    line = json.dumps(q)+'\n'
    start = time.monotonic_ns()
    child.stdin.write(line)
    child.stdin.flush()
    data = child.stdout.readline()
    elapsed = (time.monotonic_ns()-start)/1e6
    result = json.loads(data)
    if 'error' in result or result['action'] not in result['actions']:
        raise RuntimeError(result)
    return dict(elapsed_ms=round(elapsed, 3), reply=result)


def probe(args):
    children = {}
    observations = []
    try:
        for style in STYLES:
            children[style] = subprocess.Popen(
                [ENGINE], env=dict(ENV, WPK9_CONTINUATION=style, WPK9_SEARCH_SCOPE='all'),
                text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            # Warm each process using only a control root. No strategy state
            # persists across decisions, and cold startup is measured separately.
            issue(children[style], dict(four_way(), continuation='blueprint'))
        for regime, ms in [('equal_iterations', 2400), ('equal_budget', args.budget_ms)]:
            for ante in (3, 6):
                for mode in MODES:
                    for name, root in roots(ante, mode):
                        q = dict(root, budget_ms=ms, iterations=args.iterations, seed=args.seed)
                        # Rotate execution order to distribute incidental load.
                        start = len(observations) % len(STYLES)
                        results = {s: issue(children[s], q) for s in STYLES[start:]+STYLES[:start]}
                        baseline = results['normal']['reply']
                        for style, result in results.items():
                            r = result['reply']
                            if r['experiment']['continuation'] != style or r['actions'] != baseline['actions']:
                                raise RuntimeError('style or legal menu mismatch')
                            if name == 'river_control':
                                if any(r['experiment']['rollout_actions']) or r['action'] != baseline['action']:
                                    raise RuntimeError('terminal control changed')
                            elif regime == 'equal_iterations' and r['iterations'] != args.iterations:
                                raise RuntimeError(f'incomplete fixed-count solve for {style}, {name}')
                        observations.append(dict(regime=regime, root=name, request=q, results=results))
    finally:
        for child in children.values():
            child.stdin.close()
            child.stdout.close()
            child.wait()
    return observations


def summarize(observations):
    summary = {}
    for regime in ('equal_iterations', 'equal_budget'):
        sample = [r['results'] for r in observations
                  if r['regime'] == regime and r['root'] != 'river_control']
        summary[regime] = {}
        for style in STYLES:
            rows = [r[style]['reply'] for r in sample]
            summary[regime][style] = dict(
                n=len(rows), adopted=sum(x['experiment']['adopted'] for x in rows),
                changed_from_blueprint=sum(x['experiment']['changed'] for x in rows),
                changed_from_normal=sum(x['action'] != b['normal']['reply']['action']
                                        for x, b in zip(rows, sample)),
                limited=sum(x['limited'] for x in rows),
                median_iterations=statistics.median(x['iterations'] for x in rows),
                median_effective_visits=statistics.median(x['effective_visits'] for x in rows),
                median_ms=statistics.median(r[style]['elapsed_ms'] for r in sample))
    return summary


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--iterations', type=int, default=5408)
    parser.add_argument('--budget-ms', type=int, default=40)
    parser.add_argument('--seed', type=int, default=81001)
    parser.add_argument('--output', type=Path, required=True)
    options = parser.parse_args()
    if options.output.exists():
        parser.error('output already exists')
    options.output.parent.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256(ENGINE.read_bytes()).hexdigest()
    observations = probe(options)
    report = dict(format='wpk9-continuation-probe-v1', engine_sha256=digest,
                  summary=summarize(observations), observations=observations)
    with options.output.open('x') as destination:
        json.dump(report, destination, allow_nan=False, indent=2)
        destination.write('\n')
    print(json.dumps(report['summary'], indent=2))
