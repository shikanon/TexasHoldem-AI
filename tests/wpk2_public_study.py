"""Offline smoke tests. No raw PHH cache or player information needed."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys

root = Path(__file__).resolve().parents[1]
here = root/'tools/wpk9_public_study'
sys.path.insert(0,str(here))
from prefix import observations
from sample import decode

def read(path):
    return json.loads(path.read_bytes())

def fingerprint(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def test_prefix():
    # Seat index zero is the small blind. Do not use postflop size,
    # the target label itself or subsequent calls to build the features.
    labels = [0, 0, 2, 7, 1, 10, 12, 1, 0]
    original = list(observations(labels))
    assert original[:4] == [(2,0,0,1),(3,0,1,2),(4,1,1,1),(5,1,2,2)]
    assert original[4] == (6,2,2,2)
    assert original[-1] == (1,2,2,0)
    for j,(s,_,_,_) in enumerate(original):
        changed = labels.copy()
        for k,*_ in original[j:]:
            changed[k] = (changed[k]+4)%13
        other = list(observations(changed))
        assert other[:j] == original[:j] and other[j][:3] == original[j][:3]
    assert list(observations([-1,-1]+[0]*7)) == [(i,0,0,0) for i in range(2,9)]


def test_replay():
    rows, expected = [], []
    for sb in range(9):
        for price in (7,8):
            prefix = [0,0,sb,1,2]+[200]*9
            action = [2,price]+[v for s in [3,4,5,6,7,8,0,1] for v in (s,-1)]
            rows.append(' '.join(map(str,prefix+action)))
            symbols = [0]*9
            symbols[(2+sb)%9] = 4 if price == 7 else 7
            expected.append(' '.join(map(str,[0,0,sb,0,0,0]+symbols)))
            rows.append(' '.join(map(str,prefix+[3,price])))
            expected.append('BAD')
    output = subprocess.run([root/'build/wpk2_public_study'], input='\n'.join(rows)+'\n',
        text=True,capture_output=True,check=True).stdout.splitlines()
    assert output == expected


def test_project():
    moves = ['d dh p'+str(i)+' ????' for i in range(1,10)]+['p3 cbr 8']
    moves += ['p'+str(i)+' f' for i in (4,5,6,7,8,9,1,2)]
    fields = dict(variant="'NT'",starting_stacks=[200]*9,antes=[0]*9,
        blinds_or_straddles=[1,2]+[0]*7,min_bet=2,year=2009,month=7,day=12,
        actions=moves,hand=11,time='10:00:00',table="'test'",seats=list(range(1,10)),
        players=['synthetic'+str(i) for i in range(9)])
    raw = '\n'.join(f'{k} = {v}' for k,v in fields.items()).encode()
    _,row,known = decode(raw,'pty')
    assert not known and 'synthetic' not in row[-1] and '?' not in row[-1]
    assert decode(raw.replace(b'????',b'AdKd'),'pty')[1][-1] == row[-1]
    assert decode(raw+b'\nseat_count = 9','pty')[2]
    try:
        decode(raw+b'\nseat_count = 10','pty')
    except ValueError as e:
        assert str(e) == 'other_capacity'
    else:
        raise AssertionError('wrong declared capacity')


def test_report():
    prefix = read(root/'reports/wpk9-public-prefix.json')
    transfer = read(root/'reports/wpk9-public-transfer.json')
    assert prefix['script'] == fingerprint(here/'prefix.py')
    assert prefix['ranges'] == fingerprint(here/'ranges.json')
    assert prefix['hands'] == 32552 and prefix['opportunities'] == 290154
    counts = transfer['sample']['ranges']
    assert sum(x['raw'] for x in counts.values()) == 645020
    assert sum(x['files'] for x in counts.values()) == 646
    assert sum(x['submitted'] for x in counts.values()) == 33353
    assert transfer['total']['hands'] == 33322 and transfer['total']['rejected'] == 31
    assert transfer['sites']['ong']['past10'] is None
    assert transfer['total']['past10']['current']['n'] == 40735
    assert transfer['total']['past25']['current']['n'] == 1782
    assert transfer['total']['all']['current']['n'] == 296963
    assert transfer['total']['matchedTableDays'] == 238
    for key,n in [('nonblind',233254),('tableDayEqual',454)]:
        row = prefix['sensitivity'][key]
        assert row['n'] == n and len(row['log']) == 2
        assert all(0 < loss < 2 for loss in row['log'])
    scores = prefix['scores']
    for k,v in scores.items():
        source = transfer['total'] if k=='all' else transfer['sites'][k]
        assert v['n'] == source['all']['current']['n']
    for metric in ('log','raiseBrier'):
        for i in range(3):
            numerator = sum(scores[s][metric][i]*scores[s]['n'] for s in counts)
            assert abs(numerator/scores['all']['n']-scores['all'][metric][i]) < 1e-9


if __name__ == '__main__':
    test_prefix()
    test_replay()
    test_project()
    test_report()
    print('PASS public replay, position, chronological features, hidden-card isolation and transfer totals')
