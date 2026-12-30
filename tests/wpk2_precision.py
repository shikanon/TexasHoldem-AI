"""The precise engine must leave all nonterminal decisions untouched."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools/wpk9_v2'))
from probe import request, combos, SPOTS

VERSION = ROOT/'versions/wpk9-v2'
TABLE = VERSION/'precision/preflop.wpo'


def inspect(program, model, rows):
    buf = ''.join((r if isinstance(r, str) else json.dumps(r)) + '\n' for r in rows)
    p = subprocess.run([ROOT/'build'/program, model], input=buf, text=True,
                       stdout=subprocess.PIPE, check=True)
    v = [json.loads(line) for line in p.stdout.splitlines()]
    assert len(rows) == len(v)
    return v


def examples(id):
    base = request('UTG', id)
    for label in SPOTS:
        for n, (_, hand, _) in enumerate(list(combos())[::16]):
            yield dict(request(label, id), hole=hand, seed=1234123*n+909)
    line = [[2, 'r18'], *[[i, 'f'] for i in [3,4,5,6,7,8,0]], [1, 'c']]
    remaining = 600 - (6 if id >= 3 else 3) - 18
    # Test both the closing bet and the near-all-in where raising is possible.
    for amount in (remaining - 42, remaining):
        yield dict(base, board='Js8s7d', hole='Th9s',
                   actions=line + [[1, f'r{amount}']], seed=4451988)
    for r in (VERSION/'examples/public.jsonl').read_text().splitlines()[1:5]:
        q = json.loads(r)
        if id >= 3:
            q['actions'] = [[i, 'r534' if x == 'r537' else x] for i,x in q['actions']]
        yield dict(q, mode=base['mode'], profile=base['profile'])


def compare(room):
    k = room['id']
    model = VERSION/'models'/room['file']
    data = list(examples(k))
    p = inspect('wpk2_precise', model, data)
    q = inspect('wpk2e', model, data)
    exact = [0,0]
    for i,(a,b) in enumerate(zip(p,q)):
        assert not a.get('error') and not b.get('error'), (a,b)
        for key in ['actor','panel','pot','call','actions','ev_chips','raise_to','call_dominated','guard']:
            assert a.get(key)==b.get(key), (key,i)
        assert a['action'] in a['actions'] and abs(sum(a['prob'])-1)<1e-6
        assert a['elapsed_ms'] < 2400 and not a['limited']
        e = a.get('integrated')
        if e is None:
            for key in ['action','prob','score_chips','iterations','experiment','search']:
                assert a.get(key)==b.get(key), (key,i)
        else:
            flop = int(bool(data[i]['board']))
            assert a['actions']==['c','f'] and a['call']>0 and 'raise_to' not in a
            assert a['search']['enumeration'] and not any(a['search']['paired_se_chips'])
            assert abs(sum(e['loss_tie_win'])-1)<1e-6 and min(e['loss_tie_win'])>=0
            assert e['holdings']==[1225,1081][flop]
            assert e['boards']==[1225*1712304,1081*990][flop]
            assert a['experiment']['trigger']=='integrated'
            exact[flop]+=1
    assert min(exact)>0, (k,exact)
    wrong = [dict(data[0], future='Ac'),dict(data[0], hole='KsKs'),
             dict(data[0], budget_ms=2401),dict(data[0], opponent_hole='8c8h'),
             json.dumps(data[0])[:-1]+',"button":1}',dict(data[0], seat=0)]
    errors = inspect('wpk2_precise',model,wrong+data[:1])
    assert all('error' in a for a in errors[:-1]) and errors[-1]['prob']==p[0]['prob']
    if not k:
        with tempfile.TemporaryDirectory() as d:
            bad = Path(d)/'bad.wpo'
            content = bytearray(TABLE.read_bytes())
            content[101] ^= 2
            bad.write_bytes(content)
            result = subprocess.run([ROOT/'build/wpk2_precise',model,bad], input=b'',
                                    stdout=subprocess.PIPE,stderr=subprocess.PIPE)
            assert result.returncode != 0 and not result.stdout
    print('PASS panel',k,len(data),'states, integrated preflop/flop',exact,flush=True)


for item in json.loads((VERSION/'release.json').read_text())['rooms']:
    compare(item)
