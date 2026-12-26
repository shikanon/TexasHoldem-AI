#!/usr/bin/env python3
"""Optional parallel, lossless preparation of v0.5.3's native policy_cache.

The release loader is the only policy used to play. For preparation we split
the verified, sorted JSONL by whole lines. Each slice has the original header,
passes the tagged AveragePolicy parser and produces an upstream compact table.
No translation or probability computation is done during the concatenation.
"""
import argparse
from concurrent.futures import ProcessPoolExecutor
from functools import partial
import gzip
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import time
from unittest.mock import patch

from cfr_download import ASSETS, BUNDLE, COMMIT, SOURCE_DIR, TAG, check, digest, verify_source

CACHE = BUNDLE.parent / 'cfr-cache'
PIN = 'HU100_CFR_CACHE_SHA256'


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def sources():
    verify_source()
    if str(SOURCE_DIR) not in sys.path:
        sys.path.insert(0, str(SOURCE_DIR))
    from src.policies.hu100_bundle import RELEASES
    return RELEASES[TAG]['model']


def cache_path(model):
    from src.blueprint import policy_cache
    return policy_cache.folder(CACHE, model['sha256'], model['schema'])


def load_release(loader):
    """Use upstream's read-only, hash-validated cache only if explicitly pinned."""
    pin = os.environ.get(PIN)
    if not pin:
        return loader(BUNDLE)
    model = sources()
    directory = cache_path(model)
    require(not directory.is_symlink() and check(directory/'manifest.json', pin),
            'missing or mismatched local cache manifest')
    from src.policies import hu100_research
    # The tagged release entry point does not forward its optional cache path.
    # Bind just those constructor arguments for this single-threaded import.
    constructor = partial(hu100_research.AveragePolicy, cache=CACHE, cache_read_only=True)
    with patch.object(hu100_research, 'AveragePolicy', constructor):
        return loader(BUNDLE)


def verify_and_assemble(model):
    from src.policies.hu100_bundle import verify_bundle, verify_model
    target = BUNDLE.parent/'cfr-model'/model['file']
    target.parent.mkdir(exist_ok=True)
    for name, (size, expected) in ASSETS.items():
        require(check(BUNDLE/name, expected, size), 'invalid release asset '+name)
    report = verify_bundle(BUNDLE, expected_source=COMMIT, require_publication=True,
                           assemble=None if target.exists() else target)
    verify_model(target, TAG)
    require(report['release'] == TAG and report['model_sha256'] == model['sha256'], 'release mismatch')
    print(json.dumps(report), flush=True)
    return target


def parse_slice(path):
    model = sources()
    from src.blueprint.average import AveragePolicy
    from src.blueprint import policy_cache
    h = digest(path)
    policy = AveragePolicy(path, h, expected_schema=model['schema'], sorted_rows=True, card_buckets=BUNDLE)
    count = len(policy.entries)
    require(count > 0, 'empty slice')
    built = (policy.entries, policy.zero_mass, policy.visits)
    policy_cache.save(path.parent, h, model['schema'], built)
    path.unlink()
    print(f'{path.name}: {count:,} rows checked by AveragePolicy', flush=True)
    return h


def parse_all(source, tmp, workers):
    jobs = []
    with ProcessPoolExecutor(workers) as pool, gzip.open(source, 'rb') as f:
        header = f.readline()
        while True:
            block = f.read(16 << 20)
            if not block:
                break
            path = tmp/f'rows-{len(jobs):03d}.gz'
            with gzip.open(path, 'wb', compresslevel=0) as out:
                out.write(header)
                out.write(block)
                for _ in range(15):
                    block = f.read(16 << 20)
                    if not block:
                        break
                    out.write(block)
                if block and not block.endswith(b'\n'):
                    out.write(f.readline())
            jobs.append(pool.submit(parse_slice, path))
            if len(jobs) >= 2 * workers:
                jobs[-2*workers].result()
    return [job.result() for job in jobs]


