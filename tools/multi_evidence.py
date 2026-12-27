"""Compact paired chip results and Slumbot opportunity counts, with no session credentials."""
import argparse
from collections import Counter
import json
from pathlib import Path

from evaluate import describe, require
from scorecard import digest, verify
from strength_review import cfr_group, group_summary


def cfr(folder):
    report = verify(folder)
    plan = report['plan']
    n = plan['deals']
    opponent = report['panel']['opponents']['cfr']
    columns = []
    for name in ('old', 'new'):
        path = folder/name/'cfr.jsonl'
        require(digest(path)==json.loads(path.with_suffix('.digest.json').read_text())['log'], 'log drift')
        with path.open() as f:
            next(f)
            data = {(r['index'],h['seat']):h for r in map(json.loads, f) if 'new' in r for h in r['new']}
        require(len(data)==2*n, 'missing pair')
        columns.append(data)
    hands, changes, counts, a, b = [], [], [], [], []
    contributions = Counter()
    for i in range(n):
        pair = []
        count = old = new = 0
        for seat in (0,1):
            x, y = (s[i,seat] for s in columns)
            row = [x['net'], y['net'], cfr_group(x['cfr_trace']), cfr_group(y['cfr_trace'])]
            if row[2]==row[3]=='exact_only':
                old += x['net']
                new += y['net']
                count += 1
            pair.append(row)
            if x['actions']==y['actions']:
                require(x['net']==y['net'], 'same history, different payout')
                continue
            diff = next(k for k,t in enumerate(zip(x['actions'],y['actions'])) if t[0]!=t[1])
            statuses = []
            for h in (x,y):
                at = [d for d in h['decisions'] if d[0]==diff]
                require(len(at)==1, 'first divergence was not ours')
                statuses.append(at[0][2])
            contributions[' / '.join(statuses)] += row[1]-row[0]
            changes.append(dict(deal=i, seat=seat, event=diff, old=x['actions'], new=y['actions'],
                                status=statuses, delta_chips=row[1]-row[0]))
        counts.append(count)
        a.append(old)
        b.append(new)
        hands.append(pair)
    require(len(changes)==opponent['changed_hands'], 'wrong number of changed hands')
    all_deals = [sum(v[1]-v[0] for v in pair)/2 for pair in hands]
    delta = describe(all_deals, report['panel']['bonferroni']['comparisons'])
    require(delta['mean']==opponent['delta']['mean'] and
            delta['simultaneous95']==opponent['delta']['simultaneous95'] and
            sum(contributions.values())==2*sum(all_deals), 'mismatched CFR delta')
    shared = {k:group_summary(counts,v) for k,v in [('old',a),('new',b),('delta',[j-i for i,j in zip(a,b)])]}
    return dict(report_sha256=digest(folder/'report.json'),exact_both=shared,
                rows='deal then seat, [old chips, new chips, old lookup, new lookup]. 100 chips per BB.',
                first_status_contribution_bb100={k:v/(2*n) for k,v in contributions.items()},
                changes=changes, net=hands)


def slumbot(folder):
    result = json.loads((folder/'report.json').read_text())
    log = folder/'hands.jsonl'
    require(digest(log)==result['receipt']['sha256'][log.name], 'Slumbot log drift')
    rows = []
    for r in map(json.loads, log.read_bytes().splitlines()):
        river = [d for d in r['decisions'] if d['street']==3]
        rows.append(dict(block=r['block'], index=r['index'], mode=r['mode'], net_chips=r['winnings'],
                         client_pos=r['client_pos'], river=len(river),
                         adopted=sum(d['source']=='experimental_dcfr' for d in river),
                         blended=sum(d['multi_used'] for d in river)))
    by_arm = {}
    for mode, stats in result['by_mode'].items():
        group = [r for r in rows if r['mode']==mode]
        require(len(group)==stats['hands'] and
                abs(sum(r['net_chips'] for r in group)-stats['net_bb']*100)<1e-7,
                'Slumbot result drift')
        by_arm[mode] = {}
        for label, condition in [('no_river',lambda r: not r['river']),('river',lambda r:r['river']),
                                 ('adopted',lambda r:r['adopted']), ('blended',lambda r:r['blended'])]:
            included = [r for r in group if condition(r)]
            by_arm[mode][label] = dict(hands=len(included), net_bb=sum(r['net_chips'] for r in included)/100)
    return dict(scope='Descriptive only. Adopted is a subset of river, blended is a subset of adopted.',
                by_arm=by_arm, rows=rows)


if __name__=='__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('kind',choices=['cfr','slumbot'])
    parser.add_argument('folder',type=Path)
    args=parser.parse_args()
    print(json.dumps((cfr if args.kind=='cfr' else slumbot)(args.folder),allow_nan=False))
