"""Regression checks for cross-binary pairing, control arms and decision rules."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import scorecard as card
from evaluate import evaluate
import evaluate_test as logs


class CrossBinary(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.root = Path(d.name)
        self.make = logs.EvaluateTest().fixture

    def write(self, arm, points, **changed):
        rows = self.make('river',points)
        for row in (rows[0],rows[-1]):
            row.update(model_sha256=arm*64,opponent_sha256='f'*64)
            row.update(**changed)
        path=self.root/arm
        path.write_text(''.join(json.dumps(row)+'\n' for row in rows))
        return [path]

    def test_paired_differences_use_same_deal_and_reference_config(self):
        new=self.write('a',[100,421,-300,19])
        old=self.write('b',[101,420,-299,18],mode='base')
        r=evaluate(new,100,reference_paths=old)
        delta=r['opponents']['river']['delta']
        self.assertEqual(r['reference_config']['mode'],'base')
        self.assertEqual(delta['mean'],0)
        self.assertLess(delta['sample_sd_bb'],.02)
        tighter=evaluate(new,100,reference_paths=old,alpha=.025)
        self.assertGreater(tighter['families']['T1']['simultaneous95'][1],
                           r['families']['T1']['simultaneous95'][1])
        self.assertEqual(tighter['hands'],16)

    def test_refuse_mismatched_opponent_seed_or_clock(self):
        new=self.write('a',[100,421,-300,19])
        for extra in [dict(opponent_sha256='1'*64),dict(limit_ms=120),dict(seed='43')]:
            with self.assertRaises(ValueError):
                evaluate(new,100,reference_paths=self.write('b',[1,2,3,4],**extra))

    def test_projection_cannot_pose_as_normal_cfr(self):
        rows=logs.EvaluateTest().cfr_rows()
        for h in (rows[0],rows[-1]):
            h.update(opponent='cfr-menu',mode='base',menu_projection='cfr-v2-linear-v1')
        for deal in rows[1:-1]:
            for arm in ('new','old'):
                for hand in deal[arm]:
                    hand['menu_trace']=[[k,.1,.02] for k, in hand['decisions']]
        path=self.root/'menu'
        def run():
            path.write_text(''.join(json.dumps(row)+'\n' for row in rows))
            return evaluate([path],100)
        self.assertAlmostEqual(run()['opponents']['cfr-menu']['runtime']['new']['cfr']
                               ['projection']['mean_moved'],.1)
        rows[1]['new'][0]['menu_trace'][0][2]=.5
        with self.assertRaises(ValueError):
            run()
        for h in (rows[0],rows[-1]):
            h.update(opponent='cfr')
        with self.assertRaises(ValueError):
            run()

    def test_integrity_and_spending(self):
        with patch.object(card,'STORE',self.root):
            self.assertEqual(card.allocate_look(),1)
            self.assertEqual(card.allocate_look(),2)
        run=self.root/'test'
        run.mkdir()
        card.save(run/'plan.json',dict(id='test'))
        card.save(run/'report.json',dict(plan=dict(id='test')))
        (run/'report.md').write_text('OK')
        card.save(run/'checksums.json',card.hashed(run,['plan.json','report.json','report.md']))
        self.assertTrue(card.verify(run))
        (run/'report.md').write_text('edited')
        with self.assertRaises(ValueError):
            card.verify(run)


class Gate(unittest.TestCase):
    def setUp(self):
        self.plan=dict(profile='confirm',versions={s:dict(files=s,mode='base') for s in ('new','old')})
        self.scores=dict(runtime_failures_new=[],opponents={},margin_screen='risk_improvement',
                         families={'T2':dict(sample_sd_bb=1)})
        self.tests={s:dict(performance=dict(passed=True,failures=[],protocol_sha256='P',host='X',
                    complex=dict(p95_ms=10),search_coverage_target_met=None),
                    river_by_case={'flush':3},river=dict(model=dict(exploitability_pct=4,worst_pct=10))) for s in ('new','old')}

    def decision(self):
        return card.verdict(self.plan,self.scores,self.tests)[0]

    def test_defense_requires_its_own_policy_and_no_per_spot_regression(self):
        self.plan['versions']['new']['mode']='defense'
        self.assertEqual(self.decision(),'inconclusive')
        new=self.tests['new']
        new['river_policy']='defense'
        new['river']['defense']=dict(exploitability_pct=2,worst_pct=7)
        new['river_by_case']['flush']=3.001
        self.assertEqual(self.decision(),'inconclusive')
        new['river_by_case']['flush']=2
        new['performance']['search_coverage_target_met']=False
        self.assertEqual(self.decision(),'inconclusive')

    def test_retains_baseline_unless_confirmed(self):
        self.assertEqual(self.decision(),'improved_on_panel')
        self.plan['profile']='pilot'
        self.assertEqual(self.decision(),'exploratory')
        self.plan['versions']['new']=self.plan['versions']['old']
        self.assertEqual(self.decision(),'same_version')
        del self.tests['old']
        self.assertEqual(self.decision(),'baseline')

    def test_no_compensation_for_breaking_gates(self):
        self.tests['new']['river']['model']['worst_pct']=11
        self.assertEqual(self.decision(),'inconclusive')
        self.tests['new']['performance']['failures']=['timeout']
        self.assertEqual(self.decision(),'reject')

    def test_speed_and_strength_are_separate(self):
        self.scores['margin_screen']='noninferior_pending_performance'
        self.assertEqual(self.decision(),'inconclusive')
        self.tests['new']['performance']['complex']['p95_ms']=8
        self.assertEqual(self.decision(),'faster_on_panel')
        self.scores['margin_screen']='reject'
        self.assertEqual(self.decision(),'reject')

    def test_missing_coverage_or_no_variance(self):
        self.tests['new']['performance']['search_coverage_target_met']=False
        self.assertEqual(self.decision(),'inconclusive')
        self.tests['new']['performance']['search_coverage_target_met']=True
        self.scores['families']['T2']['sample_sd_bb']=0
        self.assertEqual(self.decision(),'inconclusive')

    def test_same_average_can_hide_one_spot_regression(self):
        self.tests['new']['river_by_case']['flush']=4
        self.assertEqual(self.decision(),'inconclusive')

    def test_reference_memory_and_real_search_coverage(self):
        self.scores['opponents']['river']={'new':{},'runtime':{
            side:dict(sampled_peak_mib=90,ge_3s=0,gt_10s=0,emergencies=0,
                      scheduled=100,adopted=94) for side in ('new','old')}}
        self.plan['versions']['new']['mode']='hybrid'
        self.assertEqual(self.decision(),'inconclusive')
        r=self.scores['opponents']['river']['runtime']
        r['new']['adopted']=95
        self.assertEqual(self.decision(),'improved_on_panel')
        r['old']['sampled_peak_mib']=9000
        self.assertEqual(self.decision(),'inconclusive')


if __name__=='__main__':
    unittest.main()
