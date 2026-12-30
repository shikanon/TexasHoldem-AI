"""Verify the experimental worker, including the boundary of its tree."""
import json
from pathlib import Path
import subprocess

ROOT = Path(__file__).resolve().parents[1]
STORE = ROOT/'versions/wpk9-v2'
SAMPLES = [json.loads(s) for s in (STORE/'examples/public.jsonl').read_text().splitlines()]
WEIGHTS = STORE/'models/t7pd.wpk'


def ask(name, queries):
    buf = ''.join((q if isinstance(q,str) else json.dumps(q))+'\n' for q in queries)
    raw = subprocess.check_output([ROOT/'build'/('wpk2'+name), WEIGHTS], input=buf.encode(), timeout=35)
    out = list(map(json.loads, raw.decode().splitlines()))
    assert len(out)==len(queries)
    return out


def valid(d):
    assert d['action'] in d['actions'] and not d['limited']
    assert all(x>=0 for x in d['prob']) and abs(sum(d['prob'])-1)<1e-6
    assert 0<=d['elapsed_ms']<2400 and 'fallback' not in d


def info(d):
    valid(d)
    r = d['river_game']
    assert r['holdings']==1081 and r['cycles']==64 and r['public_nodes']>1
    assert 0<r['mass_disjoint']<=1 and 0<r['own_reach']<=1 and 0<r['counterfactual_reach']<=1
    assert r['restricted_lower']-1e-6<=r['restricted_EV']<=r['restricted_upper']+1e-6
    assert abs(.5*(r['against_fitted']+r['against_adversary'])-r['restricted_lower'])<1e-6
    return [r[k] for k in ('public_nodes','mass_disjoint','against_fitted','against_adversary',
                            'restricted_lower','restricted_upper','restricted_EV')]


def same(a,b):
    for x,y in zip(a,b):
        assert abs(x-y)<1e-6, (x,y)


def main():
    root = dict(SAMPLES[3],seat=1,actions=SAMPLES[3]['actions'][:-1])
    facing = SAMPLES[3]
    # No hidden player or future-card fields may ever reach the solver.
    for r in ask('_river', [dict(root,showdown='AcKd'),dict(root,future='8s'),
                            dict(root,hole='Ah4d'),dict(root,seat=4),dict(root,budget_ms=3000),
                            '{"seat":0,'+json.dumps(root)[1:]]):
        assert set(r)=={'error'}
    # River and earlier decisions outside this subgame are unchanged.
    offgrid=dict(root,actions=root['actions']+[[1,'x'],[2,'r67']])
    cases=[SAMPLES[k] for k in (0,1,2,4,5)]+[offgrid]
    for old,new in zip(ask('e',cases),ask('_river',cases)):
        valid(new)
        assert 'river_game' not in new
        for k in ('actions','prob','action','score_chips','iterations','guard','limited'):
            assert old[k]==new[k], (k,old,new)
    # The public solution must not depend on our current private input,
    # sampling seed or absolute seat numbers.
    examples=[]
    for q in [root, facing, dict(facing,actions=root['actions']+[[1,'x']])]:
        shift=5
        rot=dict(q,button=(q['button']+shift)%9,seat=(q['seat']+shift)%9,
                 actions=[[(s+shift)%9,a] for s,a in q['actions']])
        changed=lambda v:v.translate(str.maketrans('cdhs','shcd'))
        suit=dict(q,board=changed(q['board']),hole=changed(q['hole']))
        perm=dict(q,board=q['board'][4:6]+q['board'][:4]+q['board'][6:],hole=q['hole'][2:]+q['hole'][:2])
        examples.extend([q,dict(q,hole='5d7d'),dict(q,seed=10),rot,suit,perm])
    played=ask('_river',examples)
    for k in range(0,len(played),6):
        for j,item in enumerate(played[k:k+6]):
            same(info(played[k]),info(item))
            if j!=1:
                assert item['actions']==played[k]['actions']
                same(item['prob'],played[k]['prob'])
    # One passive choice and a public pot-sized reply. Reconstruct the
    # original game exactly, including the chance model for the reply.
    q = dict(root,actions=root['actions']+[[1,'x'],[2,'r150']])
    orig,reply=ask('_river',[root,q])
    assert orig['pot']==150
    same(info(orig),info(reply))
    assert reply['river_game']['observed_since_root']==2
    assert abs(reply['river_game']['own_reach']-orig['prob'][0])<1e-6
    # Budgets are enforced in the solver, including during range assembly.
    timed=ask('_river',[dict(root,budget_ms=1)])[0]
    assert timed['limited'] and 'river_game' not in timed and timed['action'] in timed['actions']
    extra=[dict(root,mode=mode,profile=ante,stack=[chips]*9)
           for mode in ('flop_only','every_hand','fixed100')
           for ante in ('wpk9-each-1sb','wpk9-each-1bb') for chips in (90,600,6000)]
    more=ask('_river',extra)
    for d in more:info(d)
    print('PASS river privacy, fallback, seats, suits, continuation, budget and rooms',
          'max ms',round(max(z['elapsed_ms'] for z in played+more),3))


if __name__=='__main__':
    main()
