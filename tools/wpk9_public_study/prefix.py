"""Post-hoc diagnostic: how much does public action order add to position?
Development: old PS early only. Evaluation: the same fresh ranges as score.mjs.
Juho Kim, HandHQ subset of PHH, CC BY 4.0, doi:10.5281/zenodo.24632964.
No cards, identifying data or earnings are passed to the predictors.
"""
from collections import defaultdict
from pathlib import Path
import argparse
import hashlib
import json
import math
import subprocess
import sys

from sample import HERE, CATALOG, members, require
from extract import project


def observations(symbols):
    """At the current seat's first preflop turn, every previous actor
    has made at most one decision. Repeated actions begin only afterwards.
    Only the already-observed three-class labels are used for the prefix.
    """
    raises = calls = 0
    for i in (2,3,4,5,6,7,8,0,1):
        v = symbols[i]
        if v < 0:
            continue
        y = 0 if v == 0 else 1 if v < 4 else 2
        yield i, min(raises,2), min(calls,2), y
        raises += y == 2
        calls += y == 1


def fit(cache, binary):
    cat = json.loads(CATALOG.read_bytes())
    counts = defaultdict(lambda: [1,1,1])
    valid = 0
    for key in ('ps2','ps4'):
        inputs = []
        for blob in members(cat,cache,key,False):
            for raw in blob.split(b'\n['):
                try:
                    day,row = project(raw,key)
                except (ValueError, KeyError):
                    continue
                if day <= 9:
                    inputs.append('0 0 0 '+row.split(' ',1)[1])
        out = subprocess.run([binary.resolve()], input=''.join(inputs), text=True, check=True,
                             stdout=subprocess.PIPE).stdout.splitlines()
        require(len(out) == len(inputs), 'incomplete training')
        for row in out:
            if row == 'BAD':
                continue
            valid += 1
            for i,r,c,y in observations(list(map(int,row.split()[6:]))):
                for k in ((),(i,),(i,r,c)):
                    counts[k][y] += 1
    require(valid == 32552, 'different prior population')
    return valid,{k:[x/sum(v) for x in v] for k,v in counts.items()},counts[()]


def evaluate(data, models):
    sample = json.loads(next(data))
    require(sample['overlap']==0 and sample['priorDistinct']==2382777, 'not the external set')
    totals = defaultdict(lambda: [0,0.,0.,0.,0.,0.,0.])
    # Two sensitivity checks: tables with many hands and the big blind's
    # option to check without paying. Each g identifies a table-day at one stake.
    table_days = defaultdict(lambda: [0,0.,0.])
    nonblind = [0,0.,0.]
    for line in data:
        site, _, _, *rest = line.split()
        if rest == ['BAD']:
            continue
        g, mask, sb, flop, turn, river, *symbols = map(int, rest)
        require(len(symbols)==9, 'incomplete hand')
        rel = symbols[sb:]+symbols[:sb]
        for i,r,c,y in observations(rel):
            values = [models[()], models[(i,)], models.get((i,r,c),models[(i,)])]
            scores = [1]+[-math.log(p[y]) for p in values]+[(p[2]-(y==2))**2 for p in values]
            for k in ('all',site):
                for j,x in enumerate(scores):
                    totals[k][j] += x
            for group in ([table_days[g],nonblind] if i >= 2 else [table_days[g]]):
                group[0] += 1
                group[1] += scores[2]
                group[2] += scores[3]
    result = {}
    for k,(n,*scores) in totals.items():
        result[k] = dict(n=n,log=[s/n for s in scores[:3]],raiseBrier=[s/n for s in scores[3:]])
    n, pos, prefix = nonblind
    return result, dict(
        columns=['position','position and prior raises/calls capped at two'],
        nonblind=dict(n=n, log=[pos/n,prefix/n]),
        tableDayEqual=dict(n=len(table_days),log=[
            sum(day[j]/day[0] for day in table_days.values())/len(table_days) for j in (1,2)]))


def main():
    p = argparse.ArgumentParser()
    p.add_argument('cache',type=Path)
    p.add_argument('binary',type=Path)
    args = p.parse_args()
    valid, models, counts = fit(args.cache,args.binary)
    scores, sensitivity = evaluate(sys.stdin,models)
    artifact = dict(format='phh-preflop-prefix-1',doi='10.5281/zenodo.24632964',creator='Juho Kim',
        license='CC BY 4.0',script=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        ranges=hashlib.sha256((HERE/'ranges.json').read_bytes()).hexdigest(),
        training='PS2 + PS4, first 400 members each, 2009-07-01 through 2009-07-09',
        hands=valid,opportunities=sum(counts)-3,parameters=len(models)*2,
        columns=['population','position','position and prior raises/calls capped at two'],
        note='One pseudo-observation per class. Diagnostic only. Third predictor sees the prefix at the first decision, not at start of hand.',
        scores=scores,sensitivity=sensitivity)
    print(json.dumps(artifact,allow_nan=False,ensure_ascii=False,indent=2))


if __name__=='__main__':
    main()
