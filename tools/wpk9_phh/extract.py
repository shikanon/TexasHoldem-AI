"""Rebuild the public-count sparring partner from three fixed PHH samples.

Source: Juho Kim, A Dataset of Poker Hand Histories (HandHQ segment),
https://doi.org/10.5281/zenodo.24632964, CC BY 4.0. No archive extraction
to named paths. Neither private cards nor player identifiers are exported.
"""
import argparse
from collections import Counter
import hashlib
import json
import lzma
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request
import zlib

ROOT = Path(__file__).resolve().parents[2]
CATALOG = ROOT / 'versions/wpk9-v2/phh/catalog.json'
SOURCE = 'https://zenodo.org/api/records/24632964/files/data.7z/content'
FIELDS = re.compile(rb"^(variant|antes|blinds_or_straddles|min_bet|starting_stacks|actions|day|month|year|seat_count) = (.*)$", re.M)
MONEY = re.compile(rb'[0-9]{1,7}(?:\.[0-9]{1,2})?')
DEAL = re.compile(rb"d dh p([1-9]) [^' ]+")
MOVE = re.compile(rb"p([1-9]) (f|cc|cbr)(?: ([0-9.]+))?")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def segments(cat, directory, key, fetch):
    info = cat['sources'][key]
    length = cat['range_bytes']
    require(cat['source'] == SOURCE and length == 8388608, 'unrecognized archive')
    for i, expected in enumerate(info['sha256']):
        p = directory/f'{key}-{i}.7zp'
        if fetch and not p.exists():
            lo = info['offset'] + i*length
            hi = lo+length-1
            request = urllib.request.Request(SOURCE, headers={'Range': f'bytes={lo}-{hi}'})
            with urllib.request.urlopen(request, timeout=180) as r:
                require(r.status == 206 and r.headers['Content-Range'] ==
                        f"bytes {lo}-{hi}/{cat['size']}", 'wrong archive range')
                data = r.read(length+1)
            require(len(data) == length and hashlib.sha256(data).hexdigest() == expected,
                    'download digest mismatch')
            with p.open('xb') as s:
                s.write(data)
        require(p.stat().st_size == length, 'incomplete range')
        data = p.read_bytes()
        require(hashlib.sha256(data).hexdigest() == expected, 'wrong compressed bytes')
        yield data


def members(cat, directory, key, fetch):
    parts = iter(segments(cat, directory, key, fetch))
    dec = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[
        {'id': lzma.FILTER_LZMA2, 'dict_size': cat['dict_size']}])
    buf = b''
    for size, crc32 in cat['sources'][key]['members']:
        require(0 < size <= 4*1024**2, 'unexpected member size')
        while len(buf) < size:
            data = next(parts) if dec.needs_input else b''
            buf += dec.decompress(data, max_length=8*1024**2)
        blob, buf = buf[:size], buf[size:]
        require(zlib.crc32(blob) == crc32, 'PHH member checksum mismatch')
        yield blob
    require(next(parts, None) is None, 'unused archive range')


def cents(s):
    require(MONEY.fullmatch(s), 'amount')
    whole, _, part = s.partition(b'.')
    return int(whole)*100+int((part+b'00')[:2])


def amounts(a):
    require(a[:1] == b'[' and a[-1:] == b']', 'list')
    return [cents(v.strip()) for v in a[1:-1].split(b',')]


