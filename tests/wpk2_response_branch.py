"""Read-only cross-check of paired prefixes and deterministic continuations."""
from pathlib import Path
import json
import sys

from wpk2_recalibrated_audit import BASE, check
from wpk2_guard_audit import locked_source, flop_live

reports = Path(__file__).resolve().parents[1] / 'reports'


def load(key):
    return json.loads((reports / f'wpk9-response-{key}.json').read_bytes())


def audit(directory):
    main, branch, paths = load('match'), load('branch'), load('path')
    check(branch['parent'] == main['evidenceHash'] == paths['evidence'], 'different parent')
    cases = unchanged = 0
    for b in range(24):
        digest, source = locked_source(directory, b)
        check(digest == main['result']['digests'][b], 'wrong original block')
        digest, replay = locked_source(directory / 'matched', b)
        check(digest == branch['digests'][b], 'wrong matched block')
        hero = (b + 2) % 9
        for original, trial in zip(source['panels'], replay['panels']):
            label = original['label']
            check(label == trial['label'] and label != 'Stable', 'wrong scenario')
            base, = original['results']['active']
            old, = original['results']['v5']
            new, = trial['results']['v5']
            check(trial['results']['active'] == [base], 'control changed')
            check(base['cards'] == new['cards'] == old['cards'], 'different cards')
            a, v, m = (row['ledger'] for row in (base, old, new))
            check(len(a) == len(v) == len(m) == 500, 'incomplete session')
            for left, right in zip(a[:200], m[:200]):
                check(all(left[k] == right[k] for k in ('request','adjustments','net','fee')),
                      'prefix changed')
            check(a[200]['request']['stack'] == m[200]['request']['stack'] and
                  a[200]['adjustments'] == m[200]['adjustments'], 'different initial stacks')
            if all(x['request'] == y['request'] for x, y in zip(a[:200], v[:200])):
                # No history intervention: the same seed and settled observations
                # must reconstruct every later decision, payout and top-up.
                check(v[200:] == m[200:], 'identical history changed continuation')
                unchanged += 1
            for k in ('post', 'postMulti'):
                def value(h):
                    return h['net'][hero] if k == 'post' or flop_live(h['request'],hero) >= 3 else 0
                delta = sum(value(x)-value(y) for x,y in zip(m[200:],a[200:]))
                reported = branch['scores']['panels'][label][k]['delta']['v5']['diffs'][b]
                check(abs(delta/18-reported) < 1e-7, 'post contrast mismatch')
            cases += 1
    check(cases == 72 and unchanged == cases-paths['preShift'] and unchanged > 0, 'wrong session count')
    print('PASS', cases, 'paired sessions,', unchanged, 'unchanged prefixes and',
          unchanged * 300, 'identical continuation hands')


if __name__ == '__main__':
    _, name = sys.argv
    check(name not in ('.','..') and Path(name).name == name, 'invalid trial name')
    audit(BASE / name)
