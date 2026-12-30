"""Hold the range and board sampler fixed as hero continuations change."""
from pathlib import Path
import sys
import json
import subprocess

ROOT=Path(__file__).resolve().parents[1]
V=ROOT/'versions/wpk9-v2'
sys.path.insert(0,str(ROOT/'tools/wpk9_v2'))
from probe import SPOTS,request,combos

cases=[]
for name in SPOTS:
    for i,(_,cards,_) in enumerate(list(combos())[::16]):
        cases.append(dict(request(name,0),hole=cards,seed=3121133+i*8))
for f in ['public','closing']:
    for line in (V/'examples'/f'{f}.jsonl').read_text().splitlines():
        q=json.loads(line)
        if q['mode']=='flop_only' and q['profile']=='wpk9-each-1sb':
            cases.append(q)
for k in [2,3,4,5]:
    pre=[[2,'r18'],*[[i,'c' if i>=10-k else 'f'] for i in range(3,9)],[0,'f'],[1,'c']]
    for idx,hand in enumerate(['AcAh','Jh9h','Ad8s','QhTh','3c5s','8d9c']):
        cases.append(dict(request('UTG',0),actions=pre+[[1,'x']],board='2c9dJs',hole=hand,seed=72+idx))
wrong=[dict(cases[0],mode='every_hand'),dict(cases[0],reveal='AcKs'),
       dict(cases[0],hole='8s8s'),dict(cases[0],iterations=0),dict(cases[0],budget_ms=2401)]
def load(binary,weights,invalid=False):
    rows=cases+(wrong if invalid else [])
    payload=''.join(json.dumps(x)+'\n' for x in rows)
    raw=subprocess.check_output([ROOT/'build'/binary,V/weights],text=True,input=payload)
    out=list(map(json.loads,raw.splitlines()))
    assert len(out)==len(rows) and all('error' not in r for r in out[:len(cases)])
    assert all('error' in r for r in out[len(cases):])
    return out[:len(cases)]
teacher='models/t7pd.wpk'
a=load('wpk2e',teacher)
b=load('wpk2','sparring/student.wpk')
fast=load('wpk2_gated',teacher,True)
future=load('wpk2_future',teacher,True)
hit=proxy=different=0
for old,student,x,y in zip(a,b,fast,future):
    assert not (old['limited'] or y['limited'] or x['limited'])
    for k in ['actions','actor','call','pot','raise_to']:
        assert old.get(k)==x.get(k)==y.get(k)
    read=old['experiment']['adopted']
    assert x['proxy']['visits']==int(read) and not x['iterations']
    reference=student if read else old
    assert x['action']==reference['action'] and x['prob']==reference['prob']
    assert old['iterations']==y['iterations']
    if read:
        hit+=1
        for k in ['enumeration','trials','field_mass','effective_combos']:
            assert old['search'][k]==y['search'][k]
    if not y['proxy']['visits']:
        assert old['prob']==y['prob'] and old['action']==y['action']
    else:
        proxy+=1
        assert read
        different+=int(old['prob']!=y['prob'])
    assert x['elapsed_ms']<2400 and y['elapsed_ms']<2400
assert 5<different<=proxy<hit<len(cases)
print('PASS',len(cases),'positions',hit,'gated calls',proxy,'future policy nodes',different,'root changes')
