"""Synthetic paired logs. No live matches, engines or external model required."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import strength_review as review
import scorecard as sc
from defense_validation_test import adopted, base, river


TAG = 'hu100-v1.2.0'


def synthetic(folder):
    old = sc.read(sc.ROOT/'reports/hu100-v1-manifest.json')
    new = deepcopy(old)
    new.update(name=TAG, mode='defense')
    new['files'][sc.ENGINE] = 'a'*64
    plan = dict(id=folder.name, profile='holdout', rules=sc.RULES, versions=dict(new=new, old=old),
                seed='6110935', deals=2, budget_ms=sc.BUDGET, threads=sc.THREADS,
                opponents=['tag'], family={'tag':sc.FAMILY['tag']}, probes=[], alpha=.05, bootstrap=2000)
    for side, snap in plan['versions'].items():
        candidate = int(side == 'new')
        header = dict(opponent='tag', rules=sc.RULES, seed=plan['seed'], deals=2, offset=0,
                      mode=snap['mode'], old='', wide=False, limit_ms=sc.BUDGET,
                      threads=sc.THREADS, model_sha256=sc.BASE)
        stats = dict(decisions=5, scheduled=candidate, certified_local=candidate, adopted=candidate,
                     emergencies=0, max_ms=3., ge_3s=0, gt_10s=0, statuses={'ok':1} if candidate else {})
        first = adopted() if candidate else river()
        big = base(1, 'f', [], 50)
        body = [header, dict(index=0, new=[first, big]),
                dict(index=1, new=[base(0, 'f', [0], -50), big]),
                dict(header, elapsed_s=1, new_stats=stats, bb100=(first['net']+50)/4)]
        (folder/side).mkdir()
        (folder/side/'tag.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in body))
    panel = sc.evaluate([folder/'new/tag.jsonl'], reference_paths=[folder/'old/tag.jsonl'])
    sc.save(folder/'plan.json', dict(plan, planned='start'))
    sc.save(folder/'report.json', dict(plan=dict(plan, planned='start'), panel=panel,
                                      completed='end', probe=None, verdict='exploratory'))
    (folder/'report.md').write_text('synthetic')
    sc.save(folder/'checksums.json', sc.hashed(folder, [
        p.relative_to(folder) for p in folder.rglob('*') if p.is_file()]))
    cards = {v['name']: dict(id=v['name'], mode=v['mode'], model_sha256=sc.BASE,
                              engine_sha256=v['files'][sc.ENGINE], inventory_sha256='b'*64)
             for v in (new, old)}
    return cards


class StrengthReview(unittest.TestCase):
    def test_verified_deals_and_version_lock(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            cards = synthetic(folder)
            with patch.object(review.holdout, 'checks') as checks, \
                    patch.object(review.scenarios, 'resolve', lambda players, rules, name: cards[name]):
                result = review.review(folder, TAG)
                checks.assert_called_once()
                overall = result['panel']['overall']
                self.assertEqual(result['hands_both_versions'], 8)
                self.assertEqual(overall['paired_hands'], 4)
                self.assertEqual(overall['new']['mean'], -2487.5)
                self.assertEqual(overall['old']['mean'], -12.5)
                self.assertEqual(overall['delta']['mean'], -2475)
                self.assertEqual(overall['rb_delta']['mean'], -1237.5)
                self.assertEqual(overall['rb_new']['mean']-overall['rb_old']['mean'], -1237.5)
                self.assertEqual(overall['jam_latency'], dict(n=1, p95_ms=3., max_ms=3.))
                self.assertEqual(overall['adopted'], 1)
                self.assertEqual(overall['changes'], {'f_to_c':1})
                with self.assertRaisesRegex(ValueError, 'different locked version'):
                    review.review(folder, 'hu100-v1.3.0')
                cards[TAG]['engine_sha256'] = 'b'*64
                with self.assertRaisesRegex(ValueError, 'wrong release'):
                    review.review(folder, TAG)
                (folder/'new/tag.jsonl').write_text('corrupt')
                with self.assertRaisesRegex(ValueError, 'incomplete or changed'):
                    review.review(folder, TAG)

    def test_separate_lookup_classes(self):
        modes = [[], ['exact','exact'], ['exact','translated'], ['translated','uniform']]
        self.assertEqual(tuple(review.cfr_group([dict(mode=k) for k in trace]) for trace in modes),
                         review.GROUPS)
        with self.assertRaises(ValueError):
            review.cfr_group([dict(mode='unknown')])

    def test_whole_deal_cfr_ratio(self):
        # Three hits over two deals, constant 100 chips per hit, one no-action hand.
        groups = dict(exact_only=([2,1], [200,100], [100,50]), no_action=([0,1], [0,-50], [0,-50]),
                      any_uniform=([0,0], [0,0], [0,0]))
        totals = dict(new=[100,25], old=[50,0])
        report = review.cfr_summary(groups, totals)
        first = report['exact_only']
        self.assertEqual(first['new']['conditional_t95'], [100,100])
        self.assertEqual(first['new']['contribution_bb100'], 75)
        self.assertEqual(first['delta']['bb100'], 50)
        self.assertIsNone(report['any_uniform']['old']['bb100'])
        self.assertIsNone(report['no_action']['new']['conditional_t95'])
        totals['old'][0] += 1
        with self.assertRaises(ValueError):
            review.cfr_summary(groups, totals)

    def test_pair_preserves_covariance(self):
        columns = dict(new=[-10,20], old=[-11,19], rb_new=[-10,20], rb_old=[-10,20])
        summary = review.rates(columns)
        self.assertEqual(summary['delta']['t95'], [1,1])
        self.assertEqual(summary['rb_delta']['t95'], [0,0])
        with self.assertRaisesRegex(ValueError, 'inconsistent paired'):
            review.augment({}, columns, dict(new=dict(mean=5, t95=[0,0])))
        with self.assertRaises(ValueError):
            review.rates(dict(columns, old=[1]))


if __name__ == '__main__':
    unittest.main()
