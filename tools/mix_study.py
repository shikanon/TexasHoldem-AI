#!/usr/bin/env python3
"""Fresh, predeclared public river roots for a simultaneous paired BR audit.

Build hu, mix_audit, mine and river_sample, then specify a new output directory.
Only observed public pre-river actions select cases. No results-based filtering.
"""
from collections import Counter
import argparse
import json
from pathlib import Path
import secrets
import statistics
import subprocess

from evaluate import describe, load, require
import scorecard as sc

COUNT=96
FILES=['tools/mix_study.py','tools/mix_audit.cpp','tools/river_audit.cpp','tools/river_sample.cpp',
       'tools/evaluate.py','src/solver.cpp','src/decision.cpp','include/hu/jam_mix.hpp',
       'include/hu/solver.hpp','include/hu/range.hpp','src/river.cpp','build/river_sample',
       'build/mine','build/mix_audit',sc.ENGINE,sc.ORT]
VERSIONS={'model':'hu100-v1','old':'hu100-v1.2.0','trial':'hu100-v1.3.0','new':'hu100-v1.3.1'}


def interval(data):
    x=describe(data)
    return {k:x[k] for k in ('mean','t95')}


def compare(rows,reference):
    def risk(r,k):
        pair=r[k]['br_bb']
        x=sum(pair)*50/r['pot_bb']
        require(abs(x-r[k]['exploitability_pct'])<1e-7,'inconsistent BR and pot')
        return x
    delta=[risk(r,'new')-risk(r,reference) for r in rows]
    differences=[[r['new']['br_bb'][s]-r[reference]['br_bb'][s] for s in (0,1)] for r in rows]
    return dict(delta_pp=interval(delta), delta_bb_per_reached_river=interval([sum(x)/2 for x in differences]),
                improved=sum(x< -1e-7 for x in delta), unchanged=sum(abs(x)<=1e-7 for x in delta),
                regressed=sum(x>1e-7 for x in delta), worst_increase_pp=max([0,*delta]),
                best_decrease_pp=max(0,-min(delta)),
                by_attacker={name:interval([x[i] for x in differences]) for i,name in enumerate(('BTN','BB'))},
                any_seat_worse=sum(max(x)>1e-7 for x in differences),
                regressions=[r['id'] for r,x in zip(rows,delta) if x>1e-7])


def summarize(rows):
    require(rows and len(set(r['id'] for r in rows))==len(rows),'duplicate or missing public roots')
    accepted=[]
    status=Counter()
    for r in rows:
        for node in r['jam_responses']:
            a,b=node['old'],node['new']
            require(a['status']==b['status'] and a['adopted']==b['adopted']==(a['status']=='ok')
                    and b['status']!='timeout','incomplete or incompatible solves')
            status[b['status']]+=1
            if b['adopted']:
                require(0<b['mix']<=1 and a['mix']==1 and
                        b['guard_br_attacker_bb_after']<=a['guard_br_attacker_bb_after']+1e-8 and
                        b['bound_chips']<=b['mix']*a['bound_chips']+1e-6,'invalid mixture')
                accepted.append(node)
    mixed=[n for n in accepted if n['new']['mix']<1]
    return dict(n=len(rows), nodes=dict(status), accepted=len(accepted), mixed=len(mixed),
                roots_with_mix=sum(r['mixed']>0 for r in rows),
                mean_mix_changed=statistics.fmean(n['new']['mix'] for n in mixed) if mixed else None,
                means_pct={k:statistics.fmean(r[k]['exploitability_pct'] for r in rows) for k in VERSIONS},
                vs_parent=compare(rows,'trial'),vs_v12=compare(rows,'old'),vs_model=compare(rows,'model'))


def run(folder):
    require(sc.version(VERSIONS['new'])['files'][sc.ENGINE]==sc.digest(sc.ROOT/sc.ENGINE),
            'expected frozen open-jam candidate')
    base=sc.version(VERSIONS['model'])
    parent=sc.version(VERSIONS['old'])
    require(base['files'][sc.MODEL]==parent['files'][sc.MODEL]==sc.BASE and
            parent['mode']=='defense' and base['mode']=='base','bad reference')
    root=sc.VERSIONS/base['name']
    model=root/sc.MODEL
    seed=str(secrets.randbits(62))
    plan=dict(schema='hu100-mix-river-v2', created=sc.now(), seed=seed, rules=sc.RULES,
              versions=VERSIONS, source_engine=base['files'][sc.ENGINE], model_sha256=sc.BASE,
              sample=COUNT, deals=1024, assets=sc.hashed(sc.ROOT,FILES),
              selection='First 96 live river starts with stacks positive from base vs River, seat zero orientation only.',
              endpoint='Paired difference in restricted BR sum / (2 x river pot), percentage points, v1.3.1 minus v1.2.0. Also compare the unguarded v1.3.0 mixture.',
              secondary='Separate seats, unscaled BB, adverse cases and comparison to permanent base.',
              scope='Offline completed solves. Equal public roots. Pointwise paired t intervals. No promotion.')
    folder.mkdir(parents=True,exist_ok=False)
    sc.save(folder/'plan.json',plan)
    log=folder/'river.jsonl'
    sc.command([root/sc.ENGINE,'arena','--model',model,'--mode','base','--opponent','river',
                '--threads','2','--seed',seed,'--deals','1024','--output',log],stdout=subprocess.DEVNULL)
    sc.command([sc.ROOT/'build/mine',log],stdout=subprocess.DEVNULL)
    config,opponent,_,info=load(log)
    require(config['seed']==seed and config['model_sha256']==info['opponent_sha256']==sc.BASE and
            opponent=='river' and not info['runtime']['new']['emergencies'],'bad self-play')
    cohort=json.loads(subprocess.check_output([sc.ROOT/'build/river_sample',log,'--public-only']))
    cases=cohort['selected']
    require(len(cases)==COUNT and all(set(q)=={'id','native_reach','actions','button','board'}
            and q['native_reach'] and not q['button'] for q in cases),'invalid sample')
    sc.save(folder/'selected.json',cases)
    with (folder/'cases.json').open('x') as out:
        sc.command([sc.ROOT/'build/mix_audit','--model',model,'--ranges',folder/'selected.json'],stdout=out)
    tested=sc.read(folder/'cases.json')
    require(tested['self_test'] and tested['versions']==VERSIONS and len(tested['cases'])==COUNT,
            'incomplete or wrong audit')
    for q,r in zip(cases,tested['cases']):
        require(r['id']==q['id'] and r['public']=={k:q[k] for k in ['board','button','actions']},
                'wrong fixture')
    require(sc.hashed(sc.ROOT,FILES)==plan['assets'] and sc.read(folder/'plan.json')==plan and
            sc.version(VERSIONS['model'])==base and sc.version(VERSIONS['old'])==parent,'changed input')
    report=dict(plan=plan,eligible=cohort['eligible'],summary=summarize(tested['cases']),
                audit_sha256=sc.digest(folder/'cases.json'),cases=tested['cases'])
    sc.save(folder/'report.json',report)
    sc.save(folder/'checksums.json',sc.hashed(folder,sorted(p.relative_to(folder) for p in folder.iterdir())))
    print(json.dumps(report['summary']))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory',type=Path)
    run(parser.parse_args().directory.resolve())
