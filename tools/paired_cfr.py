#!/usr/bin/env python3
"""One predeclared, unfiltered CFR match on a fresh common deck stream.

Run with .local/cfr-env/bin/python after freezing both defense engines.
Output folder must be new. Keep failed folders separate from completed ones.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import secrets

from evaluate import load, records, require, CFR_RELEASE
import defense_validation as dv
import scorecard as sc
from strength_review import cfr_group, cfr_summary, GROUPS, rates, latency

DEALS=5000
VERSIONS={'old':'hu100-v1.2.0','new':'hu100-v1.3.1'}
ASSETS=['tools/'+f+'.py' for f in ['paired_cfr','defense_validation','strength_review','scorecard',
                                   'evaluate','cfr_bridge','cfr_cache','cfr_download']]
ASSETS += ['tests/slumbot_replay.py','build/mine',sc.ORT]


def verify_hand(old,new,seat,sign):
    require(old['seat']==new['seat']==seat and old['cfr_trace']==new['cfr_trace'] and
            old['cfr_fallbacks']==new['cfr_fallbacks'],'different opponent path')
    outcomes=dv.replay(old,seat,sign)
    require(outcomes==dv.replay(new,seat,sign),'different settlement context')
    require(old['actions'][:-1]==new['actions'][:-1] and len(old['decisions'])==len(new['decisions']),
            'different path before final action')
    stop=len(old['decisions'])-int(outcomes is not None)
    for i in range(stop):
        a,b=old['decisions'][i],new['decisions'][i]
        require(a[:3]==b[:3] and a[4]==b[4] and a[1:3]==['river_v3','not_requested'],
                'unexpected pre-jam policy difference')
    if outcomes is None:
        require(old['actions']==new['actions'] and old['net']==new['net'],'non-jam drift')
        return None
    for h in (old,new):
        d=h['decisions'][-1]
        require((d[1]=='experimental_dcfr' and d[2]=='ok') or
                (d[1]=='river_v3' and d[2] not in ['not_requested','ok']),'unverified response')
    return outcomes


def paired(folder,plan):
    n=plan['deals']
    columns={k:[0.]*n for k in ('old','new','rb_old','rb_new')}
    groups={k:([0]*n,[0]*n,[0]*n) for k in GROUPS}
    delays={k:[] for k in VERSIONS}
    stats={}
    transitions=Counter()
    observed={side:Counter() for side in VERSIONS}
    changed=modified=0
    for side in VERSIONS:
        config,opponent,_,info=load(folder/side/'cfr.jsonl')
        require(config['seed']==plan['seed'] and config['deals']==n and opponent=='cfr' and
                config['mode']=='defense' and config['model_sha256']==sc.BASE and
                config['limit_ms']==plan['budget_ms'] and config['threads']==plan['threads']
                and not config['old'] and not config['wide'] and not config['offset'],'wrong match')
        stats[side]=info['runtime']['new']
        require(stats[side]['emergencies']==0,'emergency action')
    with (folder/'old/cfr.jsonl').open() as a,(folder/'new/cfr.jsonl').open() as b:
        before,after=records(a),records(b)
        next(before)
        next(after)
        for i in range(n):
            left,right=next(before),next(after)
            require(left['index']==right['index']==i,'wrong pairing')
            sign=dv.showdown(dv.deal(int(plan['seed']),i))
            for seat in (0,1):
                old,new=left['new'][seat],right['new'][seat]
                outcomes=verify_hand(old,new,seat,sign)
                key=cfr_group(old['cfr_trace'])
                count,net_new,net_old=groups[key]
                count[i]+=1
                net_new[i]+=new['net']
                net_old[i]+=old['net']
                if outcomes is not None:
                    transitions[old['decisions'][-1][2]+' -> '+new['decisions'][-1][2]]+=1
                    changed+=int(old['actions']!=new['actions'])
                    modified+=int(abs(dv.call_probability(new)-dv.call_probability(old))>=1e-8)
                for side,hand in [('old',old),('new',new)]:
                    columns[side][i]+=hand['net']/2
                    projected=hand['net']
                    if outcomes is not None:
                        fold,call=outcomes
                        projected=fold+dv.call_probability(hand)*(call-fold)
                        observed[side][hand['decisions'][-1][2]]+=1
                        delays[side].append(hand['decisions'][-1][3])
                    columns['rb_'+side][i]+=projected/2
    for side in VERSIONS:
        require(stats[side]['scheduled']==sum(transitions.values()) and
                stats[side]['adopted']==observed[side]['ok'] and
                stats[side]['statuses']==dict(observed[side]),'inconsistent response counts')
    return dict(rates=rates(columns),groups=cfr_summary(groups,columns),statuses=transitions,
                changed_actions=changed,changed_policies=modified,runtime=stats,
                jam_latency={k:latency(v) for k,v in delays.items()})


def validate(plan):
    require(plan['versions']=={k:sc.version(v) for k,v in VERSIONS.items()} and
            plan['assets']==sc.hashed(sc.ROOT,ASSETS) and plan['cfr_cache']==sc.cfr_identity(),
            'snapshot, evaluator or CFR cache drift')
    for snapshot in plan['versions'].values():
        require(snapshot['mode']=='defense' and snapshot['files'][sc.MODEL]==sc.BASE and
                snapshot['opponent_sources']==sc.hashed(sc.ROOT,sc.SOURCES),'opponent drift')


def run(folder):
    plan=dict(schema='hu100-cfr-paired-defense-v1',id=folder.name,planned=sc.now(),
              versions={k:sc.version(v) for k,v in VERSIONS.items()},seed=str(secrets.randbits(62)),
              deals=DEALS,rules=sc.RULES,opponents=['cfr'],probes=[],budget_ms=sc.BUDGET,
              threads=sc.THREADS,cfr_release=CFR_RELEASE,cfr_sha256=sc.CFR_DIGEST,
              cfr_cache=sc.cfr_identity(),assets=sc.hashed(sc.ROOT,ASSETS),
              endpoint='Unfiltered paired bb/100, v1.3.1 minus v1.2. Both seats averaged within each deal.',
              secondary='Conditional jam action expectation and post-play CFR lookup groups. No promotion.')
    validate(plan)
    folder.mkdir(parents=True,exist_ok=False)
    sc.save(folder/'plan.json',plan)
    for name in VERSIONS:
        (folder/name).mkdir()
    print('locked',folder/'plan.json',flush=True)
    sc.play(folder,plan,'cfr')
    result=paired(folder,plan)
    validate(plan)
    require(plan==sc.read(folder/'plan.json'),'plan changed')
    sc.save(folder/'report.json',dict(plan=plan,verified=True,completed=sc.now(),result=result,
            hands=4*DEALS,intervals='Descriptive pointwise t95 by deal. Conditional groups use ratio linearization.',
            scope='Absolute bb/100 and paired change. Terminal expectation leaves other decisions unchanged.'))
    with (folder/'report.md').open('x') as out:
        change=result['rates']['delta']['mean']
        out.write(f'# HU100 CFR 配对实战\n\n每版 {DEALS*2:,} 手。1.3.1 相对 1.2.0 为 {change:+.4f} bb/100。见 report.json。\n')
    sc.save(folder/'checksums.json',sc.hashed(folder,sorted(p.relative_to(folder)
            for p in folder.rglob('*') if p.is_file())))
    sc.verify(folder)
    print(json.dumps(result['rates']))


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    run(parser.parse_args().folder.resolve())
