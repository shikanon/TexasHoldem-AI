#!/usr/bin/env python3
"""Audit one interrupted HU200 prefix and its independently seeded continuation.

Neither input is rewritten. In particular, never manufacture a missing receipt.
The normal single-run verifier still rejects incomplete logs.
"""
import argparse
from datetime import datetime
import json
import math
from pathlib import Path
import statistics

from slumbot_report import policy, rules, scores, session_audit, quantile, require, digest, interruption_audit


def verify_plan(first, last, spec):
    require(spec['schema']=='hu100-v1-slumbot-segments-v1', 'unknown series')
    require(all(type(n) is int for n in (first['count'],last['count'],spec['original_goal'],
                                         spec['prefix_completed'],spec['continuation_count'])),
            'segment counts must be integers')
    require(first['count']==spec['original_goal']<=100000 and 0 < spec['prefix_completed'] < first['count']
            and first['count']-spec['prefix_completed']==last['count']==spec['continuation_count'],
            'wrong segment length')
    for seed in (first['action_seed'],last['action_seed']):
        require(type(seed) is str and 0<len(seed)<=20 and seed.isdecimal() and
                str(int(seed))==seed and int(seed)<2**64, 'invalid seed')
    require(last['action_seed']==spec['continuation_seed']!=first['action_seed'], 'seed mismatch')
    require(datetime.fromisoformat(first['created']) < datetime.fromisoformat(spec['created'])
            < datetime.fromisoformat(last['created']), 'late segment plan')
    shared = ('version','mode','initial','blinds','digests','endpoint','concurrent_requests','protocol')
    require(all(first[k]==last[k] for k in shared) and first['concurrent_requests']==1 and
            first['endpoint']=='https://slumbot.com/slumbot/api/', 'incompatible games')
    require(first['digests']['tools/slumbot_match.py']==digest(Path(__file__).with_name('slumbot_match.py')),
            'match program drift')
    policy.verify_inputs(first)


def header(prefix, continuation):
    tail=continuation/'tail'
    spec=policy.read(continuation/'segments.json')
    first,last=policy.read(prefix/'plan.json'),policy.read(tail/'plan.json')
    verify_plan(first,last,spec)
    require(not (prefix/'receipt.json').exists(), 'expected interrupted prefix without receipt')
    require({f:digest(prefix/f) for f in ('plan.json','hands.jsonl','errors.jsonl')}==spec['prefix_digests'],
            'prefix changed since continuation plan')
    require((prefix/'errors.jsonl').stat().st_size==0, 'unsupported interrupted prefix with RNG skips')
    return spec,first,last


def logs(folder):
    rows=[json.loads(line,object_pairs_hook=rules.strict_object)
          for line in (folder/'hands.jsonl').read_bytes().splitlines()]
    sessions=session_audit(rows)
    require(all(type(r['session']) is int and r['session']>0 for r in rows) and
            all(a['session']<=b['session'] for a,b in zip(rows,rows[1:])), 'invalid session order')
    return rows,sessions


def prefix_audit(folder,spec,plan):
    settlement=rules.verify(folder/'hands.jsonl')
    rows,sessions=logs(folder)
    require(settlement['hands']==spec['prefix_completed']==len(rows) and settlement['first_index']==0
            and set(sessions)=={1} and settlement['log_sha256']==spec['prefix_digests']['hands.jsonl'],
            'invalid prefix')
    actions=policy.replay_rows(folder,plan,settlement,{})
    return rows,dict(receipt=None, plan=plan, sessions=sessions, policy=actions, settlement=settlement,
                     scope='Verified completed rows only. SHA-256 recorded at restart, not at initial shutdown.')


def merged(rows,parts):
    n=len(rows)
    sums={key:sum(p['settlement'][key] for p in parts) for key in
          ('hands','net_chips','wins','losses','ties','decisions','actions','showdowns','folds')}
    require(n==sums['hands']==sums['wins']+sums['losses']+sums['ties']==sums['showdowns']+sums['folds']
            and sums['net_chips']==sum(r['winnings'] for r in rows),'aggregate mismatch')
    sums.update(net_bb=sums['net_chips']/100,bb100=sums['net_chips']/n)
    by_seat={}
    for pos,name in enumerate(['BB','BTN']):
        points=[r['winnings'] for r in rows if r['client_pos']==pos]
        require(points,'both positions required')
        by_seat[name]=dict(hands=len(points),net_chips=sum(points),bb100=statistics.fmean(points))
    sums['by_seat']=by_seat
    times=sorted(d['ms'] for r in rows for d in r['decisions'])
    require(len(times)==sums['decisions'] and all(math.isfinite(t) and t>=0 for t in times),
            'invalid timing rows')
    return dict(settlement=sums,observed_winnings=scores(rows),baseline_winnings=scores(rows,'baseline_winnings'),
                local_decision_ms=dict(n=len(times),p50=statistics.median(times),
                                        p95=quantile(times,.95),maximum=max(times)),
                policy=dict(probabilities=sum(p['policy']['probabilities'] for p in parts),
                            exact_actions_and_distributions=all(p['policy']['exact_actions_and_distributions']
                                                                for p in parts)))


def report(prefix,continuation):
    tail=continuation/'tail'
    spec,first,last=header(prefix,continuation)
    receipt,plan=policy.paths_verified(tail)
    require(plan==last and receipt['hands']==spec['continuation_count'] and
            receipt['sha256']['hands.jsonl']!=spec['prefix_digests']['hands.jsonl'], 'wrong tail')
    a,old=prefix_audit(prefix,spec,first)
    b,sessions=logs(tail)
    errors=[json.loads(line,object_pairs_hook=rules.strict_object)
            for line in (tail/'errors.jsonl').read_bytes().splitlines()]
    new=dict(receipt=receipt,plan=last,sessions=sessions,policy=policy.main(tail),
             settlement=rules.verify(tail/'hands.jsonl'),interruptions=interruption_audit(b,errors,receipt))
    require(len(b)==receipt['hands'] and len(a)+len(b)==spec['original_goal'] and
            receipt['sessions']==receipt['interrupted_requests']+1 and
            all(1<=s<=receipt['sessions'] for s in sessions),'wrong number of hands or sessions')
    result=merged(a+b,[old,new])
    total=result['settlement']['net_chips']
    missing=1+len(errors)
    result['max_unobserved_hands']=missing
    result['sensitivity_bb100']=[(total+missing*x)/(len(a)+len(b)+missing) for x in (-20000,20000)]
    require((spec,first,last)==header(prefix,continuation) and
            (receipt,last)==policy.paths_verified(tail),'segments changed during audit')
    result.update(schema='hu100-v1-slumbot-segment-audit-v1',segment_plan=spec,
                  segment_plan_sha256=digest(continuation/'segments.json'),
                  sessions=len(old['sessions'])+len(sessions),process_interruptions=1,
                  logged_request_errors=receipt['interrupted_requests'],
                  segments=dict(interrupted_prefix=old,continuation=new),
                  scope='Two segments. One possible unresolved hand per interruption. '
                        'Sensitivity is separate from sampling uncertainty. HU200 only.')
    return result


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix',type=Path)
    parser.add_argument('continuation',type=Path)
    args=parser.parse_args()
    print(json.dumps(report(args.prefix,args.continuation),indent=2,allow_nan=False))
