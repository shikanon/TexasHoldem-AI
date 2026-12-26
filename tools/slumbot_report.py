#!/usr/bin/env python3
"""Verify settlement, replay the frozen policy, and count every completed HU200 hand."""
import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import random
import statistics
import sys

from evaluate import describe, quantile, require
from scorecard import digest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tests'))
import slumbot_policy_replay as policy
import slumbot_replay as rules


def scores(rows):
    """Report observed winnings. Seat-stratified resampling preserves the observed blind mix."""
    winnings=[r['winnings'] for r in rows]
    by_seat=[[r['winnings'] for r in rows if r['client_pos']==i] for i in (0,1)]
    require(all(by_seat),'need both blind positions')
    rng=random.Random(202612261708)
    draws=10000
    samples=sorted(sum(sum(rng.choices(x,k=len(x))) for x in by_seat)/len(rows)
                   for _ in range(draws))
    stats=describe(winnings)
    stats['bootstrap95']=[quantile(samples,p) for p in (.025,.975)]
    stats.update(unit='bb/100',bootstrap_draws=draws,bootstrap_unit='hand within seat',
                 independent_hands_assumed=True,duplicate_deals=False)
    return stats


def session_audit(rows):
    totals=defaultdict(lambda:dict(n=0, chips=0, baseline=0))
    for r in rows:
        group=totals[r['session']]
        group['n']+=1
        group['chips']+=r['winnings']
        group['baseline']+=r['baseline_winnings']
        require((r['session_num_hands'],r['session_total'],r['session_baseline_total'])==
                (group['n'],group['chips'],group['baseline']), 'session counters do not match')
    return dict(totals)


def report(folder):
    receipt,plan=policy.paths_verified(folder)
    audit=rules.verify(folder/'hands.jsonl')
    action_check=policy.main(folder)
    require(digest(Path(__file__).with_name('slumbot_match.py'))==plan['digests']['tools/slumbot_match.py'],
            'match source changed')
    rows=[json.loads(s,object_pairs_hook=rules.strict_object)
          for s in (folder/'hands.jsonl').read_text().splitlines()]
    sessions=session_audit(rows)
    require(len(rows)==plan['count']==receipt['hands'] and sum(r['winnings'] for r in rows)==audit['net_chips'],
            'bad match count or net')
    times=sorted(d['ms'] for r in rows for d in r['decisions'])
    require(all(math.isfinite(t) and t>=0 for t in times),'bad local time')
    for k in ('BB','BTN'):
        seat=audit['by_seat'][k]
        seat['bb100']=seat['net_chips']/seat['hands']
    return dict(plan=plan,receipt=receipt,settlement=audit,policy=action_check,
                sessions=sessions,observed_winnings=scores(rows),
                local_decision_ms=dict(n=len(times),p50=statistics.median(times),
                            p95=quantile(times,.95),maximum=max(times)),
                scope='external online HU200 exploratory session, unpaired, no HU100 pooling',
                network='one outstanding request, anonymous, Slumbot deals; only the client RNG is seeded')


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    args=parser.parse_args()
    print(json.dumps(report(args.folder),indent=2,allow_nan=False))
