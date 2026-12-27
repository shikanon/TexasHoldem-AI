"""Post-hoc diagnostic only. Replay the first divergence of each changed CFR hand.
Only hero's cards and the public river prefix enter the candidate. A replay is
not evidence of the exact branch used at runtime when probabilities coincide.
"""
import argparse
from collections import Counter
import json
from pathlib import Path
import subprocess

from defense_validation import deal
from evaluate import require
from multi_evidence import cfr
from scorecard import verify, version, VERSIONS, MODEL, ENGINE


def recheck(folder):
    report = verify(folder)
    plan = report['plan']
    snapshot = plan['versions']['new']
    require(version(snapshot['name']) == snapshot and snapshot['mode']=='multi', 'wrong engine')
    evidence = cfr(folder)
    root = VERSIONS/snapshot['name']
    cmd = [root/ENGINE, 'batch', '--mode', 'multi', '--threads', str(plan['threads']),
           '--model', root/MODEL, '--limit-ms', str(plan['budget_ms']), '--seed', '1']
    with (folder/'new'/'cfr.jsonl').open() as f:
        hands = {(r['index'],h['seat']):h for r in map(json.loads, f) if 'new' in r for h in r['new']}
    rows = []
    counts, chips = Counter(), Counter()
    with subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as player:
        for r in evidence['changes']:
            i, p, j = r['deal'], r['seat'], r['event']
            h = hands[i,p]
            record = next(d for d in h['decisions'] if d[0]==j)
            require(record[2] != 'not_requested', 'unexpected earlier divergence')
            deck = deal(int(plan['seed']), i)
            q = dict(hand=''.join(deck[p:4:2]), board=''.join(deck[4:]), actions=h['actions'][:j], button=0)
            print(json.dumps(q), file=player.stdin, flush=True)
            d = json.loads(player.stdout.readline())
            require(d['state']['actor']==p and d['state']['street']==3, 'wrong query')
            move = h['actions'][j]
            probability = dict(d['policy']).get(move,0.)
            match = (d['status']==record[2] and d['source']==record[1] and
                     abs(record[4]-probability)<1e-9)
            key = 'unmatched'
            if match and d['source']=='experimental_dcfr':
                key = 'mix' if d['multi_used'] else 'nominal'
                key += '_off' if d['approximate'] else '_native'
            counts[key]+=1
            chips[key]+=r['delta_chips']
            rows.append(dict(deal=i, seat=p, event=j, move=move, recorded_probability=record[4],
                             replay_probability=probability, recorded_status=record[2],
                             replay_status=d['status'], group=key, delta_chips=r['delta_chips'],
                             pre_guard_delta_pct=d.get('multi_delta_pct')))
        player.stdin.close()
        require(player.wait(timeout=10)==0, 'worker failed')
    return dict(scope='First divergence per changed hand, offline only. Matched probability and status, '
                      'not causal attribution. All unmatched hands retained.',
                counts=counts, delta_chips=chips, rows=rows)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('folder',type=Path)
    print(json.dumps(recheck(p.parse_args().folder), indent=2, allow_nan=False))
