"""Independent public replay from a pinned HandHQ archive, Juho Kim, CC BY 4.0.
https://doi.org/10.5281/zenodo.24632964 . No identities, cards, raw actions,
timestamps, exact hand numbers, prizes or human trajectories in reports.
"""
from collections import Counter, defaultdict
from pathlib import Path
import argparse
import json
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT/'tools/wpk9_phh'))
from extract import CATALOG, FIELDS, DEAL, MOVE, amounts, cents, members, require

serial = re.compile(rb'^hand = (.+)$', re.M)
markers = re.compile(rb'^(time|table|seats|players|hand) = (.*)$', re.M)


def decode(raw, key):
    """PHH bets are in cents. An unknown capacity is distinct from nine-max."""
    rows = FIELDS.findall(raw)
    f = dict(rows)
    require(len(rows) == len(f) and f[b'variant'] == b"'NT'", 'other_format')
    require(f[b'starting_stacks'].count(b',') == 8, 'not_nine_dealt')
    require(f.get(b'seat_count', b'9') == b'9', 'other_capacity')
    stacks = amounts(f[b'starting_stacks'])
    require(all(stacks), 'stack')
    require(amounts(f[b'antes']) == [0]*9, 'ante')
    require(b'-' not in f[b'blinds_or_straddles'], 'post')
    sb, bb, *rest = amounts(f[b'blinds_or_straddles'])
    require(rest == [0]*7 and 0 < sb < bb and cents(f[b'min_bet']) == bb, 'blinds')
    day = int(f[b'day'])
    require(f[b'year'] == b'2009' and f[b'month'] == b'7' and 1 <= day <= 26, 'date')
    actions = f[b'actions']
    require(actions[:2] == b"['" and actions[-2:] == b"']", 'format')
    tokens = actions[2:-2].split(b"', '")
    dealt = [DEAL.fullmatch(s) for s in tokens[:9]]
    require(len(dealt) == 9 and all(dealt) and {int(m[1]) for m in dealt} == set(range(1,10)), 'deal')
    public = [sb, bb, *stacks]
    for t in tokens[9:]:
        if t.startswith(b'd db '):
            public.extend((-1, 0))
        elif re.fullmatch(rb"p[1-9] sm(?: [^' ]+)?", t):
            continue
        else:
            match = MOVE.fullmatch(t)
            require(match and bool(match[3]) == (match[2] == b'cbr'), 'action')
            amount = cents(match[3]) if match[3] else -int(match[2] == b'f')
            require(not match[3] or amount > 0, 'raise')
            public.extend((int(match[1])-1, amount))
    meta = dict(markers.findall(raw))
    seats = tuple(int(x)-1 for x in meta[b'seats'][1:-1].split(b', '))
    aliases = meta[b'players'][2:-2].split(b"', '")
    hh, mm, ss = map(int, meta[b'time'].split(b':'))
    require(0 <= hh < 24 and 0 <= mm < 60 and 0 <= ss < 60 and meta[b'table'] and
            seats == tuple((seats[0]+i)%9 for i in range(9)) and len(aliases) == len(set(aliases)) == 9
            and all(0 < len(k) < 256 for k in aliases), 'continuity')
    occupants = tuple(aliases[seats.index(i)] for i in range(9))
    # The three-part Ongame hand key has no assumed chronological order.
    # It supports duplicate checks but never joins two player histories.
    order = 0 if key == 'ong' else int(meta[b'hand'])
    return ((key, sb, bb, day, meta[b'table']), (3600*hh+60*mm+ss, order, seats[0],
            occupants, ' '.join(map(str, public))), b'seat_count' in f)


def read_new(cache, fetch):
    base = json.loads(CATALOG.read_bytes())
    manifest = json.loads((HERE/'ranges.json').read_bytes())
    require(manifest['source'] == base['source'] and manifest['size'] == base['size']
            and manifest['chunkBytes'] == base['range_bytes'], 'archive mismatch')
    for filename in ('segments', 'next'):
        parts = json.loads((ROOT/'versions/wpk9-v2/recall'/f'{filename}.json').read_bytes())
        for k, s in base['sources'].items():
            s['sha256'].append(parts[k]['digest'])
            s['members'].extend(parts[k]['members'])
    sizes = {k:len(v['members']) for k,v in base['sources'].items()}
    for k, ext in manifest['sources'].items():
        s = base['sources'].setdefault(k, dict(sha256=[], members=[], offset=ext['offset']))
        require(ext['previous'] == sizes.get(k, 0) and ext['chunk'] == len(s['sha256'])
                and ext['offset'] == s['offset'], 'wrong range')
        s['sha256'].append(ext['sha256'])
        s['members'].extend(ext['members'])
    tables = defaultdict(list)
    prior, new, counts = defaultdict(set), defaultdict(set), defaultdict(Counter)
    for key in base['sources']:
        platform = 'ps' if key.startswith('ps') else key
        for i, blob in enumerate(members(base, cache, key, fetch)):
            numbers = [x if key == 'ong' else int(x) for x in serial.findall(blob)]
            if i < sizes.get(key, 0):
                prior[platform].update(numbers)
                continue
            c = counts[key]
            c['files'] += 1
            require(not new[platform].intersection(numbers) and len(set(numbers)) == len(numbers),
                    'duplicate within new ranges')
            new[platform].update(numbers)
            records = [raw for raw in blob.split(b'\n[') if raw.strip()]
            require(len(records) == len(numbers), 'hand count mismatch')
            c['raw'] += len(records)
            for raw in records:
                try:
                    table, row, known = decode(raw, key)
                except KeyError:
                    c['missing'] += 1
                except ValueError as exc:
                    reason = str(exc)
                    c[reason if re.fullmatch(r'[a-z_]+', reason) else 'bad_format'] += 1
                else:
                    c['submitted'] += 1
                    c['declared_capacity'] += int(known)
                    tables[table].append(row)
        print(key, dict(counts.get(key, {})), file=sys.stderr, flush=True)
    require(sum(map(len, prior.values())) == 2382777, 'incomplete archive prefix')
    require(all(not v.intersection(prior[k]) for k,v in new.items()), 'overlap with old data')
    return tables, dict(priorDistinct=sum(map(len, prior.values())), overlap=0, ranges=counts)


def run(args):
    tables, metadata = read_new(args.cache, args.fetch)
    keys = sorted(tables)
    # Ephemeral group ordinal is used only for paired table-day scoring.
    lines = []
    for i, key in enumerate(keys):
        prior = None
        for ts, number, sb, seats, actions in sorted(tables[key]):
            mask = 0
            if key[0] != 'ong' and prior and 0 < ts-prior[0] <= 180 and number > prior[1] and (sb-prior[2])%9 == 1:
                mask = sum(1 << p for p in range(9) if seats[p] == prior[3][p])
            lines.append(f'{i} {mask} {sb} {actions}\n')
            prior = ts, number, sb, seats
    result = subprocess.run([args.binary.resolve()], input=''.join(lines), text=True,
                            check=True, stdout=subprocess.PIPE).stdout.splitlines()
    require(len(result) == len(lines), 'missing replay')
    print(json.dumps(metadata, separators=(',',':')))
    for s, replay in zip(lines, result):
        i = int(s.split(' ',1)[0])
        source, _, bb, day, _ = keys[i]
        require(replay == 'BAD' or replay.startswith(f'{i} '), 'wrong table')
        print(source, bb, day, replay)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('cache', type=Path)
    parser.add_argument('binary', type=Path)
    parser.add_argument('--fetch', action='store_true', help='fetch missing pinned public byte ranges only')
    run(parser.parse_args())
