#!/usr/bin/env python3
"""Verify two new HU100 logs and compare single-seat river best responses.

Run after generating each 1,024-deal arena log with the seeds below. Only
the first 16 eligible roots per panel are evaluated. The three distinct
comparisons share a 95% Bonferroni family, paired by root. Deltas below zero
favor the candidate. No conversion to whole-game win rates is valid.
"""
import argparse
import io
import json
from pathlib import Path
from statistics import fmean
import subprocess

from evaluate import describe, finite, load, records, require
from scorecard import BASE, OPPONENT, RULES, digest

SEEDS = dict(river='527193480011', maniac='72402863103')
BINARY = 'build/multi_audit'
N = 16


def validate(r, script):
    require(r['button'] == 0 and r['defender'] == int(script) and
            r['old_source'] == ('projected_model' if script else 'robust'), 'wrong scenario')
    if script:
        hit = r['outside']
        low, amount, high = hit['amounts']
        require(0 < low < amount < high and hit['street'] in (0, 1, 2) and
                0 <= hit['index'] < len(r['actions']) and r['actions'][hit['index']] == f'r{amount}',
                'invalid off-menu prefix')
    else:
        require(r['outside'] is None and r['old_br_bb'] == r['linear']['br_bb'] and
                abs(r['linear']['joint_tv']) < 1e-8, 'native prior drift')
    pot = r['pot_bb']
    lo, hi = r['value_bounds_bb']
    require(0 < pot < 200 and -100-1e-7 <= lo <= hi+1e-8 <= 100+1e-7 and
            (hi-lo)*50/pot <= .100001, 'invalid game-value bounds')
    require(type(r['selected']) is bool and len(r['pressure_minus_nominal_pp']) == 3 and
            all(finite(v) for v in r['pressure_minus_nominal_pp']), 'invalid choice diagnostics')
    nominal, tempered, coarse = r['pressure_minus_nominal_pp']
    require(r['selected'] == (nominal <= .15 and max(tempered, coarse) < 0),
            'choice disagrees with pre-guard bounds')
    if not r['selected']:
        require(r['multi'] == r['linear'], 'rejected blend changed the deployed plan')
    if not script:
        # The River scoring prior coincides with the nominal one.
        gap = 100*(r['multi']['pre_guard_br_bb']-r['linear']['pre_guard_br_bb'])/pot
        require(abs(gap-(nominal if r['selected'] else 0.)) < 1e-6,
                'nominal single-seat BR cross-check failed')
    require(lo-1e-7 <= r['old_br_bb'] <= 100+1e-7, 'invalid reference BR')
    for mode in ('multi', 'linear'):
        m = r[mode]
        require(all(finite(v) for v in m.values()) and lo-1e-7 <= m['br_bb'] <= 100+1e-7 and
                lo-1e-7 <= m['pre_guard_br_bb'] <= 100+1e-7 and
                0 <= m['joint_tv'] <= 1+1e-8 and 0 <= m['solve_gap_pct'] <= .10 and
                0 < m['iterations'] <= 3200 and 0 <= m['guard_mix'] <= 1 and
                0 <= m['guard_bound_pct'] <= .01, 'invalid solve')
        if script:
            require(m['guard_mix'] == m['guard_bound_pct'] == 0, 'BB cannot face opening shove')
        if not m['guard_mix']:
            require(abs(m['br_bb']-m['pre_guard_br_bb']) < 1e-7, 'BR cross-check failed')


def compare(rows, against):
    reference = [r['old_br_bb'] if against == 'old' else r['linear']['br_bb'] for r in rows]
    bb = [r['multi']['br_bb']-v for r, v in zip(rows, reference)]
    diff = [100*x/r['pot_bb'] for x, r in zip(bb, rows)]
    paired = describe(diff, 3)
    return dict(mean_delta_pp=paired['mean'], simultaneous95_pp=paired['simultaneous95'],
                mean_delta_bb_per_root=fmean(bb),
                better=sum(x < -1e-8 for x in diff), worse=sum(x > 1e-8 for x in diff),
                regressions=[dict(deal=r['deal'], delta_pp=x) for r, x in zip(rows, diff) if x > 1e-8])