def merge(model, tmp, parts):
    import numpy as np
    from src.blueprint import compact_policy as cp, policy_cache as pc
    table = [pc.load(tmp, key, model['schema']) for key in parts]
    n = sum(len(entries) for entries, _, _ in table)
    np_total = sum(len(entries.probabilities) for entries, _, _ in table)
    require(n == model['entries'], 'wrong entry count')
    # Files keep the temporary buffers reclaimable even on a busy laptop.
    data = {key: np.memmap(tmp/key, mode='w+', dtype=pc.DTYPES[key],
                           shape=(np_total if key == 'probabilities' else n,))
            for key in pc.ARRAYS}
    start = p = 0
    menus, indices = [], {}
    for entries, flags, visits in table:
        ids = []
        for menu in entries.menus:
            if menu not in indices:
                indices[menu] = len(menus)
                menus.append(menu)
            ids.append(indices[menu])
        require(len(menus) <= 65536, 'too many menus')
        end = start + len(entries)
        q = p + len(entries.probabilities)
        data['keys'][start:end] = entries.index.keys
        data['offsets'][start:end] = entries.offsets + p
        data['menu'][start:end] = np.asarray(ids, dtype='<u2')[entries.menu]
        data['probabilities'][p:q] = entries.probabilities
        data['flags'][start:end] = flags.flags
        data['counts'][start:end] = visits.counts
        start, p = end, q
    # Verify global ordering, including every slice boundary.
    for i in range(1, n, 65536):
        end = min(i+65536, n)
        require(bool(np.all(data['keys'][i:end] > data['keys'][i-1:end-1])), 'unordered or repeated key')
    ix = cp._Index(data['keys'])
    combined = (cp.CompactEntries(ix, tuple(menus), data['menu'], data['offsets'], data['probabilities']),
                cp.CompactFlags(ix, data['flags'].view(np.bool_)), cp.CompactCounts(ix, data['counts']))
    # Check every action name sequence, offset, probability bit pattern, count
    # and flag. A numeric tolerance could hide a different sampling stream.
    start = p = 0
    for entries, flags, visits in table:
        end = start+len(entries)
        q = p+len(entries.probabilities)
        remap = np.array([indices[m] for m in entries.menus], dtype='<u2')
        require(all(menus[remap[k]] == m for k, m in enumerate(entries.menus)), 'menu changed')
        require(np.array_equal(combined[0].menu[start:end], remap[entries.menu]) and
                np.array_equal(combined[0].offsets[start:end]-p, entries.offsets) and
                np.array_equal(combined[0].index.keys[start:end], entries.index.keys) and
                np.array_equal(combined[0].probabilities[p:q].view('<u8'), entries.probabilities.view('<u8')) and
                np.array_equal(combined[1].flags[start:end], flags.flags) and
                np.array_equal(combined[2].counts[start:end], visits.counts), 'cache differs from parsed slice')
        start, p = end, q
    require(not cache_path(model).exists(), 'cache already exists, use its recorded pin')
    path = pc.save(CACHE, model['sha256'], model['schema'], combined)
    return {'entries':n, 'probabilities':p, 'slices':len(parts), 'menus':len(menus),
            'model_sha256':model['sha256'], 'cache_manifest_sha256':digest(path/'manifest.json')}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--workers', type=int, default=8, choices=range(1,17))
    args=parser.parse_args()
    start=time.monotonic()
    model=sources()
    require(not cache_path(model).exists(), 'cache already exists')
    source=verify_and_assemble(model)
    with TemporaryDirectory(dir=BUNDLE.parent, prefix='cfr-rows-') as temp:
        tmp=Path(temp)
        parts=parse_all(source, tmp, args.workers)
        print('Parsed all parts. Comparing compact arrays.', flush=True)
        report=merge(model, tmp, parts)
    report['elapsed_s']=round(time.monotonic()-start,3)
    print(json.dumps(report),flush=True)
    with (CACHE/'prepared.json').open('x') as f:
        json.dump(report, f, indent=2)
        f.write('\n')


if __name__=='__main__':
    main()
