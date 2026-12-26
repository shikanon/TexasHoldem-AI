"""Review weighting, interval units, incomplete solves and data corruption."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import river_stress as study


def sample(i):
    public=dict(button=0,board='Jd2c4s6h8d',actions=['c','x','x','x','x','x'])
    group={}
    change=i%2
    def outcome(x):
        return dict(ev_bb=x,overfold_bb=.25,overcall_bb=.5,planned=3,fallback=0,terminal_mass_ratio=1)
    for name in study.OPPONENTS:
        group[name]=dict(old=[outcome(-1),outcome(1)],new=[outcome(-1),outcome(1+2*change)],
                         delta=dict(ev_bb=change,overfold_bb=0,overcall_bb=0))
    r=dict(id=str(i),native_reach=True,public=public,compatible_mass=.9,compatible_pairs=1070190,
           opponents=group)
    return r,dict(public,id=str(i))


class Stress(unittest.TestCase):
    def test_metrics(self):
        rows=[]
        for i in range(study.N):
            r,q=sample(i)
            study.validate(r,q)
            rows.append(r)
        result=study.summarize(rows)
        for opp in result.values():
            self.assertEqual(opp['ev_bb']['delta'],.5)
            self.assertEqual(opp['ev_bb']['positive'],8)
            self.assertEqual(opp['overfold_bb']['delta'],0)
            a,b=opp['ev_bb']['simultaneous95']
            self.assertTrue(0<a<.5<b<1)
        with self.assertRaises(ValueError):
            study.summarize(rows[:-1]+[rows[0]])

    def test_corruption(self):
        for key,val in [('fallback',1),('ev_bb',5),('ev_bb',float('nan')),
                        ('terminal_mass_ratio',.95),('overcall_bb',-.01)]:
            r,q=sample(0)
            r['opponents']['nit']['old'][0][key]=val
            with self.assertRaises(ValueError):
                study.validate(r,q)
        r,q=sample(0)
        q['board']='Jd2c4s6h8s'
        with self.assertRaises(ValueError):
            study.validate(r,q)


if __name__=='__main__':
    unittest.main()
