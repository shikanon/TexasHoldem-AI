"""The interrupted segment is never treated as a completed match."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
import slumbot_segments as ss


class Series(unittest.TestCase):
    def setUp(self):
        self.prefix=dict(version='hu100-v1',mode='base',initial=20000,blinds=[50,100],
                         endpoint='https://slumbot.com/slumbot/api/',concurrent_requests=1,protocol='fixed',
                         count=5000,created='2026-12-26T10:00:00+00:00',action_seed='5',
                         digests={'tools/slumbot_match.py':ss.digest(ROOT/'tools/slumbot_match.py')})
        self.tail=dict(self.prefix,created='2026-12-26T11:01:00+00:00',count=573,action_seed='6')
        self.spec=dict(schema='hu100-v1-slumbot-segments-v1',original_goal=5000,prefix_completed=4427,
                       continuation_count=573,continuation_seed='6',created='2026-12-26T11:00:00+00:00')

    def test_segment_contract(self):
        with patch.object(ss.policy,'verify_inputs') as check:
            ss.verify_plan(self.prefix,self.tail,self.spec)
            check.assert_called_once_with(self.prefix)
            for key,value in [('count',572),('count',573.0),('created',self.spec['created']),('initial',10000),
                              ('action_seed','5'),('protocol','other'),('digests',{}),('concurrent_requests',2)]:
                with self.subTest(key=key), self.assertRaises(ValueError):
                    ss.verify_plan(self.prefix,{**self.tail,key:value},self.spec)
            with self.assertRaises(ValueError):
                ss.verify_plan(self.prefix,self.tail,dict(self.spec,prefix_completed=4428))
            for invalid in ('05', ' 5', '-7', str(2**64), 6):
                with self.assertRaises(ValueError):
                    ss.verify_plan(self.prefix,dict(self.tail,action_seed=invalid),
                                   dict(self.spec,continuation_seed=invalid))
            ss.verify_plan(dict(self.prefix,count=1024),self.tail,
                           dict(self.spec,original_goal=1024,prefix_completed=451))

    def test_missing_receipt_is_not_accepted_by_single_run(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaises(FileNotFoundError):
                ss.policy.main(Path(d))

    def test_prefix_alteration_or_fake_receipt(self):
        with tempfile.TemporaryDirectory() as d, patch.object(ss,'verify_plan'),patch.object(ss.policy,'read',side_effect=lambda p:self.spec):
            f=Path(d)
            files=('hands.jsonl','errors.jsonl','plan.json')
            for k in files:
                (f/k).write_bytes(b'')
            self.spec['prefix_digests']={k:ss.digest(f/k) for k in files}
            ss.header(f,f)
            (f/'receipt.json').write_text('{}')
            with self.assertRaisesRegex(ValueError,'without receipt'):
                ss.header(f,f)
            (f/'receipt.json').unlink()
            (f/'hands.jsonl').write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError,'prefix changed'):
                ss.header(f,f)

    def test_reject_counter_reset_inside_segment(self):
        r=dict(session=1,winnings=1,baseline_winnings=0,session_num_hands=1,
               session_total=1,session_baseline_total=0)
        self.assertEqual(ss.session_audit([r])[1]['chips'],1)
        with self.assertRaises(ValueError):
            ss.session_audit([r,r])

    def test_per_hand_not_per_segment_mean(self):
        rows=[dict(client_pos=i%2,winnings=v,baseline_winnings=v-50,decisions=[dict(ms=2)])
              for i,v in enumerate([100,100,100,-100])]
        def block(n,sign):
            return dict(settlement=dict(hands=n,net_chips=n*sign*100,wins=n if sign>0 else 0,
                        losses=n if sign<0 else 0,ties=0,decisions=n,actions=n,showdowns=0,folds=n),
                        policy=dict(probabilities=2*n,exact_actions_and_distributions=True))
        d=ss.merged(rows,[block(3,1),block(1,-1)])
        self.assertEqual(d['observed_winnings']['mean'],50)
        self.assertEqual(d['baseline_winnings']['mean'],0)
        self.assertEqual(d['policy']['probabilities'],8)
        self.assertEqual(d['settlement']['by_seat']['BTN']['bb100'],0)
        with self.assertRaises(ValueError):
            ss.merged(rows[:-1],[block(3,1),block(1,-1)])


if __name__=='__main__':
    unittest.main()
