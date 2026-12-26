#!/usr/bin/env python3
"""Verify completed six-at-a-time audit chunks and summarize paired natural river starts."""
import argparse
from collections import Counter
import json
import math
from pathlib import Path
import random
import statistics

from evaluate import quantile, require
from performance_gate import replay
from river_sample import COUNT, FILES, sc, summary


def fraction(k,n):
    z=statistics.NormalDist().inv_cdf(.975)
    x=k/n
    center=x+z*z/(2*n)
    d=z*math.sqrt(x*(1-x)/n+z*z/(4*n*n))
    return dict(count=k,rate=x,wilson95=[max(0,(center-d)/(1+z*z/n)),min(1,(center+d)/(1+z*z/n))])


def stats(rows):
    n=len(rows)
    deltas=[]
    worse=[0,0]
    any_worse=0
    for row in rows:
        v0,v1=row['model'],row['defense']
        deltas.append(v1['exploitability_pct']-v0['exploitability_pct'])
        # Security loss for p is BR of 1-p minus a constant, the game value.
        loss=[v1['br_bb'][1-i]-v0['br_bb'][1-i] for i in (0,1)]
        for i in (0,1):
            worse[i]+=loss[i]>1e-7
        any_worse+=max(loss)>1e-7
    rng=random.Random(20261226)
    bootstrap=sorted(statistics.fmean(rng.choices(deltas,k=n)) for _ in range(10000))
    return dict(bootstrap95_delta_pp=[quantile(bootstrap,p) for p in (.025,.975)],
                average_regression=fraction(sum(d>1e-7 for d in deltas),n),
                security_loss_increase=dict(BTN=fraction(worse[0],n),BB=fraction(worse[1],n),
                                            either_seat=fraction(any_worse,n)),
                tolerance='1e-7 percentage point for average and 1e-7 BB for seat',
                resampling='10000 paired draws of public roots; Wilson intervals for regression counts')


def verify(folder):
    checks=sc.read(folder/'checksums.json')
    require(set(checks)=={p.name for p in folder.iterdir()}-{'checksums.json'} and
            checks==sc.hashed(folder,checks.keys()),'incomplete or changed run')
    report=sc.read(folder/'report.json')
    plan=report['plan']
    require(plan==sc.read(folder/'plan.json') and plan['schema']=='hu100-natural-river-v1'
            and plan['assets']==sc.hashed(sc.ROOT,FILES),'identity mismatch')
    cohort=sc.read(folder/'sample.json')
    require(len(cohort['selected'])==COUNT==len(report['cases']) and
            cohort['eligible']==report['eligible']>=COUNT, 'wrong cohort size')
    totals=Counter()
    max_events=0
    for i in range(0,COUNT,6):
        inputs=sc.read(folder/f'input-{i:03d}.json')
        results=sc.read(folder/f'output-{i:03d}.json')['cases']
        require(inputs==cohort['selected'][i:i+6] and len(results)==6,'batch mismatch')
        for j,r in enumerate(results):
            state=replay(r['public'])
            require({k:r[k] for k in report['cases'][i+j]}==report['cases'][i+j] and
                    r['id']==inputs[j]['id'] and state['street']==3 and
                    state['actor']==1 and state['bet']==[0,0] and min(state['stack'])>0,'bad public node')
            for node in r['jam_responses']:
                totals[node['status']]+=1
                if node['status']=='ok':
                    max_events=max(max_events,len(node['history']))
                    require(node['gap_pct_pre_jam']<=.3 and node['forced_jam_attacker_bb_after']<=
                            node['forced_jam_attacker_bb_before'] and
                            node['guard_br_attacker_bb_after']<node['guard_br_attacker_bb_before'],'bad guard')
    require(max_events<=32 and summary(report['cases'])==report['summary'],'invalid history or aggregate')
    report.update(checksums_sha256=sc.digest(folder/'checksums.json'),
                  reference=sc.digest(sc.ROOT/'versions/hu100-v1/release.json'),
                  candidate=sc.digest(sc.ROOT/'versions/hu100-v1.1.0/release.json'),
                  last_selected_index=int(report['cases'][-1]['id'].split('-')[-1]),
                  jam_nodes=dict(totals),max_adopted_history=max_events,paired=stats(report['cases']))
    return report


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('directory',type=Path)
    print(json.dumps(verify(p.parse_args().directory),indent=2,allow_nan=False))
