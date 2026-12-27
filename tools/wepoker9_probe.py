"""Serial synthetic root probes, never a strength or profit estimate."""
import argparse
import hashlib
import json
import math
import resource
import subprocess
import sys
import time
from collections import Counter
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


def additional_roots():
    """Extra synthetic 3/6(6) histories on the mixed-stack fixture."""
    folds = [[i,'f'] for i in range(3,7)]
    yield 'limp_facing_isolation_UTG', [
        [2,'c'],[3,'c'],[4,'f'],[5,'f'],[6,'r36'],[7,'f'],[8,'c'],[0,'f'],[1,'f']], '', 2
    yield 'four_bet_response_CO', [[2,'r18']]+folds+[
        [7,'r54'],[8,'f'],[0,'f'],[1,'f'],[2,'r132']], '', 7
    yield 'three_way_turn_check_raise', [[2,'r18']]+folds+[
        [7,'f'],[8,'c'],[0,'f'],[1,'c'],[1,'x'],[2,'r30'],[8,'c'],[1,'c'],
        [1,'x'],[2,'r48'],[8,'c'],[1,'r132']], 'Js8s2d4h', 2
    # UTG starts at 210 and has exactly 186 left after the ante and open.
    # It remains eligible for the main pot but cannot act on the turn.
    yield 'short_all_in_three_way_turn', [[2,'r18']]+folds+[
        [7,'c'],[8,'c'],[0,'f'],[1,'c'],[1,'x'],[2,'r186'],[7,'c'],[8,'f'],[1,'c'],
        [1,'x'],[7,'r120']], '5h6hQdKc', 1


def support(rows):
    """Row ESS is local. Never count pooled visits as independent deals."""
    values = [r['effective_visits'] for r in rows]
    if any(not 0 <= e <= r['visits']+1e-6 for e,r in zip(values,rows)):
        raise RuntimeError('invalid effective visit count')
    return dict(rows=len(rows),min_effective=min(values,default=None),
                mean_effective=sum(values)/len(values) if values else None,
                visits_ge_32=sum(r['visits']>=32 for r in rows),
                visits_ge_32_and_ess_ge_24=sum(r['visits']>=32 and e>=24 for e,r in zip(values,rows)))


def continuation_stats(replies):
    # Raw ESS, tempering and fallback refer to the 12 within-view weights,
    # independent of a root's visit counts or paired decision fallback.
    observed = [r for r in replies if 'continuation_views' in r]
    counts = {key:sum(r['continuation_'+key] for r in observed)
              for key in ['views','low_ess','tempered','fallback']}
    views = counts['views']
    if not 0 <= counts['tempered']+counts['fallback'] <= counts['low_ess'] <= views:
        raise RuntimeError('inconsistent continuation diagnostics')
    def mean(key):
        if not views:
            return None
        return sum(r['continuation_views']*r['continuation_'+key] for r in observed
                   if r['continuation_views'])/views
    return dict(replies=len(replies),reported=len(observed),**counts,
                low_ess_rate=counts['low_ess']/views if views else None,
                fallback_rate=counts['fallback']/views if views else None,
                mean_ess=mean('mean_ess'),adjusted_ess=mean('adjusted_ess'))


def public_diagnostics(reply):
    if reply.get('method')!='wpk9_research_v4':
        raise RuntimeError('research mode not selected')
    return dict(sampling=reply['sampling'],support=support(list(reply['rows'].values())),
                continuation_stats=continuation_stats([reply]))


def decision_summary(decisions):
    replies = [d['reply'] for d in decisions]
    times = sorted(d['ms'] for d in decisions)
    reasons = Counter(r['fallback'] for r in replies if 'fallback' in r)
    adopted = sum('prob' in r and 'fallback' not in r for r in replies)
    if adopted+sum(reasons.values())!=len(replies):
        raise RuntimeError('decision has neither policy nor fallback')
    def percentile(p):
        return times[math.ceil(p*len(times))-1] if times else None
    return dict(decisions=len(replies),adopted=adopted,
                adoption_rate=adopted/len(replies) if replies else None,
                fallbacks=sum(reasons.values()),fallback_reasons=dict(reasons),
                limited=sum(r['limited'] for r in replies),support=support(replies),
                continuation_stats=continuation_stats(replies),
                decision_ms=dict(p50=percentile(.50),p95=percentile(.95),p99=percentile(.99),max=percentile(1),
                                 at_least_3000=sum(t>=3000 for t in times),
                                 over_10000=sum(t>10000 for t in times)))


