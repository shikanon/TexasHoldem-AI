#!/usr/bin/env python3
"""Replay one public history for 512 independent hands in a single HU100 process.

The aim is to detect retained allocations on the cache-hit path. Separate the
first cold search from 8 blocks of 64 hits. No claim about other boards,
unobserved peaks, allocator reachability, or mathematical absence of leaks.
"""
from collections import Counter
import json
from pathlib import Path
from statistics import median
import sys

import memory_compare as mc
from evaluate import require

QUERY = dict(button=0, hand='AcJd', board='AhJh4sTh2c',
             actions='r250,r1125,c,r1125,c,x,x,r3375,r7750'.split(','))
BLOCK, BLOCKS, MAX_GROWTH_MIB = 64, 8, 16


def summarize(data):
    _, first, *rows = data['rows']
    require(len(rows) == BLOCK*BLOCKS and first['hits'] == 0, 'incomplete warmup or run')
    require(all(r['status'] == 'ok' and r['eligible'] and r['cache_tables'] == 9
                and r['p_call'] == first['p_call'] and r['p_call_base'] == first['p_call_base']
                for r in (first, *rows)), 'missing solve or changed policy')
    require(all(r['hits'] == 9 and r['search_lanes'] == 0 for r in rows), 'incomplete reuse')
    blocks = []
    for i in range(0, len(rows), BLOCK):
        group = rows[i:i+BLOCK]
        values = [r['memory']['peak_tree_footprint_mib'] for r in group]
        require(all(v and v > 0 for v in values), 'unavailable process footprint')
        blocks.append(dict(through=i+BLOCK, median_mib=median(values), peak_mib=max(values),
                           median_ms=median(r['wall_ms'] for r in group),
                           max_ms=max(r['wall_ms'] for r in group)))
    delta = blocks[-1]['median_mib'] - blocks[0]['median_mib']
    failures = []
    if delta > MAX_GROWTH_MIB:
        failures.append('retained_footprint')
    if data['summary']['ge_3000']:
        failures.append('latency')
    return dict(first_search_ms=first['wall_ms'], repeated=len(rows), table_hits=9*len(rows),
                statuses=dict(Counter(r['status'] for r in rows)), blocks=blocks,
                first_to_last_median_mib=delta, threshold_mib=MAX_GROWTH_MIB,
                memory=data['summary']['memory'], failures=failures)


def main():
    sc = mc.sc
    require(sys.platform == 'darwin', 'macOS physical footprint required')
    engine, model = sc.ROOT/sc.ENGINE, sc.ROOT/sc.OPPONENT
    files = [sc.ENGINE, sc.OPPONENT, sc.ORT, 'tools/cache_soak.py',
             'tools/performance_gate.py', 'tools/memory_compare.py']
    hashes = sc.hashed(sc.ROOT, files)
    require(hashes[sc.OPPONENT] == sc.BASE, 'wrong River model')
    cases = [(str(i), QUERY, None) for i in range(1+BLOCK*BLOCKS)]
    data = mc.measure(engine, model, cases)
    require(sc.hashed(sc.ROOT, files) == hashes, 'inputs changed')
    result = dict(schema='hu100-cache-soak-v1', host=mc.gate.host(), inputs=hashes,
                  query=QUERY, seed=mc.gate.SEED, threads=sc.THREADS, budget_ms=sc.BUDGET,
                  block=BLOCK, interval_ms=mc.INTERVAL*1000, **summarize(data))
    print(json.dumps(result, indent=2, allow_nan=False))
    return int(bool(result['failures']))


if __name__ == '__main__':
    sys.exit(main())
