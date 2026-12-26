"""Deterministic whole-game fixtures. No model, opponent or network required."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from defense_validation_test import base
from evaluate import CFR_RELEASE, CFR_DIGEST
import plan_match as pm
import scorecard as sc


def trace(hand,events,miss=False):
    hand['cfr_fallbacks'] = int(miss)
    hand['cfr_trace'] = [dict(event=i,street=s,mode='exact',reason='positive-mass',
                        translation_states=0,bound_reached=False) for i,s in events]
    if miss:
        hand['cfr_trace'].append(dict(event=8,street=3,mode='uniform',reason='missing-key',
                                      translation_states=0,bound_reached=False))
    return hand


def make_log(folder,side,wrong_footer=False):
    new = side=='new'
    header = dict(opponent='cfr',opponent_release=CFR_RELEASE,opponent_sha256=CFR_DIGEST,
                  rules=sc.RULES,seed='6110935',deals=2,offset=0,old='',wide=False,
                  mode='plan' if new else 'defense',limit_ms=sc.BUDGET,
                  threads=sc.THREADS,model_sha256=sc.BASE)
    # Hero checks behind and loses the showdown in the old arm. The new
    # arm bets and wins by fold after an extra uniform opponent decision.
    hand = base(0,'c x x x x x x '+('r100 f' if new else 'x'),[0,3,5,7],100 if new else -100)
    if new:
        hand['decisions'][-1][1:3] = ['experimental_dcfr','ok']
    trace(hand,[(1,0),(2,1),(4,2),(6,3)],new)
    bb = trace(base(1,'f',[],50),[(0,0)])
    stats = dict(decisions=5,scheduled=int(new),adopted=int(new),certified_local=int(new),
                 emergencies=0,ge_3s=0,gt_10s=0,sampled_peak_mib=100,max_ms=1.,
                 statuses={'timeout' if wrong_footer else 'ok':1} if new else {})
    rows = [header,dict(index=0,new=[bb,hand] if new else [hand,bb]),
            dict(index=1,new=[trace(base(0,'f',[0],-50),[]),bb]),
            dict(header,bb100=37.5 if new else -12.5,elapsed_s=1,new_stats=stats,
                 external_actions=dict(exact=6,uniform=int(new),fallback=int(new)))]
    path = folder/side/'cfr.jsonl'
    path.parent.mkdir(exist_ok=True)
    path.write_text(''.join(json.dumps(r)+'\n' for r in rows))
    return path


class PlanMatch(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)/'paired'
        def version(name):
            return dict(name=name,mode='plan' if name=='candidate' else 'defense',
                        files={sc.MODEL:sc.BASE,sc.OPPONENT:sc.BASE},opponent_sources={})
        for mock in (patch.object(sc,'version',version),patch.object(sc,'SOURCES',[]),
                     patch.object(sc,'cfr_identity',return_value='test'),
                     patch.object(sc,'command'),patch.object(pm,'ASSETS',[]),
                     patch.object(pm.secrets,'randbits',return_value=6110935)):
            mock.start()
            self.addCleanup(mock.stop)
        self.prepare()

    def prepare(self):
        pm.prepare(self.folder,'candidate','reference',2,['cfr'])

    def test_robust_vs_plan(self):
        def version(name):
            return dict(name=name,mode=name,files={sc.MODEL:sc.BASE,sc.OPPONENT:sc.BASE},
                        opponent_sources={})
        folder=self.folder.parent/'robust_panel'
        with patch.object(sc,'version',version):
            pm.prepare(folder,'robust','plan',2,['cfr'])
            for side,mode in [('new','robust'),('old','plan')]:
                path=make_log(folder,side)
                rows=[json.loads(r) for r in path.read_text().splitlines()]
                rows[0]['mode']=rows[-1]['mode']=mode
                if side=='old':
                    # The old arm also schedules all live river decisions.
                    rows[1]['new'][0]['decisions'][-1][2]='approximate_history'
                    rows[-1]['new_stats'].update(scheduled=1,statuses={'approximate_history':1})
                path.write_text(''.join(json.dumps(r)+'\n' for r in rows))
            pm.finish(folder)
            pm.finish(folder,verify_only=True)
            actual=sc.verify(folder)['panel']['opponents']['cfr']
            self.assertEqual(actual['runtime']['new']['adopted'],1)
            self.assertEqual(actual['runtime']['old']['adopted'],0)

    def test_divergent_paths_separate_lookup_groups_and_replay(self):
        make_log(self.folder,'new')
        make_log(self.folder,'old')
        with patch.object(sc,'play') as play:
            pm.finish(self.folder)
            pm.finish(self.folder,verify_only=True)
            play.assert_not_called()
        result = sc.verify(self.folder)
        panel = result['panel']
        row = panel['opponents']['cfr']
        self.assertEqual(panel['hands'],8)
        self.assertEqual(panel['equal_family_mean']['mean'],50)
        self.assertEqual(panel['bonferroni']['comparisons'],5)
        self.assertEqual(row['delta']['simultaneous95'],pm.describe([100,0],5)['simultaneous95'])
        self.assertEqual((row['changed_deals'],row['changed_hands'],row['lookup_group_changed_hands']),
                         (1,1,1))
        self.assertEqual(row['replay']['new']['groups']['exact_only']['hands'],2)
        self.assertEqual(row['replay']['old']['groups']['exact_only']['hands'],3)
        self.assertEqual(row['replay']['new']['scheduled_latency']['n'],1)
        self.assertIsNone(row['replay']['old']['adoption'])
        self.assertEqual(result['resource_failures'],[])
        self.assertEqual(result['verdict'],'exploratory')

    def test_recover_only_missing_arm_and_reject_drift(self):
        first = make_log(self.folder,'new')
        expected = sc.digest(first)
        def play(folder,plan,name):
            self.assertEqual(list(plan['versions']),['old'])
            make_log(folder,'old')
        with patch.object(sc,'play',side_effect=play) as start:
            pm.finish(self.folder)
            self.assertEqual(start.call_count,1)
        self.assertEqual(sc.digest(first),expected)
        first.write_text('corrupted')
        with self.assertRaisesRegex(ValueError,'incomplete or changed'):
            pm.finish(self.folder)

    def test_refuse_reroll_and_bad_footer(self):
        with self.assertRaises(FileExistsError):
            self.prepare()
        make_log(self.folder,'new',True)
        make_log(self.folder,'old')
        with self.assertRaisesRegex(ValueError,'footer mismatch'):
            pm.finish(self.folder)
        self.assertFalse((self.folder/'checksums.json').exists())
        self.assertFalse((self.folder/'report.json').exists())

    def test_refuse_plan_edit_and_incomplete_log(self):
        path = make_log(self.folder,'new')
        path.write_text(path.read_text().splitlines()[0]+'\n')
        with patch.object(sc,'play') as play:
            with self.assertRaisesRegex(ValueError,'expected deal'):
                pm.finish(self.folder)
            play.assert_not_called()
        with (self.folder/'plan.json').open('a') as f:
            f.write('\n')
        with self.assertRaisesRegex(ValueError,'changed run plan'):
            pm.finish(self.folder)


if __name__=='__main__':
    unittest.main()
