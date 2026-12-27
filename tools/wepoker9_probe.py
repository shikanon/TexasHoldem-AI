"""Serial synthetic root probes, never a strength or profit estimate."""
import argparse
import hashlib
import json
import math
import resource
import subprocess
import sys
import time
from pathlib import Path

from wepoker9_study import ENGINE, roots, stacks


def situations():
    for name, actions, board, seat in roots():
        yield name, actions, board, seat
    folded = [[i, 'f'] for i in range(3, 7)]
    three = [[2,'r18']]+folded+[[7,'f'],[8,'c'],[0,'f'],[1,'c']]
    four = [[2,'r18']]+folded+[[7,'c'],[8,'c'],[0,'f'],[1,'c']]
    yield 'blind_isolation', [[i,'f'] for i in range(2,7)]+[[7,'c'],[8,'c']], '', 0
    yield 'cold_four_bet', [[2,'r18']]+folded+[[7,'r54']], '', 8
    yield 'squeeze_SB', [[2,'r18']]+folded+[[7,'c'],[8,'c']], '', 0
    yield 'three_way_turn', three+[[1,'x'],[2,'r30'],[8,'c'],[1,'c']], 'Js8s2d4h', 1
    yield 'four_way_raise', four+[[1,'x'],[2,'r36'],[7,'c']], 'Js8s2d', 8
    yield 'nine_way_flop', [[i,'c'] for i in range(2,9)]+[[0,'c'],[1,'x']], 'Js8s2d', 0
    yield 'three_way_river', three+[[1,'x'],[2,'x'],[8,'x']]*2+[[1,'x'],[2,'r36']], 'Js8s2d4h9c', 8


def ask(p, q, actor):
    t = time.monotonic()
    p.stdin.write(json.dumps(q)+'\n')
    p.stdin.flush()
    r = json.loads(p.stdout.readline())
    ms = round(1000*(time.monotonic()-t), 3)
    if r.get('actor')!=actor or 'error' in r:
        raise RuntimeError((q,r))
    return r, ms


def run(p, seed, budget):
    cfg = dict(op='solve',profile='wpk9-each-1sb',mode='flop_only',rounding='floor',
        allocation='proportional',sb=3,bb=6,button=8,stack=stacks('100'),
        seed=seed,budget_ms=budget,iterations=169,actions=[],board='')
    coverage=[]
    for suffix in ('1sb','1bb'):
        for mode in ('flop_only','every_hand','fixed100'):
            rows = []
            for model in ('rollout','multiway'):
                r, ms = ask(p, dict(cfg,profile='wpk9-each-'+suffix,mode=mode,continuation=model),2)
                if sum(v['visits'] for v in r['rows'].values())!=r['iterations']:
                    raise RuntimeError('inconsistent visits')
                rows.append(dict(model=model,ms=ms,completed=r['iterations'],limited=r['limited'],
                                 classes=len(r['rows']),actions=len(r['actions'])))
            coverage.append(dict(ante=suffix,mode=mode,rows=rows))
    cases=[]
    for name, actions, board, actor in situations():
        q=dict(cfg,actions=actions,board=board,continuation='multiway',iterations=32,
               mode='fixed100',stack=stacks('mixed'))
        r,ms=ask(p,q,actor)
        for item in r['rows'].values():
            if not math.isclose(sum(item['prob']),1.) or min(item['prob'])<0:
                raise RuntimeError('invalid probabilities')
        cases.append(dict(name=name,field=r['field'],pot=r['pot'],ms=ms,completed=r['iterations'],
                          limited=r['limited'],classes=len(r['rows']),sizes=len(r['actions'])))
    decisions=[]
    for name, actions, board, actor in situations():
        settings = {
            'unopened_UTG': ('AcKh',5408,'flop_only'),
            'squeeze_BTN': ('QdQh',6400,'fixed100'),
            'three_way_turn': ('AsKs',2400,'every_hand'),
            'four_way_raise': ('JcTh',2400,'fixed100'),
            'nine_way_flop': ('7c7h',1600,'flop_only'),
            'three_way_river': ('AsKs',2400,'every_hand'),
        }
        if name not in settings:
            continue
        hole,it,mode=settings[name]
        q=dict(cfg,op='decide',actions=actions,board=board,continuation='multiway',seat=actor,
               iterations=it,mode=mode,hole=hole)
        r,ms=ask(p,q,actor)
        if r['action'] not in r['actions']:
            raise RuntimeError('illegal decision')
        decisions.append(dict(name=name,request=q,ms=ms,reply=r))
    return dict(schema='wpk9-probe-v3',seed=seed,budget_ms=budget,
        engine_sha256=hashlib.sha256(ENGINE.read_bytes()).hexdigest(),
        scope='Synthetic coverage and timing in one serial JSONL worker, excluding launch and Trainer.',
        coverage=coverage,mixed_stack_roots=cases,decisions=decisions)


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('output',type=Path)
    ap.add_argument('--seed',type=int,default=17)
    ap.add_argument('--budget-ms',type=int,default=2300)
    a=ap.parse_args()
    if a.output.exists() or not (0<=a.seed<2**31 and 1<=a.budget_ms<=2400):
        ap.error('use a new output file and valid limits')
    with subprocess.Popen([str(ENGINE)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as p:
        result=run(p,a.seed,a.budget_ms)
        p.stdin.close()
    if p.returncode:
        raise RuntimeError('engine failed')
    peak=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    result['child_max_rss_mib']=round(peak/(2**20 if sys.platform=='darwin' else 1024),2)
    with a.output.open('x') as f:
        json.dump(result,f,allow_nan=False,indent=2)
        f.write('\n')
    print('engine peak RSS MiB',result['child_max_rss_mib'])
    for d in result['decisions']:
        r=d['reply']
        print(d['name'],d['ms'],r['iterations'],r['visits'],r.get('fallback','search'),r['limited'])


if __name__=='__main__':
    main()
