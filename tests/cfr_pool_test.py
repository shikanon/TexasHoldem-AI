"""Pool independent synthetic holdout and paired logs without any model files."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import cfr_pool as cp
from defense_validation_test import adopted, base, river
import scorecard as sc

SNAP = dict(name=cp.VERSION, mode='defense', files={sc.MODEL:sc.BASE, sc.ENGINE:'a'*64})


def trace(hand, streets, uniform=False):
    hand['cfr_fallbacks'] = int(uniform)
    hand['cfr_trace'] = [
        dict(event=i, street=s, mode='uniform' if uniform else 'exact',
             reason='missing-key' if uniform else 'positive-mass',
             translation_states=0, bound_reached=False) for i, s in streets]
    return hand


def fixture(folder, side, seed, wrong_footer=False):
    paired = side == 'old'
    plan = dict(id=folder.name, schema='hu100-cfr-paired-defense-v1' if paired
                else 'hu100-defense-holdout-v1', versions={side:SNAP}, rules=sc.RULES,
                budget_ms=sc.BUDGET, threads=sc.THREADS, profile='holdout',
                opponents=['cfr'], probes=[], seed=seed, deals=2, cfr_cache='cache',
                cfr_release=cp.CFR_RELEASE, cfr_sha256=cp.CFR_DIGEST)
    header = dict(opponent='cfr', rules=sc.RULES, seed=seed, deals=2, offset=0,
                  opponent_release=cp.CFR_RELEASE, opponent_sha256=cp.CFR_DIGEST,
                  mode='defense', old='', wide=False, limit_ms=sc.BUDGET,
                  threads=sc.THREADS, model_sha256=sc.BASE)
    reason = 'risk_rejected' if paired else 'ok'
    jam = river(status=reason) if paired else adopted('f', -100)
    stats = dict(decisions=5, scheduled=1, certified_local=1, adopted=int(not paired),
                 emergencies=0, ge_3s=0, gt_10s=0, statuses={'bad' if wrong_footer else reason:1})
    big = base(1, 'f', [], 50)
    rows = [header,
            dict(index=0, new=[trace(jam, [(1,0),(2,1),(4,2),(6,3)]),
                               trace(big.copy(), [(0,0)], paired)]),
            dict(index=1, new=[trace(base(0, 'f', [0], -50), []), trace(big, [(0,0)], True)]),
            dict(header, new_stats=stats, elapsed_s=1, bb100=-12.5,
                 external_actions=dict(exact=5-paired, uniform=1+paired, fallback=1+paired))]
    (folder/side).mkdir(parents=True)
    (folder/side/'cfr.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in rows))
    sc.save(folder/'plan.json', plan)
    sc.save(folder/'report.json', dict(plan=plan, verified=True, completed='end'))
    (folder/'report.md').write_text('synthetic')
    sc.save(folder/'checksums.json', sc.hashed(folder, [
        p.relative_to(folder) for p in folder.rglob('*') if p.is_file()]))
    return folder


class Pool(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        for mock in (patch.object(sc, 'version', return_value=SNAP),
                     patch.object(cp, 'cache_identity', return_value='cache')):
            mock.start()
            self.addCleanup(mock.stop)
        self.first = fixture(self.root/'first', 'new', '41')

    def test_paired_deal_rows_and_denominators(self):
        second = fixture(self.root/'second', 'old', '42')
        result = cp.pool([self.first, second])
        self.assertEqual(result['deals'], 4)
        self.assertEqual(result['overall']['bb100'], -12.5)
        row = result['groups']['exact_only']
        expected = cp.group_summary([2,0,1,0], [-50,0,-100,0])
        self.assertEqual(row, dict(expected, live_river=2, faced_jam=2, adopted=1))
        self.assertIsNone(result['groups']['translated_no_uniform']['bb100'])
        (second/'old/cfr.jsonl').write_text('corrupted')
        with self.assertRaisesRegex(ValueError, 'incomplete or changed'):
            cp.pool([self.first, second])

    def test_reject_repeats_and_inconsistent_statuses(self):
        with self.assertRaisesRegex(ValueError, 'duplicate deal stream'):
            cp.pool([self.first, fixture(self.root/'repeat', 'old', '41')])
        with self.assertRaisesRegex(ValueError, 'defense footer mismatch'):
            cp.pool([self.first, fixture(self.root/'wrong', 'old', '42', True)])
        with patch.object(cp, 'cache_identity', return_value='drift'):
            with self.assertRaisesRegex(ValueError, 'incompatible'):
                cp.pool([self.first, self.first])


if __name__ == '__main__':
    unittest.main()
