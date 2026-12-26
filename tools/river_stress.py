"""Paired scripted-opponent EV diagnostics on the first 16 expanded-study roots."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json
import math
import statistics
import subprocess

from evaluate import describe, require
from expanded_study import seal
import scorecard as sc

N = 16
BINARY = 'build/river_stress'
ASSETS = [BINARY, 'tools/river_stress.cpp', 'tools/river_stress.py', 'src/arena.cpp',
          'tools/river_audit.cpp', 'include/hu/river_strategy.hpp', 'include/hu/opening_guard.hpp',
          'tools/evaluate.py', 'src/solver.cpp', sc.ENGINE, sc.ORT]
METRICS = ('ev_bb', 'overfold_bb', 'overcall_bb')
OPPONENTS = ('maniac','nit')


def validate(r, q):
    require(r['id']==q['id'] and r['public']=={k:q[k] for k in ('board','button','actions')}
            and r['native_reach'] and set(r['opponents'])==set(OPPONENTS)
            and 0<r['compatible_mass']<=1+1e-9 and r['compatible_pairs']==1070190,
            'incorrect paired public root')
    for pair in r['opponents'].values():
        for side in ('new','old'):
            require(len(pair[side])==2, 'incorrect seat count')
            for v in pair[side]:
                require(abs(v['terminal_mass_ratio']-1)<1e-7 and abs(v['ev_bb'])<=100+1e-7
                        and v['planned']>0 and v['fallback']==0
                        and all(0<=v[k]<=200+1e-7 for k in METRICS[1:]), 'invalid EV or incomplete solve')
        for k in METRICS:
            delta=sum(x[k]-y[k] for x,y in zip(pair['new'],pair['old']))/2
            require(math.isclose(delta,pair['delta'][k],abs_tol=1e-9), 'incorrect paired EV difference')


def summarize(rows):
    require(len(rows)==N and len(set(r['id'] for r in rows))==N, 'incomplete scripted panel')
    result={}
    for name in OPPONENTS:
        panel=[r['opponents'][name] for r in rows]
        metrics={}
        for k in METRICS:
            means={side:statistics.fmean(v[k] for p in panel for v in p[side]) for side in ('old','new')}
            # describe takes chips, i.e. 100 x actual BB at these stakes.
            samples=[p['delta'][k]*100 for p in panel]
            stats=describe(samples,2)
            metrics[k]=dict(**means,delta=stats['mean']/100,
                            simultaneous95=[v/100 for v in stats['simultaneous95']],
                            positive=sum(x>1e-7 for x in samples),negative=sum(x< -1e-7 for x in samples))
        result[name]=metrics
    return result


def run(panel,folder,jobs):
    require(1<=jobs<=4,'expected 1..4 offline processes')
    folder.mkdir(parents=True,exist_ok=True)
    plan=sc.read(panel/'plan.json')
    require(plan['mode']=='robust' and plan['versions']['old']=='hu100-v1.4.0' and
            sc.hashed(sc.ROOT,plan['assets'])==plan['assets'], 'wrong or changed expanded panel')
    checkpoints=sc.read(panel/'selection.json')
    require(sc.digest(panel/'river.jsonl')==checkpoints['log_sha256'], 'changed deck log')
    inputs=checkpoints['selected'][:N]
    model=sc.VERSIONS/plan['versions']['new']/sc.MODEL
    assets=sc.hashed(sc.ROOT,ASSETS)
    require(sc.digest(model)==plan['model_sha256']==sc.BASE and
            assets[sc.ENGINE]==plan['engines']['new'], 'engine or model drift')
    spec=dict(schema='hu100-stress-panel-v1', versions=plan['versions'], n=N,
              selection_sha256=sc.digest(panel/'selection.json'), panel_sha256=sc.digest(panel/'plan.json'),
              assets=assets,model_sha256=sc.BASE)
    seal(folder,'plan.json',spec)
    def run_one(i):
        q=inputs[i]
        name=f'case-{i:02d}'
        src=folder/(name+'.in.json')
        dest=folder/(name+'.json')
        seal(folder,src.name,[q])
        if not dest.exists():
            require(not (folder/(name+'.digest')).exists(),'missing result')
            raw=subprocess.check_output([sc.ROOT/BINARY,'--model',model,'--ranges',src])
            seal(folder,dest.name,json.loads(raw))
        seal(folder,name+'.digest',dict(input=sc.digest(src),output=sc.digest(dest),plan=sc.digest(folder/'plan.json')))
        data=sc.read(dest)
        require(data['self_test'] and data['suite']=='hu100-river-stress-v1' and
                len(data['cases'])==1,'invalid stress response')
        r=data['cases'][0]
        validate(r,q)
        return r
    with ThreadPoolExecutor(jobs) as pool:
        rows=list(pool.map(run_one,range(N)))
    require(assets==sc.hashed(sc.ROOT,ASSETS) and
            sc.digest(panel/'selection.json')==spec['selection_sha256'] and
            sc.digest(panel/'plan.json')==spec['panel_sha256'], 'study drift')
    summary=summarize(rows)
    seal(folder,'report.json',dict(plan=spec,summary=summary,cases=rows,
        units='BB per root averaged over both seats. New minus old. Two simultaneous EV intervals. '
              'Fold and call losses are secondary. Prior-street play is not scripted.'))
    print(json.dumps(summary,indent=2))


if __name__=='__main__':
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('panel',type=Path)
    cli.add_argument('folder',type=Path)
    cli.add_argument('--jobs',type=int,default=1)
    args=cli.parse_args()
    run(args.panel,args.folder,args.jobs)
