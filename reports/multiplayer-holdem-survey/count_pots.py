"""Count how many players are still in at the start of each board street.

With Python 3.9+, from the TexasHoldem-AI project root:
  python3 reports/multiplayer-holdem-survey/count_pots.py --phh phh.tar.gz
  python3 reports/multiplayer-holdem-survey/count_pots.py --wpk .local/wpk2/CalExam1
  python3 reports/multiplayer-holdem-survey/count_pots.py --handhq .local/wpk2/phh

Public PHH archive (download as phh.tar.gz):
https://codeload.github.com/uoftcprg/phh-dataset/tar.gz/2834429a7bc1770d975b05d67648480a76f3cefa
The HandHQ command requires the pinned PHH segments and build/wpk2_phh.
The WPK command requires the original local block logs and build/wpk2_public.
Only the stable mixed lineup R and the original active arm are selected.
No hole-card identities or hand results are used as predictors.
"""
import argparse
import ast
import json
import re
import subprocess
import tarfile
from collections import Counter
from pathlib import Path


def from_phh(path):
    seen = set()
    with tarfile.open(path, 'r:*') as archive:
        for member in archive:
            match = re.search(r'/data/pluribus/([^/]+)/(\d+)\.phh$', member.name)
            if not (match and member.isfile()):
                continue
            key = match.groups()
            assert key not in seen
            seen.add(key)
            # The selected PHH records store actions as one literal array.
            lines = archive.extractfile(member).read().decode().splitlines()
            fields = dict(line.split(' = ', 1) for line in lines if ' = ' in line)
            assert ast.literal_eval(fields['variant']) == 'NT'
            assert len(ast.literal_eval(fields['starting_stacks'])) == 6
            assert int(fields['hand']) == int(key[1])
            live = {f'p{i}' for i in range(1, 7)}
            dealt, counts, actors = set(), [], []
            for raw in ast.literal_eval(fields['actions']):
                parts = raw.split()
                actor, move = parts[:2]
                if actors and move in ('cc', 'cbr', 'f'):
                    actors[-1].add(actor)
                if actor == 'd':
                    if move == 'dh':
                        dealt.add(parts[2])
                    else:
                        assert move == 'db' and len(parts[2]) == (6 if not counts else 2)
                        counts.append(len(live))
                        actors.append(set())
                elif move == 'f':
                    live.remove(actor)
                else:
                    assert move in ('cc', 'cbr', 'sm'), raw
            assert len(dealt) == 6 and (len(live) == 1 or len(counts) == 3)
            yield counts, list(map(len, actors))
    assert len(seen) == 10000


def from_wpk(path):
    saved = json.loads((path / 'result.json').read_text())
    assert len(saved['digests']) == 54 and saved['verified'] == 324000
    for i, digest in enumerate(saved['digests']):
        item = json.loads((path / f'block-{i}.json').read_text())
        data = item['data']
        assert data['index'] == i and data['plan'] == saved['planHash'] and item['hash'] == digest
        panel, = (p for p in data['panels'] if p['label'] == 'R' and p['room'] == 0)
        arm, = panel['results']['active']
        records = [entry['request'] for entry in arm['ledger']]
        assert len(records) == 500
        jobs = []
        for j, q in enumerate(records):
            assert len(q['stack']) == 9 and q['mode'] == 'flop_only' and q['profile'] == 'wpk9-each-1sb'
            jobs.append(json.dumps(dict(op='complete', button=q['button'], stack=q['stack'],
                                        actions=q['actions'], request_id=j + 1)))
        lines = subprocess.check_output(['build/wpk2_public'], text=True, timeout=60,
                                        input='\n'.join(jobs) + '\n').splitlines()
        assert len(lines) == len(records)
        for j, (line, q) in enumerate(zip(lines, records)):
            r = json.loads(line)
            assert r['request_id'] == j + 1 and r['bb'] == 6
            assert [[a['seat'], a['action']] for a in r['actions']] == q['actions']
            streets = {0: 0, 6: 1, 8: 2, 10: 3}[len(q['board'])]
            assert bool(r['saw_flop']) == bool(streets)
            folds = [a for a in r['actions'] if a['action'] == 'f']
            assert len({a['seat'] for a in folds}) == len(folds) == 9 - len(r['live'])
            values = range(1, streets + 1)
            ns = [9 - sum(a['street'] < s for a in folds) for s in values]
            acted = [len({a['seat'] for a in r['actions'] if a['street'] == s}) for s in values]
            yield ns, acted


