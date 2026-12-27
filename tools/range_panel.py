#!/usr/bin/env python3
"""Generate, verify and score both predeclared HU100 range reconstruction panels."""
import argparse
from collections import Counter
import io
import json
from pathlib import Path
from statistics import fmean
import subprocess

from evaluate import describe, finite, load, records, require
from scorecard import BASE, ENGINE, OPPONENT, RULES, digest

SEEDS = dict(river='2286501598593287257', maniac='252299000461472381')
METHODS = ('linear', 'nearest', 'posterior', 'harmonic')
PANEL = 'build/range_panel'
PROTOCOL = 'reports/hu100-range-01-protocol.md'


def worst(method):
    return max(method['low_bound_pct'], method['high_bound_pct'])


def validate(row, script):
    lo, x, hi = row['amounts']
    event = row['index']
    require(type(event) is int and 0 <= event < len(row['actions']), 'invalid index')
    require(0 < lo < x < hi and row['actions'][event] == f'r{x}', 'invalid masked action')
    require(row['button'] == 0 and row['actor'] in (0, 1) and 0 <= row['street'] <= 2
            and (not script or row['actor'] == 0), 'wrong actor or street')
    require(abs(row['linear_weight'] - (hi-x)/(hi-lo)) < 1e-12
            and 0 < row['harmonic_weight'] < row['linear_weight'], 'invalid weights')
    lower, upper = row['reference_value_bb']
    pot = row['pot_bb']
    require(0 < pot < 200 and -100 <= lower <= upper <= 100 and
            (upper-lower)*50/pot <= .100001, 'invalid reference interval')
    methods = row['methods']
    require(set(methods) == set(METHODS), 'missing method')
    for m in methods.values():
        require(all(finite(v) for v in m.values()) and 0 <= m['tv'] <= 1+1e-9
                and 0 <= m['gap_pct'] <= .1 and lower-1e-8 <= m['br_bb'] <= 100
                and min(m['low_bound_pct'], m['high_bound_pct']) >= -1e-6, 'invalid method')
    best = min(METHODS, key=lambda name: worst(methods[name]))
    require(row['choice'] == best, 'selection violates endpoint rule')
    require(abs(methods[best]['br_bb'] - row['direct_br_bb']) < 1e-8
            and lower-1e-8 <= row['projected_br_bb'] <= 100, 'BR cross-check failed')


def outside_segment(row):
    """A one-sided numerical witness, evaluated only after selecting the policy.

    For fixed defense, the attacker's BR value is affine in their compatible
    prior. The game value is concave, so the BR loss is convex on this segment.
    If a lower bound on the loss exceeds both endpoint upper bounds, the
    reference prior cannot be on that segment. No converse is implied.
    """
    method = row['methods'][row['choice']]
    lower = 100*(row['direct_br_bb']-row['reference_value_bb'][1])/row['pot_bb']
    return lower > worst(method) + 1e-5


def summarize(rows, script):
    require(len(rows) == 32 and [r['deal'] for r in rows] == sorted({r['deal'] for r in rows})
            and 0 <= rows[0]['deal'] <= rows[-1]['deal'] < 1024, 'invalid panel size or order')
    for r in rows:
        validate(r, script)
    data = {}
    for name in (*METHODS, 'selected'):
        values = [r['methods'][r['choice'] if name == 'selected' else name] for r in rows]
        diff = [(v['br_bb']-r['methods']['linear']['br_bb'])*100/r['pot_bb'] for v, r in zip(values, rows)]
        worst_index = max(range(len(rows)), key=diff.__getitem__)
        data[name] = dict(mean_tv=fmean(v['tv'] for v in values), mean_bound_pct=fmean(map(worst, values)),
                          mean_delta_pp=fmean(diff), better=sum(x < -1e-8 for x in diff),
                          worse=sum(x > 1e-8 for x in diff), largest_delta_pp=max(diff),
                          largest_delta_deal=rows[worst_index]['deal'])
        if name == 'selected':
            data[name]['simultaneous95_pp'] = describe(diff, 2)['simultaneous95']
    projected = [(r['direct_br_bb']-r['projected_br_bb'])*100/r['pot_bb'] for r in rows]
    return dict(methods=data, posthoc_outside_deals=[r['deal'] for r in rows if outside_segment(r)],
                choices=dict(Counter(r['choice'] for r in rows)),
                by_street=dict(Counter(str(r['street']) for r in rows)),
                vs_projected=dict(mean_delta_pp=fmean(projected), better=sum(x < -1e-8 for x in projected),
                                  worse=sum(x > 1e-8 for x in projected), largest_delta_pp=max(projected)))


def score(folder, name, seed, generate):
    log = folder / (name+'.jsonl')
    output = folder / (name+'.panel')
    if generate:
        subprocess.run([ENGINE, 'arena', '--mode', 'base', '--model', OPPONENT, '--opponent', name,
                        '--threads', '2', '--deals', '1024', '--seed', seed, '--output', log],
                       check=True, stdout=subprocess.DEVNULL)
    subprocess.run(['build/mine', log], check=True, stdout=subprocess.DEVNULL)
    cfg, opponent, _, info = load(log)
    require(opponent == name and cfg['mode'] == 'base' and cfg['seed'] == seed and cfg['deals'] == 1024
            and cfg['threads'] == 2 and cfg['offset'] == 0 and cfg['model_sha256'] == BASE
            and not info['runtime']['new']['emergencies'], 'wrong arena')
    if name == 'river':
        require(info['opponent_sha256'] == BASE, 'wrong opponent')
    if generate:
        with output.open('x') as f:
            subprocess.run([PANEL, OPPONENT, log, name], stdout=f, check=True)
    with output.open() as f:
        head, *rows = records(f)
    require(head['panel'] == name and head['count'] == 32 <= head['eligible'] <= 1024, 'invalid cohort')
    # Replay public histories, including card dealing and exact bracket selection.
    check = subprocess.check_output([PANEL, OPPONENT, log, name, '--selection'], text=True)
    expected, *selection = records(io.StringIO(check))
    require(expected == head and len(rows) == len(selection) == 32, 'selection size mismatch')
    for row, public in zip(rows, selection):
        require(all(row[k] == v for k, v in public.items()), 'public cohort mismatch')
    return dict(seed=seed, eligible=head['eligible'], summary=summarize(rows, name == 'maniac'), cases=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--score-only', action='store_true', help='validate and summarize existing raw results')
    args = parser.parse_args()
    if not args.score_only:
        args.folder.mkdir(parents=True, exist_ok=False)
    require(digest(Path(OPPONENT)) == BASE, 'wrong model')
    panels = {k: score(args.folder, k, seed, not args.score_only) for k, seed in SEEDS.items()}
    passed = all(p['summary']['methods']['selected']['simultaneous95_pp'][1] < 0 for p in panels.values())
    report = dict(schema='hu100-range-01', rules=RULES, protocol_sha256=digest(Path(PROTOCOL)),
                  model_sha256=BASE, panels=panels, both_improved=passed)
    print(json.dumps(report, allow_nan=False, indent=2))


if __name__ == '__main__':
    main()
