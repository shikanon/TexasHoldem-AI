from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from slumbot_report import scores,session_audit
from slumbot_match import actions


class Report(unittest.TestCase):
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


if __name__=='__main__':
    unittest.main()
