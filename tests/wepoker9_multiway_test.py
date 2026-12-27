"""Small public solves and independent terminal-chip oracles for the v3 candidate."""
import unittest
from wepoker9_search_test import decision, public, batch


def enhanced(**kw):
    return decision(continuation='multiway', **kw)


def last_call(n, board='AcAd2s5h9c', hole='AsAh'):
    history = [[2,'r12']]+[[i,'f'] for i in range(3,8)]+[[8,'c'],[0,'f'],[1,'c']]
    history += [[1,'x'],[2,'x'],[8,'x']]*2+[[1,'x'],[2,'r'+str(n)],[8,'c']]
    stacks = [600]*9
    stacks[2] = stacks[8] = 15+n
    return enhanced(board=board,hole=hole,actions=history,seat=1,stack=stacks,iterations=160)


class Multiway(unittest.TestCase):
    def test_full_coverage(self):
        q=public(enhanced(iterations=169,mode='flop_only'))
        r,s,t=batch(q,q,dict(q,continuation='rollout'))
        self.assertEqual(r,s)
        self.assertEqual(r['sampling'],'stratified_169')
        self.assertEqual(r['method'],'wpk9_multiway_v3')
        self.assertEqual(r['max_new_raises'],3)
        self.assertEqual(len(r['rows']),169)
        self.assertLess(len(t['rows']),169)
        self.assertTrue(set(['r15','r18','r24','r30','r36'])<=set(r['actions']))
        for row in r['rows'].values():
            self.assertEqual(row['visits'],1)
            self.assertAlmostEqual(sum(row['prob']),1.)
            self.assertGreaterEqual(min(row['prob']),0)
        self.assertLess(r['rows']['AA']['prob'][0],r['rows']['72o']['prob'][0])
        self.assertLess(r['rows']['72o']['prob'][-1],.001)

    def test_fee_cliff_three_way(self):
        # Matched pot 66+3n. Hero can win every showdown, but not every call.
        qs=[last_call(n) for n in [11,12,16,17,18]]
        for r,v in zip(batch(*qs),[88,-10,-2,0,2]):
            self.assertEqual(r['method'],'wpk9_joint_river_call_v3')
            self.assertEqual(r['joint_samples'],160)
            self.assertEqual(r['joint_call_delta'],v)
            self.assertEqual(r['joint_call_se'],0)
            self.assertEqual(r['action'],'c' if v>0 else 'f')
        # A royal flush on board splits twenty chips 7,7,6 from left of button.
        r=batch(last_call(18,'TsJsQsKsAs','AcAd'))[0]
        self.assertEqual(r['joint_call_delta'],-11)
        self.assertEqual(r['action'],'f')

    def test_squeeze_and_fallback(self):
        q=enhanced(iterations=1,actions=[[2,'r18']]+[[i,'f'] for i in range(3,7)]+[[7,'c']],seat=8)
        a,b=batch(q,dict(q,hole='7s2c'))
        self.assertTrue({'r45','r54','r72','r81'}<=set(a['actions']))
        self.assertEqual(a['class'],'AA')
        self.assertEqual(b['class'],'72o')
        self.assertEqual(a['actions'],b['actions'])
        for r in [a,b]:
            self.assertEqual(r['sampling'],'weighted_classes')
            self.assertEqual(r['field'],5)
            self.assertEqual(r['fallback'],'paired_multiway')
            self.assertEqual(r['baseline_samples'],128)
            self.assertGreater(r['baseline_reraises'],0)
            self.assertIn(r['action'],r['actions'])

    def test_same_made_different_draw(self):
        q=enhanced(iterations=24,hole='QsJs',actions=[[2,'r18']]+[[i,'f'] for i in range(3,7)]+
                   [[7,'c'],[8,'c'],[0,'f'],[1,'c']],board='2s7sKd',seat=1)
        a,b,c=batch(q,dict(q,hole='QcJc'),dict(q,hole='JhQh'))
        self.assertNotEqual(a['class'],b['class'])
        self.assertEqual(b['class'],c['class'])
        self.assertTrue(a['class'].startswith('texture_'))
        for r in [a,b,c]:
            self.assertEqual(r['field'],4)
            self.assertEqual(r['leaf'],'multiway')
            self.assertEqual(r['iterations'],24)
            self.assertEqual(r['pot'],102)
            self.assertIn(r['action'],r['actions'])

    def test_public_risk_filter(self):
        # Fixed-fee four-way flop. Two raises exceed the pot after calling.
        q=enhanced(iterations=2400,mode='fixed100',budget_ms=2200,board='Js8s2d',
                   hole='JcTh',seat=8,rounding='floor',actions=[[2,'r18']]+
                   [[i,'f'] for i in range(3,7)]+[[7,'c'],[8,'c'],[0,'f'],[1,'c'],
                   [1,'x'],[2,'r36'],[7,'c']])
        decision,solution=batch(q,public(q))
        row=solution['rows'][decision['class']]
        for k in ['raw_prob','prob','all_negative_guard','overbet_guard']:
            self.assertEqual(row[k],decision[k])
        self.assertAlmostEqual(sum(row['raw_prob']),1.)
        self.assertAlmostEqual(sum(row['prob']),1.)
        self.assertEqual(row['all_negative_guard'],all(v<0 for v in row['training_delta_vs_first'][1:]))
        if row['all_negative_guard']:
            self.assertEqual(decision['action'],'f')
        for item in row['overbet_guard']:
            i=solution['actions'].index(item['action'])
            self.assertLessEqual(item['mean_vs_first'],item['se'])
            self.assertEqual(row['prob'][i],0)
        self.assertIn('r579',[x['action'] for x in row['overbet_guard']])

    def test_six_rules_short_and_mixed(self):
        qs=[decision(ante,mode=m,stack=[300,600,210,1200,450,600,1200,480,600],
                     iterations=8,continuation='multiway') for ante in [3,6]
            for m in ['fixed100','flop_only','every_hand']]
        for q,r in zip(qs,batch(*qs)):
            self.assertEqual(r['field'],9)
            self.assertFalse(r['limited'])
            self.assertIn(r['action'],r['actions'])
            self.assertEqual(r['pot'],36 if q['profile'].endswith('sb') else 63)


if __name__=='__main__':
    unittest.main()
