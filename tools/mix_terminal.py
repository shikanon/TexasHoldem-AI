#!/usr/bin/env python3
"""Matched terminal projections on every adopted parent node, holding availability fixed.

Only a hero's terminal response changes. The child process receives public actions,
board, button and hero hand only. Settlement and counterfactuals are computed in
Python after receiving the decision. This is not another realized match.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import statistics
import subprocess
import sys

import defense_validation as dv
from evaluate import describe, records, require
import performance_gate as gate
import scorecard as sc
import strength_review


def interpolate(p0,p1,x):
    require(0<=p0<=1 and 0<=p1<=1 and 0<x<=1,'bad mixture inputs')
    return (1-x)*p0+x*p1


def aggregate(rows,n,names):
    columns={name:[0.]*n for name in names}
    seen=set()
    for row in rows:
        key=(row['opponent'],row['index'],row['seat'])
        require(key not in seen and 0<=key[1]<n and key[2] in (0,1),'duplicate or invalid hand')
        seen.add(key)
        columns[key[0]][key[1]]+=row['delta_chips']/2
    return dict(by_opponent={k:describe(v) for k,v in columns.items()},
                equal_opponent=describe([statistics.fmean(s) for s in zip(*columns.values())]))


def selected(folder,plan):
    for name in plan['opponents']:
        with (folder/'new'/(name+'.jsonl')).open() as m, (folder/'old'/(name+'.jsonl')).open() as b:
            parent,base=records(m),records(b)
            next(parent)
            next(base)
            for i in range(plan['deals']):
                a,z=next(parent),next(base)
                require(a['index']==z['index']==i,'unpaired deal')
                for seat,(hand,old) in enumerate(zip(a['new'],z['new'])):
                    if not hand['decisions'] or hand['decisions'][-1][1]!='experimental_dcfr':
                        continue
                    require(hand['decisions'][-1][2]=='ok' and hand['actions'][:-1]==old['actions'][:-1],
                            'admission or history mismatch')
                    deck=dv.deal(int(plan['seed']),i)
                    q=dict(button=0,hand=''.join(deck[seat:4:2]),board=''.join(deck[4:]),
                           actions=hand['actions'][:-1])
                    yield q,dict(opponent=name,index=i,seat=seat),hand,old,deck


def run(folder,target):
    before=sc.digest(folder/'checksums.json')
    plan=sc.verify(folder)['plan']
    parent=strength_review.review(folder,'hu100-v1.2.0')['panel']['overall']
    files=[sc.ENGINE,sc.OPPONENT,sc.ORT,'tools/mix_terminal.py','tools/strength_review.py',
           'tools/defense_validation.py','tools/performance_gate.py']
    assets=sc.hashed(sc.ROOT,files)
    require(assets[sc.OPPONENT]==sc.BASE and plan['profile']=='holdout','wrong cohort')
    require(assets[sc.ENGINE]==sc.version('hu100-v1.3.1')['files'][sc.ENGINE],
            'expected frozen v1.3.1 build')
    protocol=dict(schema='hu100-mix-terminal-v1',source=plan['id'],checksums_sha256=before,
                  candidate='hu100-v1.3.1',parent='hu100-v1.2.0',base='hu100-v1',assets=assets,
                  opponents=plan['opponents'],deals=plan['deals'],seed=gate.SEED,created=sc.now(),
                  budget_ms=sc.BUDGET,threads=sc.THREADS,
                  endpoint='Change in last call/fold expectation, v1.3.1 minus v1.2, all duplicate deals.',
                  eligibility='Re-evaluate every v1.2 adoption only. Other nodes fixed to v1.2. Resource misses use base.',
                  scope='Conditional projection, common parent admission set. No new hands or unconditional runtime claim.')
    target.mkdir(parents=True,exist_ok=False)
    sc.save(target/'plan.json',protocol)
    rows=[]
    cmd=[sc.ROOT/sc.ENGINE,'batch','--model',sc.ROOT/sc.OPPONENT,'--mode','defense',
         '--seed',str(gate.SEED),'--threads',str(sc.THREADS),'--limit-ms',str(sc.BUDGET)]
    with subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        for q,meta,hand,old,deck in selected(folder,plan):
            proc.stdin.write(json.dumps(q)+'\n')
            proc.stdin.flush()
            a=json.loads(proc.stdout.readline())
            checked=gate.validate(a,gate.replay(q),'defense')
            require(checked['scheduled'] and checked['source']!='emergency','failed replay')
            p0=dv.call_probability(old)
            p1=dv.call_probability(hand)
            p2=dict(a['policy']).get('c',0.)
            require(abs(dict(a.get('baseline',a['policy'])).get('c',0.)-p0)<1e-8,'base drift')
            if checked['eligible']:
                x=a['defense_mix']
                require(abs(interpolate(p0,p1,x)-p2)<1e-8 and
                        a['defense_after']['br_chips']<=a['full_br_chips'],'policy drift')
            else:
                require(a['status'] in ('memory_pressure','range_budget','timeout','no_budget','stale')
                        and abs(p2-p0)<1e-8,'unexpected gate drift')
                x=None
            fold,call=dv.replay(hand,meta['seat'],dv.showdown(deck))
            rows.append(dict(**meta,status=a['status'],mix=x,p_base=p0,p_parent=p1,p_new=p2,
                             elapsed_ms=a['elapsed_ms'],delta_chips=(p2-p1)*(call-fold)))
            if len(rows)%10==0:
                print(len(rows),'of',parent['adopted'],file=sys.stderr,flush=True)
        proc.stdin.close()
        require(not proc.wait(timeout=5) and not proc.stdout.read(),'unclean shutdown')
    require(len(rows)==parent['adopted'] and sc.hashed(sc.ROOT,files)==assets and
            sc.verify(folder)['plan']==plan and sc.digest(folder/'checksums.json')==before,
            'missing nodes or changed inputs')
    summary=aggregate(rows,plan['deals'],plan['opponents'])
    report=dict(plan=protocol,units='bb/100, pointwise paired t95, 1 observation per shared deal',
                status=Counter(r['status'] for r in rows),mixed=sum(r['mix'] is not None and r['mix']<1 for r in rows),
                changed=sum(abs(r['p_parent']-r['p_new'])>1e-8 for r in rows),
                parent_adopted=len(rows),delta=summary,rows=rows)
    sc.save(target/'report.json',report)
    print(json.dumps(summary))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    parser.add_argument('target',type=Path)
    args=parser.parse_args()
    run(args.folder,args.target)
