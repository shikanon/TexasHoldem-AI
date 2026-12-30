"""Compare candidate support on fixed nodes. These counts are not reach rates."""
import argparse
import json
from pathlib import Path
import statistics
from wepoker9_engine_test import MODES
from wpk9_search_test import batch, blueprint


def scenarios():
    folds = [[s, 'f'] for s in range(2, 8)]
    yield 'utg', 2, [], 100
    yield 'button', 8, folds, 100
    yield 'bb_vs_utg_r15', 1, [[2, 'r15'], *folds[1:], [8, 'f'], [0, 'f']], 100
    yield 'bb_vs_utg_r18', 1, [[2, 'r18'], *folds[1:], [8, 'f'], [0, 'f']], 100
    yield 'bb_vs_button_r18', 1, [*folds, [8, 'r18'], [0, 'f']], 100
    yield 'button_isolation', 8, [[2, 'c'], *folds[1:]], 100
    yield 'button_squeeze', 8, [[2, 'r18'], *folds[1:-1], [7, 'c']], 100
    yield 'utg_vs_three_bet', 2, [[2, 'r15'], *folds[1:], [8, 'r45'], [0, 'f'], [1, 'f']], 100
    yield 'short_utg', 2, [], 20


def report(path):
    ranks = '23456789TJQKA'
    holes = [a+'s'+b+('s' if i > j else 'd')
             for i, a in enumerate(ranks) for j, b in enumerate(ranks)]
    queries = [blueprint(ante=ante, mode=mode, actions=actions, seat=seat, hole=hole, stack=[depth*6]*9)
               for _, seat, actions, depth in scenarios()
               for ante in (3, 6) for mode in MODES for hole in holes]
    rows = iter(batch(*queries, model=path))
    counts = {}
    for label, *_ in scenarios():
        counts[label] = []
        for panel in range(6):
            block = [next(rows) for _ in holes]
            if not all(r['panel'] == panel and r['action'] in r['actions'] for r in block):
                raise ValueError('panel or menu mismatch')
            support = [r['refinement']['visits'] for r in block]
            combos = sum(6 if h[0] == h[2] else 4 if h[1] == h[3] else 12
                         for h, n in zip(holes, support) if n)
            counts[label].append(dict(classes=sum(n > 0 for n in support), combos=combos,
                                      median_visits=statistics.median(support), at_least_32=sum(n >= 32 for n in support)))
    return dict(file=str(path), version=block[0]['refinement']['version'], scenarios=counts)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('models', nargs='+', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    reports = [report(path) for path in args.models]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open('x') as f:
        json.dump(reports, f, indent=2)
        f.write('\n')
    for r in reports:
        print(r['file'], r['version'])
        for name, panels in r['scenarios'].items():
            print(name, [p['classes'] for p in panels])
