"""Offline checks for serial engine comparison, no model or snapshots needed."""
from pathlib import Path
import os
import subprocess
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import memory_compare as mc
import cache_soak


class MemoryCompare(unittest.TestCase):
    def test_cache_pressure_delta(self):
        first = dict(hits=0, status='ok', eligible=True, cache_tables=9, p_call=.3,
                     p_call_base=.2, wall_ms=1000.)
        warm = dict(first, hits=9, search_lanes=0, wall_ms=10.)
        def sample(i):
            return dict(warm, memory=dict(peak_tree_footprint_mib=200 + 3*(i//cache_soak.BLOCK)))
        run = dict(rows=[{}, first]+[sample(i) for i in range(cache_soak.BLOCK*cache_soak.BLOCKS)],
                   summary=dict(ge_3000=0, memory={}))
        result = cache_soak.summarize(run)
        self.assertEqual(result['first_to_last_median_mib'], 21)
        self.assertEqual(result['failures'], ['retained_footprint'])
        run['rows'][-1]['hits'] = 0
        with self.assertRaises(ValueError):
            cache_soak.summarize(run)

    def test_fallbacks_are_not_offline_policy_matches(self):
        row = dict(offline_status='ok', offline_p_call=.7, eligible=False, p_call=.4)
        check = mc.offline_check([dict(row, status='range_budget'),
                                  dict(row, status='ok', eligible=True, p_call=.7),
                                  dict(row, status='risk_rejected')])
        self.assertEqual((check['status_matches'], check['inconsistent']), (1, 1))
        self.assertEqual((check['expected_adoptions'], check['actual_adoptions']), (3, 1))
        self.assertEqual(check['max_abs_adopted_error'], 0.)
        self.assertIsNone(mc.offline_check([dict(row, status='timeout')])['max_abs_adopted_error'])

    def test_tree_peak_is_simultaneous(self):
        mib = mc.MIB
        tree = {3:(3*mib, mib, [10,12]), 10:(2*mib, mib, [11]),
                11:(5*mib, 2*mib, []), 12:(mib, mib, [])}
        first = mc.tree_sample(3, tree.get, 2)
        self.assertEqual(first, dict(processes=4, rss_mib=11, footprint_mib=5, pressure=2))
        del tree[11]
        missing = mc.tree_sample(3, tree.get, 2)
        second = mc.tree_sample(3, lambda pid:(10*mib, 7*mib, []), 1)
        result = mc.memory([first, missing, second])
        self.assertEqual(result['peak_tree_rss_mib'], 11)
        self.assertEqual(result['peak_tree_footprint_mib'], 7)
        self.assertEqual(result['incomplete'], 1)
        self.assertEqual(result['pressure_samples'], {'1':1,'2':2})
        self.assertIsNone(mc.memory([missing])['peak_tree_footprint_mib'])

    def test_missing_system_metrics_are_not_zero(self):
        sample = mc.tree_sample(3, lambda pid:(mc.MIB,None,[]), None)
        result = mc.memory([sample])
        self.assertIsNone(result['peak_tree_footprint_mib'])
        self.assertEqual(result['peak_tree_rss_mib'], 1)
        self.assertEqual(result['pressure_samples'], {'unknown':1})

    @unittest.skipUnless(sys.platform=='darwin','uses the local libproc ABI')
    def test_apple_child_is_included(self):
        sample = mc.Darwin()
        with subprocess.Popen([sys.executable,'-B','-c','import sys; print("ready",flush=True);sys.stdin.read()'],
                              stdout=subprocess.PIPE, stdin=subprocess.PIPE) as child:
            self.assertEqual(child.stdout.readline(), b'ready\n')
            try:
                row = sample(os.getpid())
                self.assertGreaterEqual(row['processes'], 2)
                self.assertGreater(row['footprint_mib'], 0)
                self.assertGreater(row['rss_mib'], 0)
            finally:
                child.stdin.close()

    def test_inputs_are_frozen_public_jams(self):
        cases = mc.fixtures('jams')
        self.assertEqual(len(cases),32)
        for _,q,_ in cases:
            self.assertEqual(set(q),{'hand','board','actions','button'})
            state = mc.gate.replay(q)
            self.assertEqual((state['street'],state['legal']),(3,['f','c']))

    def test_probabilities_match_the_correct_policy(self):
        state = mc.gate.replay(mc.fixtures('jams')[0][1])
        base = [['c',.25],['f',.75]]
        solve = [['c',.75],['f',.25]]
        raw = dict(scheduled=True, source='river_v3', status='memory_pressure', policy=base,
                   action='f', state=state, event=state['event'], footprint_mib=77)
        accepted = dict(raw,source='experimental_dcfr',status='ok',candidate=solve,policy=solve,
                        baseline=base,action='c',gap_pct=.12,approximate=False,gap_scope='pre_jam_parent',
                        defense_before=dict(br_chips=15,jam_chips=0),defense_after=dict(br_chips=10,jam_chips=0))
        reference = dict(status='ok',before=.25,after=.75)
        old = dict(mc.decision(raw,state,reference),label='same')
        new = dict(mc.decision(accepted,state,reference),label='same')
        drift = mc.paired([old],[new])
        self.assertEqual(drift['gained'],1)
        self.assertEqual(drift['changed_actions'],1)
        self.assertEqual(drift['max_base_probability_error'],0)
        self.assertIsNone(drift['max_common_solve_error'])
        self.assertEqual(drift['max_final_probability_delta'],.5)
        self.assertEqual(mc.paired([new],[dict(new,p_call=.5)])['max_common_solve_error'],.25)
        with self.assertRaisesRegex(ValueError,'unaligned'):
            mc.paired([old],[dict(new,label='different')])
        for wrong in [dict(before=.75),dict(after=.25),dict(status='risk_rejected')]:
            with self.assertRaisesRegex(ValueError,'probability'):
                mc.decision(accepted,state,dict(reference,**wrong))


if __name__=='__main__':
    unittest.main()
