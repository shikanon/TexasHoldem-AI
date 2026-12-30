"""End-to-end tests. No API keys, GPU or Trainer dependency."""
from copy import deepcopy
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

sys.path.insert(0, 'tools/wpk9_v2')
from recipe import VERSION, fingerprint
from probe import START, probe
from weights import DIMS, read, save
from bundle import bundle


def run(*cmd, **kw):
    return subprocess.run(list(map(str, cmd)), text=True, stdout=subprocess.PIPE, check=True, **kw).stdout


def responses(binary, model, reqs):
    txt = ''.join((q if isinstance(q, str) else json.dumps(q))+'\n' for q in reqs)
    result = [json.loads(line) for line in run(binary, model, input=txt).splitlines()]
    assert len(result) == len(reqs)
    return result


def python_network(path, x):
    result = [0.]*16
    nets = read(path)[1]
    for raw in nets:
        q = x
        offset = 0
        for i, j in zip(DIMS, DIMS[1:]):
            out = list(struct.unpack_from('<%df' % j, raw, offset))
            offset += j*4
            for h in range(i):
                row = struct.unpack_from('<%df' % j, raw, offset)
                offset += j*4
                for k in range(j):
                    out[k] += row[k]*q[h]
            q = out if j == 16 else [max(0., v) for v in out]
        result = [a+b/len(nets) for a, b in zip(result, q)]
    return result


def numeric(text, path, likelihood):
    x, value, logit, final = text.strip().splitlines()
    x = list(map(float, x.split()))
    assert len(x) == 112
    for net, line in ((path, value), (likelihood, logit)):
        expected = python_network(net, x)
        got = list(map(float, line.split()))
        assert len(got) == len(expected) == 16
        assert max(abs(a-b) for a, b in zip(expected, got)) < .0001
    print(final)
    print('PASS exported value and likelihood networks vs independent float64 inference')


def member(r):
    assert 'error' not in r, r
    assert r['action'] in r['actions']
    assert len(r['actions']) == len(set(r['actions'])) == len(r['prob'])
    assert abs(sum(r['prob'])-1) < 1e-6 and min(r['prob']) >= 0
    assert all(math.isfinite(q) for q in r['score_chips'] + r['ev_chips'])
    for token in r['actions']:
        if token.startswith('r'):
            lo, hi = r['raise_to']
            assert lo <= int(token[1:]) <= hi
        else:
            assert token in (['c','f'] if r['call'] else ['x'])


def decisions(tmp):
    base = tmp/'s5.wpk'
    radar = tmp/'rr.wpk'
    actor = VERSION/'snapshots/actor.wpk'
    raw = run('build/wpk2_core', radar)
    numeric(raw, base, actor)
    q = dict(START, seed=1130941298)
    lead = [[2, 'r18']] + [[i, 'f'] for i in (3, 4, 5, 6, 7, 8, 0)]
    flop = dict(q, actions=lead+[[1, 'c'], [1, 'r42']], board='Ah8c2d', hole='AcKd')
    river = dict(flop, actions=flop['actions']+[[2, 'c'],[1, 'x'],[2, 'x'],[1, 'r537']],
                 board='Ah8c2d7sJh')
    lock = dict(river, board='AsKsQsJsTs')
    threshold = dict(q, hole='JcJd', seat=1, mode='fixed100',
                     stack=[600, 38]+[600]*7, actions=[[2,'r35']]+lead[1:])
    # The previous street is unchanged. A different suit bijection, global
    # seat rotation, hole order or flop order must not affect the policy.
    suited = dict(flop, hole='KhAd', board='2h8dAs')
    rot = dict(flop, button=1, seat=4, actions=[[(a+2)%9, t] for a, t in flop['actions']])
    for binary, model in [('build/wpk2', base), ('build/wpk2r', radar)]:
        first, f, r, locked, fee, free, mapped, rotated, again, low = responses(binary, model, [
            q, flop, river, lock, threshold, dict(threshold, mode='flop_only'),
            suited, rot, dict(flop, request_id=78), dict(flop, iterations=4)])
        for reply in [first, f, r, locked, fee, free, mapped, rotated, again, low]:
            member(reply)
        assert again['request_id'] == 78
        for key in ['prob','actions','ev_chips','score_chips','action']:
            assert f[key] == again[key] == mapped[key] == rotated[key], (key, f, mapped, rotated)
        assert locked['guard']=='locked_call' and locked['actions']==['c']
        assert fee['guard']=='negative_even_if_best' and fee['actions']==['f']
        assert 'c' in free['actions'] and not free['call_dominated']
        if binary.endswith('r'):
            assert r['search']['enumeration'] and r['iterations']==990
            assert f['iterations']==288 and not f['limited']
            assert low['limited'] and low['method']=='wpk2_net'
            assert low['prob'] == responses('build/wpk2', base, [flop])[0]['prob']
        broken = [dict(q, other_hole='2s3d'), dict(q, future='4s5d6c'), dict(q, seed=-1),
                  dict(q, mode='bad'), dict(q, sb=4), dict(q, stack=[600]*8),
                  dict(q, actions=[[3, 'c']]), dict(q, actions=[[2, 'x']]),
                  dict(q, actions=[[2,'r7']]), dict(q, seat=8), dict(flop, board='AhAc2s'),
                  dict(flop, board='Ah8c2d9h'), dict(q, budget_ms=2401),
                  dict(q, request_id={'cards':'junk'}), dict(q, hole='AcAc'),
                  dict(q, button=10), dict(q, stack=[1]+[600]*8),
                  json.dumps(q)[:-1]+',"seed":777}', '{"op":1', []]
        bad = responses(binary, model, broken+[q])
        assert all('error' in r and 'action' not in r for r in bad[:-1]), bad
        member(bad[-1])
        assert bad[-1]['prob']==first['prob']
        for i, off in enumerate((0, 7, 18, 472, -1)):
            v=bytearray(model.read_bytes())
            v[off]^=0x20
            name=tmp/('broken-'+str(i))
            name.write_bytes(v)
            result=subprocess.run([binary,name],input='',text=True,capture_output=True)
            assert result.returncode!=0 and 'action' not in result.stdout
    print('PASS information boundary, legality, deadline, fee cliff, suits, rotations and damaged artifacts')
    for room in range(6):
        grid=probe('build/wpk2', base, room)
        assert len(grid)==14 and all(len(line['hands'])==169 for line in grid.values())
        for line in grid.values():
            for prob in line['hands'].values():
                assert abs(sum(prob.values())-1) < 1e-6 and min(prob.values()) >= 0
        assert grid['vsColdJam']['hands']['AA']['c'] > .99
        assert grid['vsColdJam']['hands']['72o']['f'] > .99
    print('PASS all 14196 preflop cases across six rule combinations')


