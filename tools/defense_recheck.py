#!/usr/bin/env python3
"""Resource sensitivity only. Replay every resource fallback, leaving primary results intact."""
from collections import Counter
import argparse
import json
from pathlib import Path
import subprocess

import defense_validation as dv
import scorecard as sc
from evaluate import require
import performance_gate as gate


def blocked(folder):
    report=sc.verify(folder)
    plan=report['plan']
    candidate=plan['versions']['new']
    require(candidate==sc.version('hu100-v1.1.0') and candidate['mode']=='defense','unexpected candidate')
    selected=[]
    for name in plan['opponents']:
        with (folder/'new'/(name+'.jsonl')).open() as src:
            header=json.loads(next(src))
            require(header['seed']==plan['seed'] and header['mode']=='defense','unexpected cohort')
            for i in range(plan['deals']):
                row=json.loads(next(src))
                require(row['index']==i,'wrong index')
                for hand in row['new']:
                    trace=hand['decisions']
                    if not trace or trace[-1][2] not in ('memory_pressure','range_budget','timeout','no_budget'):
                        continue
                    seat=hand['seat']
                    deck=dv.deal(int(plan['seed']),i)
                    payouts=dv.replay(hand,seat,dv.showdown(deck))
                    require(payouts and trace[-1][1]=='river_v3','expected base fallback on river jam')
                    # The subprocess receives no counterfactual values or opponent cards.
                    q=dict(button=0,hand=''.join(deck[seat:4:2]),board=''.join(deck[4:]),
                           actions=hand['actions'][:-1])
                    selected.append((q,dict(opponent=name,index=i,seat=seat,original=trace[-1][2]),
                                     dv.call_probability(hand),payouts))
    return plan,selected


def run(folder):
    plan,selected=blocked(folder)
    root=sc.VERSIONS/'hu100-v1.1.0'
    cmd=[root/sc.ENGINE,'batch','--model',root/sc.MODEL,'--mode','defense','--seed','111',
         '--threads',str(plan['threads']),'--limit-ms',str(plan['budget_ms'])]
    results=[]
    if selected:
        response=subprocess.run(cmd,input=''.join(json.dumps(row[0])+'\n' for row in selected),
                                text=True,capture_output=True,check=True,timeout=10+4*len(selected))
        replies=response.stdout.splitlines()
        require(len(replies)==len(selected),'incomplete recheck')
        for raw,(q,meta,old,(fold,call)) in zip(replies,selected):
            a=json.loads(raw)
            gate.validate(a,gate.replay(q),'defense')
            require(a['source']!='emergency','emergency on recheck')
            require(abs(dict(a.get('baseline',a['policy'])).get('c',0)-old)<1e-8,'base distribution drift')
            new=dict(a['policy']).get('c',0)
            results.append(dict(**meta,status=a['status'],source=a['source'],p_call_before=old,p_call_after=new,
                                expected_delta_chips=(new-old)*(call-fold),elapsed_ms=a['elapsed_ms']))
    return dict(run=plan['id'],n=len(results),rows=results,
                original=Counter(x['original'] for x in results),recheck=Counter(x['status'] for x in results),
                scope='Resource-fallback subset only. Fresh process, observed payoffs, no edits to primary metrics.')


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('folder',type=Path)
    print(json.dumps(run(p.parse_args().folder),indent=2,allow_nan=False))
