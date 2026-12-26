#!/usr/bin/env python3
"""Verify a locked terminal-defense holdout and emit a read-only strength review.

.local/cfr-env/bin/python -B tools/strength_review.py --candidate hu100-v1.2.0 \
    .local/bench/holdout/hu100-v1.2.0-strength-01 > review.json

Keep the output outside the checksummed folder. No hands are played here.
"""
import argparse
from array import array
from collections import Counter
import json
import math
from pathlib import Path
import statistics

import defense_holdout as holdout
import defense_validation as dv
from evaluate import CFR_DIGEST, CFR_RELEASE, describe, records, require
import scenarios
import scorecard as sc

SIDES = ('new', 'old')
GROUPS = ('no_action', 'exact_only', 'translated_no_uniform', 'any_uniform')


def identities(plan, candidate):
    """Verify release lineage, frozen binaries, reference identity and run inputs."""
    require(plan['profile'] == 'holdout' and plan['rules'] == sc.RULES
            and set(plan['versions']) == set(SIDES)
            and plan['budget_ms'] == sc.BUDGET and plan['threads'] == sc.THREADS
            and plan['family'] == {k: sc.FAMILY[k] for k in plan['opponents']}
            and len(set(plan['family'].values())) == len(plan['opponents'])
            and plan['bootstrap'] == 2000 and plan['alpha'] == .05,
            'unexpected holdout design')
    cards = {}
    for side, name, mode in [('new', candidate, 'defense'), ('old', scenarios.FIRST, 'base')]:
        v = plan['versions'][side]
        require(v['name'] == name and v['mode'] == mode, 'different locked version')
        card = scenarios.resolve(2, sc.RULES, name)
        require(card['id'] == name and card['mode'] == mode
                and card['engine_sha256'] == v['files'][sc.ENGINE]
                and card['model_sha256'] == v['files'][sc.MODEL] == sc.BASE
                and v['files'][sc.OPPONENT] == sc.BASE, 'wrong release or model')
        cards[side] = dict(id=name, engine_sha256=card['engine_sha256'],
                           model_sha256=sc.BASE, inventory_sha256=card['inventory_sha256'])
    require(plan['versions']['old'] == sc.read(sc.ROOT/'reports/hu100-v1-manifest.json')
            and plan['versions']['new']['opponent_sources'] == plan['versions']['old']['opponent_sources'],
            'permanent baseline or opponent drift')
    holdout.checks(plan)
    return cards


def cfr_group(trace):
    modes = {e['mode'] for e in trace}
    require(modes <= {'exact', 'translated', 'uniform'}, 'unknown CFR trace')
    if 'uniform' in modes:
        return 'any_uniform'
    if 'translated' in modes:
        return 'translated_no_uniform'
    return 'exact_only' if modes else 'no_action'


def group_summary(counts, net):
    """Ratio-of-totals descriptive interval using a whole-deal linearization.

    Contributions always use *all* paired hands as denominator and sum to the
    all-hands result. The conditional rate uses the hands in this group only.
    A hand can be in the group in one orientation and out in the other.
    """
    n = len(counts)
    require(n and len(net) == n, 'unaligned CFR columns')
    hands = sum(counts)
    deals = sum(bool(c) for c in counts)
    chips = sum(net)
    rate = chips/hands if hands else None
    ci = None
    if deals >= 2:
        residual = [(y-rate*c)*n/hands for c, y in zip(counts, net)]
        ci = [rate+v for v in describe(residual)['t95']]
    return dict(hands=hands, contributing_deals=deals, net_chips=chips, bb100=rate,
                conditional_t95=ci, contribution_bb100=chips/(2*n))


def cfr_summary(groups, totals):
    result = {}
    for group, (counts, new, old) in groups.items():
        result[group] = {key: group_summary(counts, values) for key, values in
                         [('new', new), ('old', old), ('delta', [x-y for x, y in zip(new, old)])]}
    for side in SIDES:
        require(sum(g[side]['hands'] for g in result.values()) == 2*len(totals[side])
                and sum(g[side]['net_chips'] for g in result.values()) == 2*sum(totals[side]),
                'CFR group reconciliation failed')
    return result


def rates(columns):
    """Each input column contains exactly one two-seat mean per independent deal."""
    require(len({len(col) for col in columns.values()}) == 1, 'unaligned deal columns')
    result = {key: describe(col) for key, col in columns.items()}
    for prefix in ('', 'rb_'):
        result[prefix+'delta'] = describe([a-b for a, b in
                                           zip(columns[prefix+'new'], columns[prefix+'old'])])
    return result


def augment(row, columns, published):
    for key, summary in rates(columns).items():
        # Reconcile both the replay and published sampled figures. Do not
        # subtract two independent confidence intervals to estimate a delta.
        for source in (row, published):
            if key in source:
                other = source[key]
                require(len(other['t95']) == 2 and all(abs(x-y) < 1e-8 for x, y in
                            zip([summary['mean'], *summary['t95']], [other['mean'], *other['t95']])),
                        'inconsistent paired estimate: '+key)
        row.setdefault(key, summary)