def summarize(rows, script):
    require(len(rows) == N and [r['deal'] for r in rows] == sorted({r['deal'] for r in rows})
            and 0 <= rows[0]['deal'] <= rows[-1]['deal'] < 1024, 'invalid sample order or size')
    for r in rows:
        validate(r, script)
    loss_bounds = {}
    for method in ('multi', 'linear', 'old'):
        values = [r['old_br_bb'] if method == 'old' else r[method]['br_bb'] for r in rows]
        loss_bounds[method] = [
            fmean(max(0, v-r['value_bounds_bb'][i])*100/r['pot_bb'] for v, r in zip(values, rows))
            for i in (1, 0)]
    return dict(count=N, pressure_selected=sum(r['selected'] for r in rows),
                mean_security_loss_bounds_pct=loss_bounds,
                mean_joint_tv={k: fmean(r[k]['joint_tv'] for r in rows) for k in ('multi', 'linear')},
                vs_old=compare(rows, 'old'), vs_linear=compare(rows, 'linear'))


def panel(folder, name, seed, verify):
    log, out = folder/(name+'.jsonl'), folder/(name+'.multi.jsonl')
    subprocess.run(['build/mine', log], stdout=subprocess.DEVNULL, check=True)
    cfg, opponent, _, info = load(log)
    require(opponent == name and cfg['mode'] == 'base' and cfg['seed'] == seed and
            cfg['threads'] == 2 and cfg['deals'] == 1024 and cfg['offset'] == 0 and
            not info['runtime']['new']['emergencies'] and cfg['model_sha256'] == BASE and
            (name != 'river' or info['opponent_sha256'] == BASE), 'wrong log')
    cmd = [BINARY, OPPONENT, log, name]
    if not verify:
        with out.open('x') as f:
            subprocess.run(cmd, check=True, stdout=f)
    with out.open() as f:
        head, *rows = records(f)
    reproduced = subprocess.check_output(cmd+['--selection'], text=True)
    check, *roots = records(io.StringIO(reproduced))
    require(head == check and head['panel'] == name and head['count'] == len(rows) == len(roots) == N
            and N <= head['eligible'] <= 1024, 'wrong selection')
    for row, root in zip(rows, roots):
        require(all(row[k] == v for k, v in root.items()), 'replay mismatch')
    return dict(seed=seed, eligible=head['eligible'], log_sha256=digest(log), raw_sha256=digest(out),
                summary=summarize(rows, name == 'maniac'), cases=rows)


def self_test():
    def make(i):
        m = dict(br_bb=.2, pre_guard_br_bb=.2, joint_tv=0., solve_gap_pct=.1,
                 iterations=80, guard_mix=0., guard_bound_pct=0.)
        return dict(button=0, defender=0, deal=i, outside=None, pot_bb=8.,
                    linear=m, old_br_bb=.2, old_source='robust', selected=True,
                    multi=dict(m, br_bb=.16, pre_guard_br_bb=.16),
                    value_bounds_bb=[.1, .11], pressure_minus_nominal_pp=[-.5, -.01, -.02])
    rows = [make(i) for i in range(N)]
    result = summarize(rows, False)
    require(abs(result['vs_old']['mean_delta_pp']+.5) < 1e-8 and
            result['vs_linear']['better'] == N and result['vs_old']['simultaneous95_pp'][1] < 0,
            'incorrect paired units')
    for test in (rows[:-1], rows[::-1], rows[:-1]+[rows[0]], rows[:-1]+[dict(rows[-1], selected=1)],
                 rows[:-1]+[dict(rows[-1], pressure_minus_nominal_pp=[-.5, 0, -.2])],
                 rows[:-1]+[dict(rows[-1], old_br_bb=.1)]):
        try:
            summarize(test, False)
        except ValueError:
            continue
        raise AssertionError('invalid panel accepted')
    print('Multi-range paired interval, units, replay shape and corruption checks passed')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path, nargs='?')
    parser.add_argument('--score-only', action='store_true')
    parser.add_argument('--self-test', action='store_true')
    args = parser.parse_args()
    if args.self_test:
        self_test()
        return
    require(args.folder and args.folder.is_dir() and digest(Path(OPPONENT)) == BASE, 'need logs and model')
    panels = {k: panel(args.folder, k, v, args.score_only) for k, v in SEEDS.items()}
    report = dict(schema='hu100-multi-audit-v1', rules=RULES, model_sha256=BASE,
                  scope='Offline restricted river attacker BR. Lower is better. No whole-game inference.',
                  inference='Three paired t comparisons with simultaneous 95% Bonferroni intervals. '
                            'On River, old and linear coincide. On maniac, old is projected, not a live EV.',
                  panels=panels)
    print(json.dumps(report, allow_nan=False, indent=2))


if __name__ == '__main__':
    main()
