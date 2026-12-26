#!/usr/bin/env python3
"""Replay or verify the fixed HU100 whole-river development panel."""
import argparse
import hashlib
import json
from pathlib import Path
import statistics
import subprocess
import tempfile

from evaluate import require
from mix_study import compare

ROOT = Path(__file__).resolve().parents[1]
NAME = 'hu100-river-plan-01'
N = 12
DEFAULT_SOURCE = ROOT/'reports/hu100-v1.3.1-natural.json'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def fixtures(source):
    base = json.loads(source.read_text())
    require(base['plan']['schema']=='hu100-mix-river-v2' and len(base['cases'])==96,
            'unexpected development panel')
    return [dict(r['public'],id=r['id'],native_reach=True) for r in base['cases'][:N]]


def run(source, engine, model):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp)/'roots.json'
        path.write_text(json.dumps(fixtures(source),indent=2)+'\n')
        return json.loads(subprocess.check_output([engine,'--model',model,'--ranges',path]))


def review(source, data):
    rows = data['cases']
    base = json.loads(source.read_text())
    require(data['suite']=='hu100-plan-audit-v1' and data['self_test'] and len(rows)==N and
            data['target_pct']==.3 and data['iterations']==1600 and len(fixtures(source))==N,
            'incomplete plan audit')
    for r, previous in zip(rows,base['cases']):
        require(all(r[k]==previous[k] for k in ('id','public','pot_bb')), 'wrong panel order')
        for k in ('model','old','new'):
            require(max(abs(a-b) for a,b in zip(r['narrow'][k]['br_bb'],previous[k]['br_bb']))<1e-7,
                    'original river best response changed')
        for tree in ('narrow','wide'):
            t = r[tree]
            s = t['solve']
            require(s['adopted']==(s['status']=='ok'), 'bad solve status')
            if s['adopted']:
                require(s['tables']==t['public_decisions'] and
                        abs(s['error_pct']-t['plan']['exploitability_pct'])<1e-7 and
                        0<=s['error_pct']<=data['target_pct'],'plan check failed')
            else:
                require(t['plan']==t['model'], 'expected full fallback')
        if not r['narrow']['solve']['adopted']:
            require(r['wide']['transfer']==r['wide']['model'], 'wrong fallback on transfer')
    comparisons = {}
    for tree, policy, ref in [('narrow','plan','new'),('wide','plan','new'),
                               ('wide','transfer','new'),('wide','plan','transfer')]:
        view = [dict(id=r['id'],pot_bb=r['pot_bb'],new=r[tree][policy],ref=r[tree][ref]) for r in rows]
        comparisons[f'{tree}_{policy}_vs_{ref}'] = compare(view,'ref')
    return dict(experiment=NAME, source_sha256=digest(source), source_seed=base['plan']['seed'],
                selection='First 12 river roots in hu100-v1.3.1-natural. Development only.',
                comparisons=comparisons,
                solver_median_ms={t:statistics.median(r[t]['solve']['elapsed_ms'] for r in rows)
                                  for t in ('narrow','wide')}, audit=data)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source',type=Path,default=DEFAULT_SOURCE)
    parser.add_argument('--engine',type=Path,default=ROOT/'build/plan_audit')
    parser.add_argument('--model',type=Path,default=ROOT/'.local/models/river-compact.onnx')
    parser.add_argument('--raw',type=Path,help='Review a completed plan_audit JSON instead of running it')
    args=parser.parse_args()
    if args.raw:
        raw=json.loads(args.raw.read_text())
    else:
        require(digest(args.model)==json.loads(args.source.read_text())['plan']['model_sha256'],
                'unexpected model weights')
        raw=run(args.source,args.engine,args.model)
    print(json.dumps(review(args.source,raw),indent=2,allow_nan=False))