def ask(p, q, actor):
    t = time.monotonic()
    p.stdin.write(json.dumps(q)+'\n')
    p.stdin.flush()
    r = json.loads(p.stdout.readline())
    ms = round(1000*(time.monotonic()-t), 3)
    if r.get('actor')!=actor or 'error' in r:
        raise RuntimeError((q,r))
    return r, ms


def run(p, seed, budget, continuation='multiway'):
    research = continuation=='research'
    cfg = dict(op='solve',profile='wpk9-each-1sb',mode='flop_only',rounding='floor',
        allocation='proportional',sb=3,bb=6,button=8,stack=stacks('100'),
        seed=seed,budget_ms=budget,iterations=169,actions=[],board='')
    coverage=[]
    for suffix in ('1sb','1bb'):
        for mode in ('flop_only','every_hand','fixed100'):
            rows = []
            for model in ('rollout',continuation):
                r, ms = ask(p, dict(cfg,profile='wpk9-each-'+suffix,mode=mode,continuation=model),2)
                if sum(v['visits'] for v in r['rows'].values())!=r['iterations']:
                    raise RuntimeError('inconsistent visits')
                rows.append(dict(model=model,ms=ms,completed=r['iterations'],limited=r['limited'],
                                 classes=len(r['rows']),actions=len(r['actions'])))
                if model=='research':
                    rows[-1].update(public_diagnostics(r))
            coverage.append(dict(ante=suffix,mode=mode,rows=rows))
    cases=[]
    fixtures = [('1sb',x) for x in situations()]
    if research:
        fixtures.extend(('1bb',x) for x in additional_roots())
    for suffix,(name,actions,board,actor) in fixtures:
        q=dict(cfg,actions=actions,board=board,profile='wpk9-each-'+suffix,continuation=continuation,iterations=32,
               mode='fixed100',stack=stacks('mixed'))
        r,ms=ask(p,q,actor)
        for item in r['rows'].values():
            if not math.isclose(sum(item['prob']),1.) or min(item['prob'])<0:
                raise RuntimeError('invalid probabilities')
        cases.append(dict(name=name,field=r['field'],pot=r['pot'],ms=ms,completed=r['iterations'],
                          limited=r['limited'],classes=len(r['rows']),sizes=len(r['actions'])))
        if research:
            cases[-1].update(request=q,actor=actor,**public_diagnostics(r))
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
        q=dict(cfg,op='decide',actions=actions,board=board,continuation=continuation,seat=actor,
               iterations=it,mode=mode,hole=hole)
        r,ms=ask(p,q,actor)
        if r['action'] not in r['actions']:
            raise RuntimeError('illegal decision')
        decisions.append(dict(name=name,request=q,ms=ms,reply=r))
    report=dict(schema='wpk9-probe-v3',seed=seed,budget_ms=budget,
        engine_sha256=hashlib.sha256(ENGINE.read_bytes()).hexdigest(),
        scope='Synthetic coverage and timing in one serial JSONL worker, excluding launch and Trainer.',
        coverage=coverage,mixed_stack_roots=cases,decisions=decisions)
    if research:
        report.update(schema='wpk9-probe-v4',continuation=continuation,
                      summary=dict(all=decision_summary(decisions),
                                   preflop=decision_summary([d for d in decisions if not d['request']['board']]),
                                   postflop=decision_summary([d for d in decisions if d['request']['board']])))
    return report


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('output',type=Path)
    ap.add_argument('--continuation',choices=['multiway','research'],default='multiway',
                    help='multiway preserves the v3 report. research adds v4 scope and diagnostics.')
    ap.add_argument('--seed',type=int,default=17)
    ap.add_argument('--budget-ms',type=int,default=2300)
    a=ap.parse_args()
    if a.output.exists() or not (0<=a.seed<2**31 and 1<=a.budget_ms<=2400):
        ap.error('use a new output file and valid limits')
    with subprocess.Popen([str(ENGINE)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as p:
        result=run(p,a.seed,a.budget_ms,a.continuation)
        p.stdin.close()
    if p.returncode:
        raise RuntimeError('engine failed')
    peak=resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss
    result['child_max_rss_mib']=round(peak/(2**20 if sys.platform=='darwin' else 1024),2)
    with a.output.open('x') as f:
        json.dump(result,f,allow_nan=False,indent=2)
        f.write('\n')
    print('engine peak RSS MiB',result['child_max_rss_mib'])
    if 'summary' in result:
        print('decision summary',json.dumps(result['summary']['all'],allow_nan=False))
    for d in result['decisions']:
        r=d['reply']
        print(d['name'],d['ms'],r['iterations'],r['visits'],r.get('fallback','search'),r['limited'])


if __name__=='__main__':
    main()
