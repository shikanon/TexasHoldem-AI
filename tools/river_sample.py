#!/usr/bin/env python3
"""Additional, post-development river test. No tuning and no promotion decision."""
import argparse
import json
from pathlib import Path
import secrets
import statistics
import subprocess

import scorecard as sc
from evaluate import describe, require, load

FILES = ['tools/river_sample.py', 'tools/river_sample.cpp', 'tools/river_audit.cpp',
         'src/solver.cpp', 'src/decision.cpp', 'include/hu/solver.hpp',
         'build/river_sample', 'build/river_audit', 'build/mine', sc.ENGINE, sc.ORT]
COUNT = 96


def summary(rows):
    for k in ['model', 'defense']:
        for row in rows:
            val = sum(row[k]['br_bb']) * 50 / row['pot_bb']
            require(abs(row[k]['exploitability_pct']-val)<1e-7, 'invalid local BR')
    before, after = [[r[key]['exploitability_pct'] for r in rows] for key in ['model', 'defense']]
    delta = [b-a for a,b in zip(before,after)]
    def interval(values):
        stats = describe(values)
        return dict(mean=stats['mean'],t95=stats['t95'])
    def risk(r, key):
        return sum(r[key]['br_bb'])/2
    return dict(n=len(rows), baseline_mean_pct=statistics.fmean(before), candidate_mean_pct=statistics.fmean(after),
                delta_percentage_points=interval(delta),
                delta_bb_per_reached_river=interval([risk(r,'defense')-risk(r,'model') for r in rows]),
                attacker_br_delta_bb={seat:interval([r['defense']['br_bb'][i]-r['model']['br_bb'][i]
                                           for r in rows]) for i,seat in enumerate(['BTN','BB'])},
                mean_pot_bb=statistics.fmean(r['pot_bb'] for r in rows),
                improved=sum(d < -1e-7 for d in delta), unchanged=sum(abs(d)<=1e-7 for d in delta),
                regressed=sum(d > 1e-7 for d in delta),
                largest_increase_pp=max(0,max(delta)), largest_decrease_pp=max(0,-min(delta)))


def run(folder, replay_seed=None):
    base=sc.version('hu100-v1')
    candidate=sc.version('hu100-v1.1.0')
    require(base['files'][sc.MODEL]==candidate['files'][sc.MODEL]==sc.BASE and
            base['mode']=='base' and candidate['mode']=='defense' and
            candidate['files'][sc.ENGINE]==sc.digest(sc.ROOT/sc.ENGINE), 'unexpected candidates')
    assets=sc.hashed(sc.ROOT, FILES)
    inventory=sc.read(sc.ROOT/'versions/hu100-v1.1.0/archive.json')['files']
    require(all(inventory[k]['sha256']==assets[k] for k in FILES if k in inventory),
            'archived source or executable changed')
    require(replay_seed is None or 0 <= replay_seed < 2**62, 'invalid replay seed')
    seed=secrets.randbits(62) if replay_seed is None else replay_seed
    plan=dict(schema='hu100-natural-river-v1', created=sc.now(), seed=str(seed),
              rules=sc.RULES, generation='hu100-v1 base versus river, first orientation only',
              deals=1024, sample=COUNT, selection='first live river starts with both stacks positive, by deal index',
              endpoint='mean paired change in restricted exploitability as percentage points of the river pot',
              note='supplemental stress test after development; no selection on actions at the river or results',
              is_replay=replay_seed is not None, assets=assets)
    folder.mkdir(parents=True,exist_ok=False)
    sc.save(folder/'plan.json',plan)
    root=sc.VERSIONS/base['name']
    model=root/sc.MODEL
    log=folder/'deals.jsonl'
    sc.command([root/sc.ENGINE,'arena','--model',model,'--mode','base','--opponent','river',
                '--threads','2','--seed',seed,'--deals',1024,'--output',log],stdout=subprocess.DEVNULL)
    sc.command([sc.ROOT/'build/mine',log],stdout=subprocess.DEVNULL)
    config,opp,_,info=load(log)
    require(config['seed']==str(seed) and config['model_sha256']==info['opponent_sha256']==sc.BASE and
            opp=='river' and not info['runtime']['new']['emergencies'],'wrong model or invalid game')
    with (folder/'sample.json').open('x') as f:
        sc.command([sc.ROOT/'build/river_sample',log,model],stdout=f)
    cohort=sc.read(folder/'sample.json')
    selected=cohort['selected']
    require(len(selected)==COUNT and len({r['id'] for r in selected})==COUNT,'duplicate index')
    rows=[]
    for i in range(0,COUNT,6):
        chunk=selected[i:i+6]
        ranges=folder/f'input-{i:03d}.json'
        result=folder/f'output-{i:03d}.json'
        sc.save(ranges,chunk)
        with result.open('x') as f:
            sc.command([sc.ROOT/'build/river_audit','--model',model,'--ranges',ranges,'--policy','defense'],stdout=f)
        block=sc.read(result)
        require(block['self_test'] and len(block['cases'])==6, 'incomplete evaluation')
        for case,query in zip(block['cases'],chunk):
            require(case['id']==query['id'] and
                    case['public']=={k:v for k,v in query.items() if k not in ('id','ranges')},
                    'wrong audit state')
            require(all(n['status']!='timeout' for n in case['jam_responses']),'offline search timeout')
            rows.append({k:case[k] for k in ['id','public','pot_bb','model','defense']})
        print('restricted BR',len(rows),'of',COUNT,flush=True)
    require(sc.hashed(sc.ROOT, FILES)==assets and sc.read(folder/'plan.json')==plan,'tool or plan drift')
    report=dict(plan=plan,eligible=cohort['eligible'],summary=summary(rows),cases=rows,
                scope='conditional on reaching a live river in HU100 base self-play; offline completed solves, '
                      'restricted betting tree, pointwise paired t intervals; not a full-game win rate')
    sc.save(folder/'report.json',report)
    sc.save(folder/'checksums.json',sc.hashed(folder,sorted(p.relative_to(folder) for p in folder.iterdir())))
    print(json.dumps(report['summary']))


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('directory',type=Path)
    cli.add_argument('--replay-seed',type=int,help='repeat an existing sample, never count as fresh evidence')
    args=cli.parse_args()
    run(args.directory.resolve(),args.replay_seed)
