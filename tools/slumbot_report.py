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


def scores(rows, field='winnings'):
    """One value per hand. In HU200 at 100 chips/BB, chips per hand equals bb/100."""
    require(field in ('winnings','baseline_winnings'),'unknown Slumbot metric')
    winnings=[r[field] for r in rows]
    by_seat=[[r[field] for r in rows if r['client_pos']==i] for i in (0,1)]
    require(all(by_seat),'need both blind positions')
    rng=random.Random(202612261708)
    draws=10000
    samples=sorted(sum(sum(rng.choices(x,k=len(x))) for x in by_seat)/len(rows)
                   for _ in range(draws))
    stats=describe(winnings)
    stats['bootstrap95']=[quantile(samples,p) for p in (.025,.975)]
    stats.update(unit='bb/100',bootstrap_draws=draws,bootstrap_unit='hand within seat',
                 independent_hands_assumed=True,duplicate_deals=False)
    if field=='baseline_winnings':
        # This API field already contains a difference. Never subtract it again.
        stats.update(hands=len(rows),total_chips=sum(winnings),total_bb=sum(winnings)/100,
                     source='Slumbot API baseline_winnings',
                     interpretation='client minus Slumbot self-play, same cards and seat',
                     role='secondary relative performance, not cash settlement')
    return stats


def session_audit(rows):
    totals=defaultdict(lambda:dict(n=0, chips=0, baseline=0))
    for r in rows:
        require(type(r.get('baseline_winnings')) is int and abs(r['baseline_winnings'])<=40000
                and type(r.get('session_baseline_total')) is int, 'invalid baseline counters')
        group=totals[r['session']]
        group['n']+=1
        group['chips']+=r['winnings']
        group['baseline']+=r['baseline_winnings']
        require((r['session_num_hands'],r['session_total'],r['session_baseline_total'])==
                (group['n'],group['chips'],group['baseline']), 'session counters do not match')
    return dict(totals)


def interruption_audit(rows, errors, receipt):
    """Tie session changes to logged requests, including consecutive timeouts."""
    n=len(rows)
    require(n>0 and type(receipt.get('interrupted_requests')) is int and
            type(receipt.get('sessions')) is int and
            receipt['interrupted_requests']==len(errors)==receipt['sessions']-1,
            'interruption count or session count disagrees')
    start=0
    for session,e in enumerate(errors+[dict(after=n,session=len(errors)+1)],1):
        end=e['after']
        require(type(end) is int and start<=end<=n and type(e['session']) is int
                and e['session']==session and (session>len(errors) or end<n),
                'invalid interruption order')
        require(all(type(r['session']) is int and r['session']==session for r in rows[start:end]),
                'session boundary disagrees with interruption log')
        start=end
    # Each timeout could leave a single hand unresolved. Include all endpoints
    # from zero through m missing hands, independent of the sampling interval.
    m=len(errors)
    total=sum(r['winnings'] for r in rows)
    return dict(requests=errors, max_unobserved_hands=m,
                sensitivity_bb100=[(total+sign*20000*m)/(n+m) for sign in (-1,1)],
                scope='Worst-case net if each interruption omitted up to one HU200 hand. Not a confidence interval.')


def report(folder, *, include_baseline=False):
    receipt,plan=policy.paths_verified(folder)
    audit=rules.verify(folder/'hands.jsonl')
    action_check=policy.main(folder)
    require(digest(Path(__file__).with_name('slumbot_match.py'))==plan['digests']['tools/slumbot_match.py'],
            'match source changed')
    rows=[json.loads(s,object_pairs_hook=rules.strict_object)
          for s in (folder/'hands.jsonl').read_text().splitlines()]
    sessions=session_audit(rows)
    errors=[json.loads(s,object_pairs_hook=rules.strict_object)
            for s in (folder/'errors.jsonl').read_text().splitlines()]
    interruptions=interruption_audit(rows,errors,receipt)
    require(len(rows)==plan['count']==receipt['hands'] and sum(r['winnings'] for r in rows)==audit['net_chips'],
            'bad match count or net')
    times=sorted(d['ms'] for r in rows for d in r['decisions'])
    require(all(math.isfinite(t) and t>=0 for t in times),'bad local time')
    for k in ('BB','BTN'):
        seat=audit['by_seat'][k]
        seat['bb100']=seat['net_chips']/seat['hands']
    result=dict(plan=plan,receipt=receipt,settlement=audit,policy=action_check,
                sessions=sessions,observed_winnings=scores(rows),
                local_decision_ms=dict(n=len(times),p50=statistics.median(times),
                            p95=quantile(times,.95),maximum=max(times)),
                scope='external online HU200 exploratory session, unpaired, no HU100 pooling',
                network='one outstanding request, anonymous, Slumbot deals; only the client RNG is seeded')
    if include_baseline:
        result['baseline_winnings']=scores(rows,'baseline_winnings')
    if errors:
        result['interruption_audit']=interruptions
    require((receipt,plan)==policy.paths_verified(folder),'match changed during scoring')
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('--include-baseline',action='store_true',
                        help='also report the server-provided difference from Slumbot self-play')
    args=parser.parse_args()
    print(json.dumps(report(args.folder,include_baseline=args.include_baseline),indent=2,allow_nan=False))
