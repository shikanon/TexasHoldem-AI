from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from slumbot_report import scores,session_audit,interruption_audit
from slumbot_match import actions


class Report(unittest.TestCase):
    def test_hands_missing_after_timeouts(self):
        rows=[dict(session=1,winnings=100),dict(session=3,winnings=-100)]
        receipt=dict(sessions=3,interrupted_requests=2)
        errors=[dict(after=1,session=i,kind='timeout',actions=3-i) for i in (1,2)]
        self.assertEqual(interruption_audit(rows,errors,receipt)['sensitivity_bb100'],[-10000,10000])
        for bad in ([],errors[::-1],[errors[0],dict(errors[1],after=2)]):
            with self.assertRaises(ValueError):
                interruption_audit(rows,bad,receipt)
        with self.assertRaises(ValueError):
            interruption_audit([rows[0],dict(rows[1],session=2)],errors,receipt)
        self.assertEqual(interruption_audit(rows[:1],[],dict(sessions=1,interrupted_requests=0))
                         ['sensitivity_bb100'],[100,100])

    def test_wire(self):
        self.assertEqual(actions('b200c/kb500c/kk/kk'),['r200','c','x','r500','c','x','x','x','x'])
        self.assertEqual(actions('b20000c///'),['r20000','c'])
        for bad in ('u','r300','b-1','b020','b20000c////'):
            with self.assertRaises(ValueError):
                actions(bad)

    def test_session(self):
        r=[dict(session=1,winnings=-50,baseline_winnings=25,
                session_num_hands=1,session_total=-50,session_baseline_total=25)]
        self.assertEqual(session_audit(r)[1]['chips'],-50)
        with self.assertRaises(ValueError):
            session_audit(r+r)

    def test_scale(self):
        r=[dict(client_pos=0,winnings=-100),dict(client_pos=1,winnings=300)]*2
        out=scores(r)
        self.assertEqual(out['mean'],100)
        self.assertEqual(out['bootstrap95'],[100,100])
        self.assertFalse(out['duplicate_deals'])

    def test_baseline_is_already_a_difference(self):
        # The Slumbot Help example loses 8,000 chips but beats self-play by 12,000.
        rows=[dict(client_pos=0,winnings=-8000,baseline_winnings=12000),
              dict(client_pos=1,winnings=16000,baseline_winnings=-3000)]*2
        out=scores(rows,'baseline_winnings')
        self.assertEqual(out['total_chips'],18000)
        self.assertEqual(out['total_bb'],180)
        self.assertEqual(out['hands'],4)
        self.assertEqual(out['mean'],4500)
        self.assertEqual(out['unit'],'bb/100')
        self.assertEqual(out['bootstrap95'],[4500,4500])
        self.assertAlmostEqual(out['sample_sd_bb'],7500**0.5)
        self.assertLess(out['t95'][0],4500)
        self.assertGreater(out['t95'][1],4500)
        self.assertEqual(scores(rows)['mean'],4000)

    def test_baseline_counters_reset_across_sessions(self):
        first=dict(session=1,winnings=-8000,baseline_winnings=12000,
                   session_num_hands=1,session_total=-8000,session_baseline_total=12000)
        other=dict(first,session=2)
        self.assertEqual(session_audit([first,other])[2]['baseline'],12000)
        for value in (None,True,40001,-40001):
            with self.assertRaises(ValueError):
                session_audit([dict(first,baseline_winnings=value,session_baseline_total=value)])
        with self.assertRaises(ValueError):
            session_audit([first,dict(other,session_baseline_total=24000)])


if __name__=='__main__':
    unittest.main()