def collect(folder, name, signs, row, published):
    """The replay has already verified both log streams, including their traces."""
    n = len(signs)
    cols = {key: array('d') for key in ('new', 'old', 'rb_new', 'rb_old')}
    groups = {k: (bytearray(n), array('i', [0])*n, array('i', [0])*n)
              for k in GROUPS} if name == 'cfr' else {}
    lookups = Counter()
    scheduled = []
    for j, side in enumerate(SIDES):
        times = []
        with (folder/side/(name+'.jsonl')).open() as f:
            stream = records(f)
            next(stream)
            for index, sign in enumerate(signs):
                record = next(stream)
                require(record['index'] == index, 'out-of-order log')
                net = rb = 0.
                for seat, hand in enumerate(record['new']):
                    net += hand['net']
                    jam = dv.replay(hand, seat, sign)
                    if jam is None:
                        rb += hand['net']
                    else:
                        fold, call = jam
                        rb += fold + dv.call_probability(hand)*(call-fold)
                        if side == 'new':
                            scheduled.append(hand['decisions'][-1][3])
                    times.extend(t[3] for t in hand['decisions'])
                    if groups:
                        trace = hand['cfr_trace']
                        group = groups[cfr_group(trace)]
                        if side == 'new':
                            group[0][index] += 1
                            lookups.update(e['mode'] for e in trace)
                        group[1+j][index] += hand['net']
                cols[side].append(net/2)
                cols['rb_'+side].append(rb/2)
            footer = next(stream)
            runtime = footer['new_stats']
            require(next(stream, None) is None and runtime == {k: v for k, v in
                    published['runtime'][side].items() if k != 'cfr'}
                    and runtime['decisions'] == len(times) and runtime['max_ms'] == max(times)
                    and runtime['ge_3s'] == sum(t >= 3000 for t in times)
                    and runtime['gt_10s'] == sum(t > 10000 for t in times)
                    and runtime['emergencies'] == 0, 'inconsistent or emergency runtime')
            row.setdefault('runtime', {})[side] = dict(runtime, elapsed_s=footer['elapsed_s'])
    augment(row, cols, published)
    if groups:
        row['cfr'] = dict(release=CFR_RELEASE, sha256=CFR_DIGEST, lookups=lookups,
                          groups=cfr_summary(groups, cols))
    return cols, scheduled


def latency(times):
    times = sorted(times)
    return dict(n=len(times), p95_ms=times[math.ceil(.95*len(times))-1] if times else None,
                max_ms=max(times, default=None))


def review(folder, candidate):
    index = sc.digest(folder/'checksums.json')
    report = sc.verify(folder)
    plan = report['plan']
    require(report['completed'] and report['verdict'] == 'exploratory' and report['probe'] is None,
            'expected completed exploratory holdout')
    cards = identities(plan, candidate)
    names = plan['opponents']
    require({p.relative_to(folder) for p in folder.rglob('*.jsonl')} ==
            {Path(side)/(name+'.jsonl') for side in SIDES for name in names}, 'unexpected logs')
    source = report['panel']
    panel = dv.panel(folder, plan, source)
    signs = [dv.showdown(dv.deal(int(plan['seed']), i)) for i in range(plan['deals'])]
    opponents = []
    times = []
    for name in names:
        row = panel['opponents'][name]
        cols, scheduled = collect(folder, name, signs, row, source['opponents'][name])
        require(len(scheduled) == row['scheduled'], 'jam count mismatch')
        row['jam_latency'] = latency(scheduled)
        opponents.append(cols)
        times.extend(scheduled)
    combined = {k: list(map(statistics.fmean, zip(*(x[k] for x in opponents))))
                for k in opponents[0]}
    augment(panel['overall'], combined, {'delta': source['equal_family_mean']})
    panel['overall']['jam_latency'] = latency(times)
    require(report == sc.verify(folder) and index == sc.digest(folder/'checksums.json'),
            'evidence changed during validation')
    return dict(schema='hu100-strength-review-v1', verified=True, run_id=plan['id'],
                candidate=candidate, reference=scenarios.FIRST, releases=cards, rules=sc.RULES,
                checksums_sha256=index, planned=plan['planned'], completed=report['completed'],
                panel=panel, hands_both_versions=source['hands'], verdict='exploratory',
                units='bb/100 for means and intervals, BB per paired deal for SD, chips for totals',
                pairing='new minus old, average seats within deal, then equal opponents at common deal index',
                rb_scope='Only hero terminal river jam call/fold is integrated, conditional on realized cards, history and runtime',
                cfr_scope='Post-play lookup groups. Conditional t95 uses a deal-cluster ratio approximation. Contributions use all hands.',
                intervals='Pointwise descriptive paired t95. Few changed deals, correlated load or sparse groups limit interpretation.',
                scope='Replays legal actions, traces and settlement. Does not recompute policy inference or certify promotion.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--candidate', required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(review(args.folder, args.candidate), indent=2, allow_nan=False))
    except (ValueError, OSError, KeyError, TypeError, IndexError, StopIteration, ArithmeticError) as exc:
        parser.error(str(exc))
