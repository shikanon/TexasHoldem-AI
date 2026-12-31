"""Independently replay the paired follow-up. Local ledgers are required."""
from collections import defaultdict, Counter
from pathlib import Path
import sys

from wpk2_recalibrated_audit import (
    BASE, manifest, blocks, check, session, contrast, collect, timing,
    arm_stats, compare, compact,
)


def audit(folder, references):
    used, prior = set(), {}
    for previous in references:
        c, result = manifest(previous)
        size = len(used)
        for _ in blocks(previous, c, result, used):
            pass
        prior[previous.name] = len(used)-size
    size = len(used)
    c, result = manifest(folder)
    check(c['lineups'] == ['Transfer', 'Pulse'] and c['blocks'] == 27 and
          c['rotations'] == 1 and c['balance'] == 'carry' and c['seed'] == 982145531 and
          c['hands'] == 500 and c['switch_at'] == 300 and c['room_ids'] == [0],
          'unexpected follow-up')
    scores, ids = result['scores'], list(c['arms'])
    ranges = {'all': 0, 'post': c['switch_at']}
    earnings, times, counters = defaultdict(list), defaultdict(list), defaultdict(Counter)
    verified = 0
    for b, panels, deals, cards in blocks(folder, c, result, used):
        for p in panels:
            for arm, (row,) in p['results'].items():
                net = session(row, p, c, b % 9, deals, cards)
                collect(row, counters[arm], times[arm])
                verified += len(net)
                for key, cut in ranges.items():
                    earnings[arm, p['label'], key].append(sum(net[cut:]))
    check(result['verified'] == verified == 81000, 'missing replays')
    for arm in ids:
        metrics = timing(counters[arm], times[arm], c['budget_ms'])
        observed = scores['timing'][arm]
        compare({k: v for k, v in metrics.items() if k in observed}, observed, 'timing.'+arm)
    direct = {}
    for label in ['both', *c['lineups']]:
        tables = c['lineups'] if label == 'both' else [label]
        direct[label] = {}
        for key, cut in ranges.items():
            w = (scores if label == 'both' else scores['panels'][label])[key]
            length = len(tables)*(c['hands']-cut)
            rows = {arm: list(map(sum, zip(*(earnings[arm, g, key] for g in tables)))) for arm in ids}

            def paired(a, b):
                return contrast([x-y for x, y in zip(rows[a], rows[b])], length)

            for arm in ids:
                compare(arm_stats(rows[arm], length), w['arms'][arm], label+'.'+key+'.'+arm)
                if arm != 'online':
                    compare(paired('online', arm), w['delta'][arm], label+'.'+key+'.delta.'+arm)
            direct[label][key] = paired('calibrated', 'active')
    return dict(verified=verified, distinctDeals=len(used)-size, disjointFrom=prior,
                calibratedVsActive=direct)


if __name__ == '__main__':
    names = sys.argv[1:]
    check(names and all(Path(n).name == n and n not in ('.', '..') for n in names),
          'expected FOLLOWUP [PRIOR ...]')
    print(compact(audit(BASE/names[0], [BASE/name for name in names[1:]])))

