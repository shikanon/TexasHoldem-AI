"""Reproducible policy isolation, public-root weights and continuation audits."""
import unittest
from wepoker9_search_test import decision, public, batch, facing
from wepoker9_multiway_test import last_call


def research(**kw):
    return decision(rounding='floor', continuation='research', budget_ms=2300, **kw)


OPEN = [[2, 'r18']] + [[i, 'f'] for i in range(3, 7)]
FLATS = OPEN + [[7, 'c']]
THREE = OPEN + [[7, 'r54'], [8, 'f'], [0, 'f'], [1, 'f']]


class Research(unittest.TestCase):
    def test_panel_isolation(self):
        cases = [research(ante=a, mode=m) for a in (3, 6)
                 for m in ('flop_only', 'every_hand', 'fixed100')]
        fast = [dict(q, continuation='blueprint') for q in cases]
        rows = batch(*fast, *fast, dict(cases[0], continuation='prior'))
        self.assertEqual(rows[:6], rows[6:12])
        for panel, r in enumerate(rows[:6]):
            self.assertEqual((r['method'], r['panel'], r['spot']), ('wpk9_blueprint_v4', panel, 0))
            self.assertIn(r['action'], r['actions'])
            self.assertAlmostEqual(sum(r['prob']), 1)
            self.assertGreater(r['training_visits_capped'], 0)
        self.assertEqual((rows[-1]['panel'], rows[-1]['training_visits_capped']), (-1, 0))
        self.assertNotEqual(rows[0]['prob'], rows[-1]['prob'])
        for r in batch(public(fast[0]), dict(fast[0], allocation='main_first'),
                       dict(fast[0], rounding='ceil'), dict(fast[0], bb=7),
                       dict(fast[0], user_id='not public'), dict(public(cases[0]), hole='AcAh')):
            self.assertIn('error', r)
        self.assertEqual(batch(dict(public(cases[0]), rounding='nearest'))[0]['panel'], -1)

    def test_preflop_strata(self):
        histories = [[], [[2, 'c'], [3, 'c']], OPEN, FLATS, THREE, THREE + [[2, 'r132']]]
        for spot, actions in enumerate(histories):
            q = public(research(actions=actions, mode='flop_only', iterations=169))
            r, = batch(q)
            self.assertEqual(r['method'], 'wpk9_research_v4')
            self.assertEqual(r['continuation_proposal'], 'conditional_sis' if actions else 'uniform')
            self.assertEqual((r['sampling'], r['spot']), ('stratified_sis_169', spot))
            self.assertFalse(r['limited'])
            self.assertEqual(len(r['rows']), 169)
            for row in r['rows'].values():
                self.assertEqual(row['visits'], 1)
                self.assertAlmostEqual(row['effective_visits'], 1)
                self.assertAlmostEqual(sum(row['prob']), 1)
                self.assertFalse(row['all_negative_guard'])
        q = public(research(actions=FLATS, iterations=338))
        r, t = batch(q, q)
        self.assertEqual(r, t)
        self.assertIn('r54', r['actions'])
        effective = [v['effective_visits'] for v in r['rows'].values()]
        self.assertGreaterEqual(min(effective), 1)
        self.assertLessEqual(max(effective), 2.0000001)
        self.assertLess(min(effective), 1.999999)

    def test_joint_future(self):
        q = research(hole='QsJs', actions=FLATS+[[8,'c'],[0,'f'],[1,'c']],
                     board='2s7sKd',seat=1,iterations=48)
        a,b,c = batch(q, dict(q,hole='QcJc'),public(q))
        self.assertNotEqual(a['class'], b['class'])
        for r in [a,b,c]:
            self.assertEqual((r['leaf'], r['field']), ('range_weighted',4))
            self.assertGreater(r['continuation_views'],0)
            self.assertEqual(r['continuation_proposal'],'conditional_sis')
            self.assertGreater(r['continuation_mean_ess'],8)
            self.assertLess(r['continuation_low_ess'],.05*r['continuation_views'])
            self.assertLessEqual(r['continuation_low_ess'],r['continuation_views'])
            self.assertGreaterEqual(r['continuation_adjusted_ess']+1e-7,r['continuation_mean_ess'])
            self.assertLessEqual(r['continuation_adjusted_ess'],12.0000001)
        for r in [a,b]:
            self.assertEqual(r['fallback'],'paired_multiway')
            self.assertIn(r['action'],r['actions'])
            self.assertLessEqual(r['effective_visits'],r['visits']+1e-7)

    def test_fixed_fee_cliff(self):
        q = dict(facing(23), continuation='blueprint', rounding='floor')
        r, t, u = batch(q, dict(q, continuation='prior'),
                        dict(last_call(12), continuation='research', rounding='floor'))
        for v in (r,t):
            self.assertNotIn('c',v['actions'])
            self.assertTrue(any(x.startswith('r') for x in v['actions']))
        self.assertEqual((u['action'],u['joint_call_delta']),('f',-10))


if __name__ == '__main__':
    unittest.main()
