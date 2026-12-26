import sys
from pathlib import Path
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
from river_sample_report import stats,summary


class NaturalRiver(unittest.TestCase):
    def test_seat_direction_pot_weight_and_zeros(self):
        rows=[dict(pot_bb=10,model=dict(br_bb=[1,1],exploitability_pct=10),
                   defense=dict(br_bb=[.5,1.1],exploitability_pct=8)),
              dict(pot_bb=50,model=dict(br_bb=[2,2],exploitability_pct=4),
                   defense=dict(br_bb=[2,2],exploitability_pct=4))]
        a=summary(rows)
        self.assertEqual(a['delta_percentage_points']['mean'],-1)
        self.assertAlmostEqual(a['delta_bb_per_reached_river']['mean'],-.1)
        s=stats(rows)
        self.assertEqual(s['security_loss_increase']['BTN']['count'],1)
        self.assertEqual(s['security_loss_increase']['BB']['count'],0)
        self.assertEqual(s['average_regression']['count'],0)
        self.assertEqual(s['bootstrap95_delta_pp'],[-2,0])
        rows[0]['pot_bb']=20
        with self.assertRaises(ValueError):
            summary(rows)


if __name__=='__main__':
    unittest.main()
