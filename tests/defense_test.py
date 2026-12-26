"""End-to-end HU100 regression on the pinned compact model, no network.

Run after make build/hu with python3 -B tests/defense_test.py.
Uses the real workers and requires sufficient local time and memory for a solve.
"""
import json
import os
from pathlib import Path
import subprocess
import unittest


ROOT = Path(__file__).resolve().parents[1]
PREFIX = ['r250', 'r1125', 'c', 'r1125', 'c', 'x', 'x']
JAM = ['r3375', 'r7750']


def request(*tail, hand='AcJd', button=0):
    return dict(hand=hand, button=button, board='AhJh4sTh2c', actions=PREFIX + list(tail))


def run(mode, rows):
    proc = subprocess.run(
        [os.environ.get('HU_TEST_ENGINE', 'build/hu'), 'batch', '--mode', mode, '--model', '.local/models/river-compact.onnx',
         '--limit-ms', '2550', '--threads', '2', '--seed', '11'],
        input=''.join(json.dumps(row) + '\n' for row in rows), cwd=ROOT,
        capture_output=True, text=True, check=True, timeout=45)
    if 'Sanitizer' in proc.stderr or 'runtime error:' in proc.stderr:
        raise AssertionError(proc.stderr)
    return [json.loads(line) for line in proc.stdout.splitlines()]


class DefenseTest(unittest.TestCase):
    def test_production_policy(self):
        rows = [request(*JAM), request(*JAM, button=1), request(*JAM, hand='KcAc'),
                request('r3376', 'r7750'), request('r3375'), request('r7750'),
                request('x', 'r7750'), request('x','r3375','r7750')]
        base = run('base', rows)
        answers = run('defense', rows)
        self.assertEqual(len(answers), len(rows))
        for answer in answers:
            self.assertNotIn('error', answer)
            self.assertLess(answer['elapsed_ms'], 3000)
        for i in (0, 1, 2, 6):
            answer = answers[i]
            self.assertEqual(answer['source'], 'experimental_dcfr')
            self.assertEqual(answer['status'], 'ok')
            self.assertEqual(answer['baseline'], base[i]['policy'])
            self.assertEqual(answer['gap_scope'], 'pre_jam_parent')
            self.assertIn(answer['memory_level'], ('normal', 'warning', 'unknown'))
            self.assertEqual(answer['batch_size'], 16)
            self.assertGreaterEqual(answer['search_lanes'], 0)
            self.assertLessEqual(answer['search_lanes'], 6)
            self.assertLessEqual(answer['cache_tables'], 80)
            self.assertNotIn('memory_reason', answer)
            self.assertTrue(0 <= answer['gap_pct'] <= .3)
            before, after = answer['defense_before'], answer['defense_after']
            self.assertLess(after['br_chips'], before['br_chips'] - 1e-5)
            self.assertLessEqual(after['jam_chips'], before['jam_chips'])
            self.assertTrue(0 < answer['defense_mix'] <= 1)
            self.assertLessEqual(after['br_chips'], answer['full_br_chips'])
            self.assertLessEqual(answer['bound_vs_base_chips'],
                                 answer['defense_mix']*answer['full_bound_vs_base_chips'] + 1e-6)
        first = answers[0]
        self.assertEqual(first['parent_pot_chips'], 7875)
        self.assertAlmostEqual(first['defense_before']['fold_prob'], .97869022, places=6)
        # A jam over a river lead must reproduce v1.2 exactly.
        self.assertEqual(first['defense_mix'], 1.)
        self.assertEqual(first['full_br_chips'], first['defense_after']['br_chips'])
        x = first['defense_mix']
        self.assertAlmostEqual(first['defense_after']['fold_prob'],
                               (1-x)*.97869022 + x*.22032451, places=5)
        self.assertGreater(first['worst_br_increase_chips'], 0)
        self.assertEqual(first['policy'], answers[1]['policy'])
        self.assertEqual(first['defense_after'], answers[2]['defense_after'])
        self.assertEqual(first['defense_before'], answers[2]['defense_before'])
        self.assertGreater(answers[2]['hits'], 0)
        self.assertTrue(answers[3]['approximate'])
        self.assertFalse(answers[4]['scheduled'])
        for i, status in [(3, 'approximate_history'), (4, 'not_requested'), (5, 'risk_rejected'), (7, 'prior_river_action')]:
            self.assertEqual(answers[i]['status'], status)
            self.assertEqual(answers[i]['source'], 'river_v3')
            self.assertEqual(answers[i]['policy'], base[i]['policy'])

    def test_repeated_public_history(self):
        # Each line is an independent hand. Under both memory plans, the
        # three preflop and six board-specific tables fit the two LRUs.
        answers = run('defense', [request(*JAM)] * 12)
        self.assertEqual(len(answers), 12)
        first = answers[0]
        self.assertEqual((first['status'], first['hits'], first['cache_tables']), ('ok', 0, 9))
        for row in answers[1:]:
            self.assertEqual((row['hits'], row['cache_tables'], row['search_lanes']), (9, 9, 0))
            self.assertEqual(row['policy'], first['policy'])
            self.assertEqual(row['defense_after'], first['defense_after'])


if __name__ == '__main__':
    unittest.main()
