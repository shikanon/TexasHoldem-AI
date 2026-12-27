"""Small deterministic public-root solves. No match or strength evaluation."""
from wepoker9_engine_test import hand, river, batch
import unittest


def decision(ante=3, **overrides):
    q = hand(ante, op='decide', actions=[], seed=17, seat=2, hole='AcAh',
             iterations=24, budget_ms=1000)
    del q['show']
    return dict(q, **overrides)


def public(q):
    return {**{k:v for k,v in q.items() if k not in ('seat','hole')},'op':'solve'}


def facing(size, allin=False, **overrides):
    q = river(3,size)
    if allin:
        q['stack'][8] = 3+12+size
    return dict(decision(actions=q['actions'][:-1],seat=1,stack=q['stack'],
                         board='AcAd2s5h9c',hole='AsAh'),**overrides)


class Search(unittest.TestCase):
    def test_six_roots_and_repeatability(self):
        qs = [public(decision(ante,mode=mode)) for ante in [3,6]
              for mode in ['flop_only','every_hand','fixed100']]
        rows = batch(*qs,*qs)
        self.assertEqual(rows[:6],rows[6:])
        for q,r in zip(qs,rows):
            self.assertNotIn('error',r)
            self.assertEqual(r['iterations'],q['iterations'])
            self.assertEqual(sum(x['visits'] for x in r['rows'].values()),r['iterations'])
            self.assertEqual(r['actor'],2)
            self.assertIn('r18',r['actions'])
            self.assertIn('r30',r['actions'])
            self.assertIn('r20' if q['profile'].endswith('sb') else 'r29',r['actions'])
            for x in r['rows'].values():
                self.assertEqual(len(x['prob']),len(r['actions']))
                self.assertAlmostEqual(sum(x['prob']),1)
                self.assertTrue(all(p>=0 for p in x['prob']))
        self.assertTrue(set('r'+str(i) for i in [31,32,33,34,35,36]) <= set(rows[2]['actions']))

    def test_terminal_river_call(self):
        # Quads on a dry board. At the threshold even an unbeatable call loses.
        qs=[facing(n,True) for n in (22,23,24,46,47)]
        rows = batch(*qs,dict(qs[1],mode='every_hand'))
        self.assertEqual([r['action'] for r in rows],list('cfffcc'))
        for r,delta in zip(rows,[76,-23,-22,0,1,74]):
            self.assertAlmostEqual(r['call_minus_fold'],delta)
            self.assertNotIn('raise_to',r)

    def test_only_prune_losing_call(self):
        below, at, above = batch(*(public(facing(n)) for n in [22,23,47]))
        self.assertIn('c',below['actions'])
        self.assertNotIn('c',at['actions'])
        self.assertIn('f',at['actions'])
        self.assertIn('r46',at['actions'])
        self.assertIn('c',above['actions'])

    def test_no_hidden_inputs(self):
        q=decision()
        forbidden = [dict(q,board='2c3c4c'),dict(q,seat=4),dict(q,hole='AsAs'),
                     dict(q,iterations=0),dict(q,budget_ms=2401),dict(q,seed=-1),
                     dict(q,user_id='irrelevant'),dict(q,show=[None]*9),dict(public(q),hole=q['hole']),
                     dict(q,mode='unknown'),dict(q,allocation='unknown'),dict(q,rounding='unknown')]
        self.assertTrue(all('error' in r for r in batch(*forbidden)))

    def test_sparse_fallback(self):
        for r in batch(*(decision(mode=m,iterations=1) for m in ['fixed100','flop_only','every_hand'])):
            self.assertEqual(r['fallback'],'paired_checkdown')
            self.assertEqual(r['baseline_samples'],128)
            self.assertNotEqual(r['action'],'f')
            self.assertIn(r['action'],r['actions'])
            self.assertGreater(r['baseline_mean_lift'],0)

    def test_full_solver_selects_public_row(self):
        # The root policy for a given bucket must match regardless of which
        # private hand the caller will eventually select.
        q = facing(22,False,iterations=20000,mode='every_hand',budget_ms=2200)
        all_rows, decision_row = batch(public(q),q)
        self.assertFalse(all_rows['limited'])
        self.assertEqual(all_rows['iterations'],decision_row['iterations'])
        self.assertIn('prob',decision_row)
        self.assertEqual(all_rows['rows']['percentile_31']['prob'],decision_row['prob'])
        self.assertIn(decision_row['action'],all_rows['actions'])

    def test_flop_and_turn(self):
        q = facing(23,False)
        rows=batch(dict(q,actions=q['actions'][:9],board='AcAd2s'),
                   dict(q,actions=q['actions'][:11],board='AcAd2s5h'))
        for r in rows:
            self.assertEqual(r['actor'],1)
            self.assertEqual(r['call'],0)
            self.assertNotIn('f',r['actions'])
            self.assertIn(r['action'],r['actions'])
            self.assertEqual(r['leaf'],'checkdown')

    def test_four_way_continuation(self):
        q = decision(actions=[[2,'r18'],*[[i,'f'] for i in range(3,7)],
                              [7,'c'],[8,'c'],[0,'f'],[1,'c']],
                     seat=1,board='2h5c9s',continuation='rollout',iterations=160)
        a,b,c,d = batch(public(q),public(q),public(dict(q,continuation='checkdown')),
                        public(dict(q,continuation='unknown')))
        self.assertEqual(a,b)
        self.assertEqual(a['pot'],102)
        self.assertEqual(a['leaf'],'rollout')
        self.assertEqual(a['iterations'],160)
        self.assertNotEqual(a['rows'],c['rows'])
        self.assertIn('error',d)


if __name__ == '__main__':
    unittest.main()
