"""Usage: python3 tools/summarize_trainer_rules.py .local/trainer-rules-01"""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from statistics import fmean
import sys
from evaluate import describe


def summary(folder):
    plan = json.loads((folder/'complete.json').read_text())
    assert plan == json.loads((folder/'plan.json').read_text())
    n = plan['n_deals']
    assert plan['blind'] == 100 and plan['depth'] == 100 and plan['mode'] == 'base'
    comparisons = len(plan['styles'])+1
    def metric(paired):
        result = describe(paired, comparisons)
        result.pop('bootstrap95')
        return result
    groups, checksums, columns, deals = {}, {}, [], {}
    for style in plan['styles']:
        source = folder/(style+'.jsonl')
        checksums[source.name] = sha256(source.read_bytes()).hexdigest()
        pairs, outcomes, counts = [], Counter(), 0
        for i, row in enumerate(source.read_text().splitlines()):
            r = json.loads(row)
            assert r['i'] == i and len(set(r['cards'])) == len(r['cards']) == 9
            assert deals.setdefault(i, r['cards']) == r['cards']
            hands = r['hands']
            assert [h['ai'] for h in hands] == [0,1]
            for h in hands:
                net = h['net']
                assert isinstance(net,int) and abs(net) <= 10000
                outcomes['win' if net>0 else 'loss' if net<0 else 'tie'] += 1
                counts += h['decisions']
            # Net chips per hand equals bb/100 numerically under blind=100.
            pairs.append([h['net'] for h in hands])
        assert len(pairs) == n
        values = [fmean(pair) for pair in pairs]
        columns.append(values)
        groups[style] = dict(hands=n*2, decisions=counts, outcomes=outcomes,
                             by_seat_bb100=dict(zip(('BTN','BB'),map(fmean,zip(*pairs)))),
                             paired_bb100=metric(values))
    overall = metric([fmean(deal) for deal in zip(*columns)])
    return dict(scope='HU100 base vs original Trainer ruleAction on HU100 chip grid, not a blind rating',
                total_hands=2*n*len(columns), independent_deals=n,
                simultaneous95=f'Bonferroni t intervals over {comparisons} descriptive summaries',
                styles=groups, equal_style_bb100=overall, log_sha256=checksums, plan=plan)


if __name__ == '__main__':
    print(json.dumps(summary(Path(sys.argv[1])),indent=2))