def project(raw, key):
    """Decode only the pinned line-oriented HandHQ subset of PHH."""
    rows = FIELDS.findall(raw)
    f = dict(rows)
    require(len(rows) == len(f), 'duplicate')
    require(f[b'variant'] == b"'NT'", 'variant')
    require(f[b'starting_stacks'].count(b',') == 8 and f.get(b'seat_count', b'9') == b'9',
            'other_size')
    stacks = amounts(f[b'starting_stacks'])
    require(all(stacks), 'stack')
    require(amounts(f[b'antes']) == [0]*9, 'ante')
    require(b'-' not in f[b'blinds_or_straddles'], 'extra_post')
    sb, bb, *other = amounts(f[b'blinds_or_straddles'])
    require(other == [0]*7 and 0 < sb < bb and cents(f[b'min_bet']) == bb, 'blind')
    day = int(f[b'day'])
    require(f[b'year'] == b'2009' and f[b'month'] == b'7' and 1 <= day <= 23, 'date')
    if key == 'ftp':
        require((sb, bb) in ((10, 25), (200, 400)), 'stakes')
        cohort = 'ftp'+str(bb)
    else:
        require((key, sb, bb) in (('ps2', 100, 200), ('ps4', 200, 400)), 'stakes')
        cohort = key+('_early' if day <= 9 else '_late')
    actions = f[b'actions']
    require(actions[:2] == b"['" and actions[-2:] == b"']", 'notation')
    tokens = actions[2:-2].split(b"', '")
    dealt = [DEAL.fullmatch(s) for s in tokens[:9]]
    require(len(dealt) == 9 and all(dealt) and {int(m[1]) for m in dealt} == set(range(1, 10)),
            'deal')
    public = [cohort, sb, bb, *stacks]
    for s in tokens[9:]:
        if s.startswith(b'd db '):
            public.extend((-1, 0))
        elif re.fullmatch(rb"p[1-9] sm(?: [^' ]+)?", s):
            continue
        else:
            m = MOVE.fullmatch(s)
            require(m and bool(m[3]) == (m[2] == b'cbr'), 'action')
            amount = cents(m[3]) if m[3] else -int(m[2] == b'f')
            require(not m[3] or amount > 0, 'zero_raise')
            public.extend((int(m[1])-1, amount))
    return day, ' '.join(map(str, public))+'\n'


def run(cat, directory, fetch):
    sources = {}
    with tempfile.TemporaryFile(mode='w+') as f:
        with subprocess.Popen([ROOT/'build/wpk2_phh'], stdin=subprocess.PIPE,
                              stdout=f, text=True) as proc:
            for key in ('ps2', 'ps4', 'ftp'):
                before, accepted = Counter(), Counter()
                files = 0
                for blob in members(cat, directory, key, fetch):
                    files += 1
                    for hand in blob.split(b'\n['):
                        if not hand.strip():
                            continue
                        try:
                            day, row = project(hand, key)
                        except KeyError:
                            before['missing'] += 1
                        except ValueError as exc:
                            reason = str(exc)
                            before[reason if re.fullmatch(r'[a-z_]+', reason) else 'malformed'] += 1
                        else:
                            accepted[day] += 1
                            proc.stdin.write(row)
                sources[key] = {'members': files, 'read': sum(before.values())+sum(accepted.values()),
                                'excluded': dict(before), 'sent_by_day': dict(sorted(accepted.items()))}
                print(key, sources[key], flush=True)
            proc.stdin.close()
            if proc.wait():
                raise RuntimeError('public action replay failed')
        f.seek(0)
        groups = {}
        for line in f:
            key, kind, *row = line.split()
            g = groups.setdefault(key, dict(rejected={}, positions=[None]*9, counts={}))
            if kind == 'hands':
                g['hands'] = int(row[0])
            elif kind == 'pos':
                g['positions'][int(row[0])] = list(map(int, row[1:]))
            elif kind == 'count':
                g['counts'][row[0]] = list(map(int, row[1:]))
            elif kind == 'rejected':
                g['rejected'][' '.join(row[1:])] = int(row[0])
            else:
                raise RuntimeError('unknown count record')
    require(len(groups) == 6 and all(x['hands'] > 0 for x in groups.values()), 'empty split')
    return {'format': 'wpk2-phh-counts-1', 'catalog': hashlib.sha256(CATALOG.read_bytes()).hexdigest(),
            'sources': sources, 'groups': groups}


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('cache', type=Path)
    ap.add_argument('output', type=Path)
    ap.add_argument('--fetch', action='store_true', help='download the 72 MiB of verified ranges')
    args = ap.parse_args()
    args.cache.mkdir(exist_ok=True, parents=True)
    result = run(json.loads(CATALOG.read_text()), args.cache, args.fetch)
    with args.output.open('x') as file:
        file.write(json.dumps(result, separators=(',', ':'))+'\n')
