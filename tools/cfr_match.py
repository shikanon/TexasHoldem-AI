#!/usr/bin/env python3
"""Fixed-size, duplicate HU100 base vs official CFR v0.5.3. No early stopping.

Use the prepared local cache. Worker offsets partition one deterministic deal
stream. Every hand counts, including lookup failures and emergency decisions.
"""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import os
import subprocess
import sys
import time

from cfr_cache import CACHE, PIN, sources, cache_path, require
from cfr_download import digest, COMMIT, TAG, check
from evaluate import evaluate, load, records

ROOT = Path(__file__).resolve().parents[1]
FILES = ['build/hu', 'build/mine', '.local/models/river-compact.onnx',
         'tools/cfr_match.py','tools/cfr_bridge.py','tools/cfr_download.py',
         'tools/cfr_cache.py','tools/evaluate.py']
DEFAULT_SEED = 202612261617
DEALS = 50_000
COUNTERS = ('decisions','scheduled','certified_local','adopted','emergencies','ge_3s','gt_10s')


def hashes():
    return {name:digest(ROOT/name) for name in FILES}


def write(path, obj):
    with path.open('x') as f:
        json.dump(obj, f, indent=2, allow_nan=False)
        f.write('\n')


def run_shard(folder, plan, bounds):
    offset, n = bounds
    path = folder/f'deals-{offset:06}.jsonl'
    part = path.with_suffix('.partial')
    env = dict(os.environ, OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1',
               **{PIN:plan['cache']['cache_manifest_sha256']})
    cmd = [str(ROOT/'build/hu'), 'arena', '--mode','base', '--opponent',plan['opponent'],
           '--limit-ms','2550','--threads','2','--seed',str(plan['seed']),
           '--deals',str(n),'--offset',str(offset),'--cfr-python',sys.executable,
           '--output',str(part)]
    if not path.exists():
        # Preserve a failed log before an explicit resume. Never append to it.
        if part.exists():
            part.rename(part.with_suffix(f'.interrupted-{time.time_ns()}'))
        with path.with_suffix('.log').open('ab') as output:
            subprocess.run(cmd, check=True, stdout=output, stderr=subprocess.STDOUT, env=env)
        load(part)
        part.rename(path)
    else:
        load(path)
    print('verified',offset,offset+n,flush=True)
    return path


def merge(plan, files, path):
    # Combine only adjacent, disjoint, already validated files. For parallel
    # workers, elapsed_s is cumulative arena time, not a throughput estimate.
    start = net = 0
    ext, stats, hands = Counter(), Counter(), Counter()
    elapsed = 0.
    peak_ms = peak_mb = 0
    started = False
    with path.open('x') as out:
        for shard, (offset, n) in zip(files,plan['ranges'],strict=True):
            with shard.open() as data:
                rows = records(data)
                first = next(rows)
                require(first['offset']==offset==start and first['deals']==n, 'overlap or gap')
                current = dict(first, deals=plan['deals'], offset=0)
                if not started:
                    header = current
                    require(header['mode']=='base' and header['opponent']==plan['opponent'] and not header['old']
                            and int(header['seed'])==plan['seed'] and header['limit_ms']==2550
                            and header['model_sha256']==plan['digests']['.local/models/river-compact.onnx']
                            and header['opponent_sha256']==plan['cache']['model_sha256'], 'identity mismatch')
                    print(json.dumps(header), file=out)
                    started = True
                require(current==header, 'configuration drift')
                for i in range(offset,offset+n):
                    row=next(rows)
                    require(row['index']==i,'wrong deal number')
                    for h in row['new']:
                        net+=h['net']
                        hands['win' if h['net']>0 else 'loss' if h['net']<0 else 'tie']+=1
                    print(json.dumps(row,separators=(',',':')), file=out)
                footer=next(rows)
                require(next(rows,None) is None,'trailing records')
                run=footer['new_stats']
                require(not run['statuses'] and not run['scheduled'], 'unplanned search')
                stats.update({k:run[k] for k in COUNTERS})
                peak_ms=max(peak_ms,run['max_ms'])
                peak_mb=max(peak_mb,run['sampled_peak_mib'])
                ext.update(footer['external_actions'])
                elapsed+=footer['elapsed_s']
                start+=n
        require(start==plan['deals'] and sum(hands.values())==2*start,'incomplete match')
        total = dict(stats, max_ms=peak_ms, sampled_peak_mib=peak_mb, statuses={})
        print(json.dumps(dict(header,elapsed_s=elapsed,bb100=net/(2*start),
                              new_stats=total,external_actions=ext)),file=out)
    return {'hands':dict(hands),'net_chips':net,'net_bb':net/100}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('--jobs',type=int,choices=[1,2,4,5,8,10],default=8)
    parser.add_argument('--seed',type=int,default=DEFAULT_SEED)
    parser.add_argument('--opponent',choices=('cfr','cfr-menu'),default='cfr')
    parser.add_argument('--resume',action='store_true')
    args=parser.parse_args()
    model=sources()
    prep=json.loads((CACHE/'prepared.json').read_text())
    require(prep['model_sha256']==model['sha256'] and prep['entries']==model['entries'] and
            check(cache_path(model)/'manifest.json',prep['cache_manifest_sha256']),'wrong cache')
    batch=DEALS//args.jobs
    plan={'deals':DEALS, 'seed':args.seed, 'rules':'HU100-50-100-0-0-v1',
          'mode':'base','limit_ms':2550,'opponent':args.opponent,'release':TAG,'source':COMMIT,
          'endpoint':'mean paired net bb/100, 95% two-sided t interval, all deals',
          'stop':'fixed sample size, no optional stopping, no excluded fallbacks',
          'is_blind':False,'digests':hashes(),'cache':prep,
          'ranges':[[i,batch] for i in range(0,DEALS,batch)]}
    folder=args.folder
    if not args.resume:
        folder.mkdir(parents=True)
        write(folder/'plan.json',plan)
    require(json.loads((folder/'plan.json').read_text())==plan,'frozen plan changed')
    require(not (folder/'report.json').exists(),'match already completed')
    print('begin',DEALS,'duplicate deals',args.jobs,'shards',flush=True)
    start=time.monotonic()
    with ThreadPoolExecutor(args.jobs) as pool:
        files=list(pool.map(lambda b:run_shard(folder,plan,b),plan['ranges']))
    wall=time.monotonic()-start
    require(plan['digests']==hashes(),'binary or source changed during play')
    combined=folder/'cfr.jsonl'
    if combined.exists():
        combined.rename(folder/f'cfr-{time.time_ns()}.old')
    totals=merge(plan, files, combined)
    print('merged; replaying bets and payouts',flush=True)
    subprocess.run([str(ROOT/'build/mine'),str(combined)],check=True,stdout=subprocess.DEVNULL)
    print('replay passed; estimating paired uncertainty',flush=True)
    report=evaluate([combined])
    report.update(totals=totals,plan=plan,wall_s_including_startup=round(wall,3),
                  log_sha256=digest(combined),shard_sha256={f.name:digest(f) for f in files},
                  arena_seconds_scope='sum across workers',payoffs_replayed=True)
    write(folder/'report.json',report)
    print(json.dumps(report['opponents'][args.opponent],indent=2))


if __name__=='__main__':
    main()
