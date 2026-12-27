"""Offline full-ring policy study. Export only, no model registration or promotion."""
import argparse
import hashlib
import json
import math
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / 'build/wepoker9'
POSITIONS = ['SB','BB','UTG','UTG+1','MP','LJ','HJ','CO','BTN']


def roots():
    late = [[i,'f'] for i in range(2,8)]
    order = [2,3,4,5,6,7,8,0]
    for n,i in enumerate(order):
        yield 'unopened_'+POSITIONS[i], [[seat,'f'] for seat in order[:n]], '', i
    yield 'limpers_BTN', [[2,'c'],[3,'c']]+late[2:], '', 8
    yield 'squeeze_BTN', [[2,'r18']]+late[1:5]+[[7,'c']], '', 8
    yield 'defend_BB', late+[[8,'r18'],[0,'f']], '', 1
    yield 'three_bet_UTG', [[2,'r18']]+late[1:]+[[8,'r54'],[0,'f'],[1,'f']], '', 2
    yield 'four_way_flop_BB', [[2,'r18']]+late[1:5]+[[7,'c'],[8,'c'],[0,'f'],[1,'c']], '2h5c9s', 1


def stacks(depth):
    if depth == 'mixed':
        return [6*i for i in (50,100,35,200,75,100,200,80,100)]
    return [6*int(depth)]*9


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path, help='New directory only')
    parser.add_argument('--iterations', type=int, default=64)
    parser.add_argument('--budget-ms', type=int, default=750)
    parser.add_argument('--seed', type=int, default=17)
    parser.add_argument('--depth', choices=['50','100','200','mixed','all'], default='100')
    args = parser.parse_args()
    if not (1 <= args.iterations <= 1000000 and 1 <= args.budget_ms <= 2400 and 0 <= args.seed < 2**31):
        parser.error('invalid iteration, time or seed setting')
    args.out.mkdir(parents=True,exist_ok=False)
    report = dict(version='wpk9-study-v0.2.0',status='research_only',insurance='excluded',
                  engine_sha256=hashlib.sha256(ENGINE.read_bytes()).hexdigest(), config=vars(args).copy(),
                  entries=[])
    del report['config']['out']
    depths = ['50','100','200','mixed'] if args.depth=='all' else [args.depth]
    with subprocess.Popen([str(ENGINE)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as engine:
        try:
            for depth in depths:
                for mode in ['flop_only','every_hand','fixed100']:
                    for table,suffix in [('ABA','1sb'),('ABB','1bb')]:
                        for name,actions,board,actor in roots():
                            entry = dict(depth=depth,table=table,mode=mode,spot=name,variants={})
                            policies = []
                            for variant in ['checkdown','rollout']:
                                request = dict(op='solve',profile='wpk9-each-'+suffix,sb=3,bb=6,button=8,
                                    stack=stacks(depth),mode=mode,rounding='floor',allocation='proportional',
                                    board=board,actions=actions,seed=args.seed,iterations=args.iterations,
                                    budget_ms=args.budget_ms,continuation=variant)
                                engine.stdin.write(json.dumps(request)+'\n')
                                engine.stdin.flush()
                                result = json.loads(engine.stdout.readline())
                                if 'error' in result or result['actor'] != actor:
                                    raise RuntimeError(f'invalid root {name}: {result.get("error")}')
                                rows = result['rows']
                                visits = [row['visits'] for row in rows.values()]
                                if sum(visits)!=result['iterations'] or not all(
                                    len(row['prob'])==len(row['training_delta_vs_first'])==len(result['actions'])
                                    and min(row['prob'])>=0 and math.isclose(sum(row['prob']),1)
                                    for row in rows.values()):
                                    raise ValueError('bad policy or counts')
                                file = f'{depth}-{table}-{mode}-{name}-{variant}.json'
                                payload = json.dumps({'request':request,'result':result},allow_nan=False,
                                                     sort_keys=True,separators=(',',':')).encode()
                                (args.out/file).write_bytes(payload)
                                entry['variants'][variant]=dict(file=file,sha256=hashlib.sha256(payload).hexdigest(),
                                    classes_seen=len(rows),classes_32=sum(n>=32 for n in visits),
                                    iterations=sum(visits),limited=result['limited'])
                                policies.append(result)
                            a,b=policies
                            if a['actions']!=b['actions']:
                                raise ValueError('different action sets')
                            # Rank only rows with enough examples in BOTH variants.
                            tv={}
                            for key in a['rows'].keys() & b['rows'].keys():
                                first,second=a['rows'][key],b['rows'][key]
                                if min(first['visits'],second['visits']) >= 32:
                                    tv[key]=sum(abs(x-y) for x,y in zip(first['prob'],second['prob']))/2
                            entry['largest_policy_changes']=sorted(tv.items(),key=lambda p:(-p[1],p[0]))[:5]
                            report['entries'].append(entry)
        finally:
            engine.stdin.close()
    if engine.returncode:
        raise RuntimeError('engine failed')
    # Only a complete directory has a manifest.
    (args.out/'manifest.json').write_text(json.dumps(report,indent=2)+'\n')
    print(json.dumps(dict(roots=len(report['entries']), policies=2*len(report['entries']),
        limited=sum(r['limited'] for e in report['entries'] for r in e['variants'].values()),
        manifest=str(args.out/'manifest.json'),status=report['status'])))


if __name__=='__main__':
    main()