def data_test(tmp):
    for key, program, args in [('actor','wpk2_actions',[]), ('values','wpk2_deals',[42,'--balanced','--repeat=3'])]:
        for n in (1,2):
            dest=tmp/(key+str(n))
            run('build/'+program,dest,573001,48,2,n,*args,tmp/'s5.wpk',stderr=subprocess.PIPE)
            for i in range(2):
                a=dest/('part-%s.bin'%i)
                assert a.stat().st_size > 0 and a.stat().st_size%512==0
                if n==2:
                    assert fingerprint(a)==fingerprint(tmp/(key+'1')/a.name)
                if key=='values':
                    for row in struct.iter_unpack('<128f',a.read_bytes()):
                        assert row[-1]==3 and all(math.isfinite(x) for x in row)
                        assert all(row[122+i]+1e-5 >= max(0,-row[112+i]) for i in range(5))
                else:
                    for row in struct.iter_unpack('<128f',a.read_bytes()):
                        assert abs(sum(row[112:118])-1)<1e-6
                        assert all(0 <= row[112+i] <= row[118+i] for i in range(6))
    print('PASS thread-independent generation, legal targets and repeated continuation losses')


def streets(tmp):
    q = dict(START, seed=1354930095)
    lead = [[2,'r18']]+[[i,'f'] for i in (3,4,5,6,7,8,0)]+[[1,'c'],[1,'r42']]
    flop = dict(q, actions=lead, board='Ah8c2d', hole='AcKd')
    turn = dict(flop, actions=lead+[[2,'c'],[1,'r537']], board='Ah8c2d7s')
    river = dict(flop, actions=lead+[[2,'c'],[1,'x'],[2,'x'],[1,'r62']], board='Ah8c2d7sJh')
    t, r = responses('build/wpk2e',tmp/'rr.wpk',[turn,river])
    for result, size in ((t,1035),(r,990)):
        member(result)
        assert result['search']['enumeration'] and result['iterations']==size
        assert sum(result['search']['paired_se_chips'])==0
    # Splitting is stage gating, not an implicit rescaling or averaging.
    coeff, net1 = read(tmp/'s5.wpk')
    net2 = read(VERSION/'snapshots/n7.wpk')[1]
    save(tmp/'split.wpk',net1+net2,coeff,1)
    save(tmp/'other.wpk',net2,coeff)
    bundle(tmp/'wrapped.wpk',tmp/'split.wpk',VERSION/'snapshots/actor.wpk',
           dict(pre=0,post=0,closing=0))
    expected=[responses('build/wpk2',tmp/f,[state])[0] for f,state in
              [('s5.wpk',q),('other.wpk',flop)]]
    for binary, model in [('build/wpk2',tmp/'split.wpk'),('build/wpk2e',tmp/'wrapped.wpk')]:
        actual=responses(binary,model,[q,flop])
        for got,want in zip(actual,expected):
            member(got)
            assert got['ev_chips']==want['ev_chips'] and got['prob']==want['prob']
    print('PASS stage gating and heads-up turn and river enumeration')


if __name__=='__main__':
    with tempfile.TemporaryDirectory() as root:
        tmp=Path(root)/'check'
        run(sys.executable,'-B','tools/wpk9_v2/recipe.py',tmp,'--frozen','rr','exam','exam-wide')
        for key in ('exam','exam-wide'):
            assert (VERSION/'models'/(key+'.wpk')).read_bytes()==(tmp/(key+'.wpk')).read_bytes()
        decisions(tmp)
        data_test(tmp)
        streets(tmp)