def from_handhq(path):
    """Pass public actions to the original validator, adding street counts to cohort keys.

    Source: Juho Kim, A Dataset of Poker Hand Histories, HandHQ subset,
    https://doi.org/10.5281/zenodo.24632964 (CC BY 4.0). Sampled and aggregated.
    """
    import importlib.util
    import tempfile
    root = Path(__file__).resolve().parents[2]
    spec = importlib.util.spec_from_file_location('phh_extract', root / 'tools/wpk9_phh/extract.py')
    phh = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(phh)
    catalog = json.loads(phh.CATALOG.read_text())
    expected = json.loads((phh.CATALOG.parent / 'counts.json').read_text())['groups']
    kept, actual, rejected = Counter(), Counter(), Counter()
    totals = Counter()
    with tempfile.TemporaryFile(mode='w+') as output:
        with subprocess.Popen([root / 'build/wpk2_phh'], stdin=subprocess.PIPE,
                              stdout=output, text=True) as pipe:
            for key in ('ps2', 'ps4', 'ftp'):
                for blob in phh.members(catalog, path, key, False):
                    for raw in blob.split(b'\n['):
                        if not raw.strip():
                            continue
                        try:
                            _, row = phh.project(raw, key)
                        except (KeyError, ValueError):
                            continue
                        group, rest = row.split(' ', 1)
                        tokens = rest.split()[11:]  # after blinds and nine stack sizes
                        assert len(tokens) % 2 == 0
                        live, street_counts, actors = 9, '', []
                        for seat, move in zip(tokens[::2], tokens[1::2]):
                            if seat == '-1':
                                street_counts += str(live)
                                actors.append(set())
                            else:
                                if actors:
                                    actors[-1].add(seat)
                                if move == '-1':
                                    live -= 1
                        street_counts += ''.join(str(len(v)) for v in actors)
                        pipe.stdin.write(group + '_' + street_counts + ' ' + rest)
            pipe.stdin.close()
            if pipe.wait():
                raise RuntimeError('PHH replay failed')
        output.seek(0)
        for line in output:
            key, field, *args = line.split()
            cohort, values = key.rsplit('_', 1)
            if field == 'hands':
                kept[cohort] += int(args[0])
                totals[values] += int(args[0])
            elif field == 'count':
                for i, x in enumerate(args[1:]):
                    actual[cohort, args[0], i] += int(x)
            elif field == 'rejected':
                rejected[cohort] += int(args[0])
    assert dict(kept) == {c: g['hands'] for c, g in expected.items()}
    assert sum(rejected.values()) == 39
    assert dict(actual) == {(c, k, i): x for c, g in expected.items()
                            for k, xs in g['counts'].items() for i, x in enumerate(xs)}
    for values, total in totals.items():
        for _ in range(total):
            half = len(values) // 2
            yield list(map(int, values[:half])), list(map(int, values[half:]))


def count(name, hands, expected):
    rows = [Counter() for _ in range(3)]
    n = 0
    decisions = [0, 0, 0]
    for ns, acted in hands:
        n += 1
        assert len(ns) <= 3 and ns == sorted(ns, reverse=True)
        assert len(ns) == len(acted)
        for i, (row, k) in enumerate(zip(rows, ns)):
            assert acted[i] <= k
            decisions[i] += int(acted[i] >= 3)
            assert k >= 2
            row[k] += 1
    assert n == expected
    print(name, 'dealt', n, 'ended preflop', n - sum(rows[0].values()))
    for street, row, na in zip(('flop', 'turn', 'river'), rows, decisions):
        total = sum(row.values())
        multi = total - row[2]
        print(street, dict(sorted(row.items())), 'total', total, '3+', multi,
              f'{multi/n:.2%} of deals, {multi/total:.2%} of street, 3+ acted {na} ({na/n:.2%} of deals)')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--phh', type=Path, help='The PHH repository tar.gz archive')
    parser.add_argument('--wpk', type=Path, help='Local WPK9 CalExam1 directory')
    parser.add_argument('--handhq', type=Path, help='Cached HandHQ segments')
    args = parser.parse_args()
    if not (args.phh or args.wpk or args.handhq):
        parser.error('supply --phh, --handhq or --wpk')
    if args.phh:
        count('Pluribus 6p', from_phh(args.phh), 10000)
    if args.wpk:
        count('WPK9 synthetic R / active', from_wpk(args.wpk), 27000)
    if args.handhq:
        count('HandHQ 9p', from_handhq(args.handhq), 95246)
