"""Synthetic full-ring fixtures. Test units are not a room stake preset."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

ENGINE = Path(__file__).resolve().parents[1] / 'build/wepoker9_replay'
sys.path.insert(0, str(ENGINE.parents[1] / 'tools'))
import wepoker9_gtopen as gt
BASE = dict(profile='wpk9-each-1sb', button=8, sb=50, bb=100,
            stack=[7200 + i*500 for i in range(9)], actions=[])
FOLDS = [[i, 'f'] for i in range(2, 8)]


def replay(*requests):
    payload = ''.join(json.dumps(dict(BASE, **q)) + '\n' for q in requests)
    out = subprocess.check_output([str(ENGINE)], text=True, input=payload, timeout=5)
    return [json.loads(line) for line in out.splitlines()]


class Replay(unittest.TestCase):
    def test_position_and_ante(self):
        for btn in range(9):
            for ante, chips in [('1sb', 50), ('1bb', 100)]:
                h, = replay(dict(button=btn, profile='wpk9-each-'+ante))
                self.assertEqual(h['actor'], (btn+3) % 9)
                self.assertEqual(h['pot'], 150 + 9*chips)
                self.assertEqual(h['call'], 100)
                self.assertEqual(h['raise_to'], [200, BASE['stack'][h['actor']] - chips])
                for i in range(9):
                    blind = {1: 50, 2: 100}.get((i-btn) % 9, 0)
                    self.assertEqual(h['bet'][i], blind)
                    self.assertEqual(h['paid'][i], chips + blind)
                    self.assertEqual(h['stack'][i] + h['paid'][i], BASE['stack'][i])

    def test_two_players_left(self):
        history = FOLDS + [[8, 'r300'], [0, 'f']]
        for profile, gross in [('wpk9-each-1sb', 1100), ('wpk9-each-1bb', 1550)]:
            facing, flop, river = replay(*[dict(profile=profile, actions=history+events)
                                         for events in ([], [[1, 'c']], [[1, 'c']]+[[1,'x'], [8,'x']]*3)])
            self.assertEqual(facing['call'], 200)
            self.assertEqual(flop['live'], [1, 8])
            self.assertEqual(len(flop['dealt']), 9)
            self.assertEqual((flop['street'], flop['actor'], flop['pot']), (1, 1, gross))
            self.assertEqual(river['pots'], [{'chips': gross, 'eligible': [1, 8]}])
            self.assertEqual(river['rake_hundredths'], dict(flop_only=gross*3, every_hand=gross*3))

    def test_steal_and_carry(self):
        # BTN's uncalled 2BB must not be raked. The BB matched 1BB.
        actions = FOLDS + [[8, 'r300'], [0, 'f'], [1, 'f']]
        for fee in (0, 21):
            h, = replay(dict(actions=actions, awards=[[0]*8+[700-fee]]))
            self.assertEqual(h['returned'][8], 200)
            self.assertEqual(h['pot'], 700)
            self.assertEqual(h['rake_hundredths'], dict(flop_only=0, every_hand=2100))
            self.assertEqual(sum(h['next_stack']), sum(BASE['stack'])-fee)
            following, = replay(dict(button=0, stack=h['next_stack']))
            self.assertEqual(following['stack'][8], BASE['stack'][8]+700-fee-150-50)
            self.assertEqual(following['actor'], 3)

    def test_cap_is_whole_hand(self):
        # All-in preflop with a runout. 3 players contest the main pot,
        # 2 the side pot. Third stack's uncalled chips are returned.
        stacks = BASE['stack'].copy()
        stacks[2:5] = [4050, 8050, 9050]
        actions = [[2, 'r4000'], [3, 'r8000'], [4, 'r9000']] + [[i, 'f'] for i in [5,6,7,8,0,1]]
        main = [0, 0, 12300] + [0]*6
        side = [0, 0, 0, 8000] + [0]*5
        q = dict(stack=stacks, actions=actions)
        h, ineligible, double_fee = replay(dict(q, awards=[main, side]),
            dict(q, awards=[main, [0,0,8000]+[0]*6]), dict(q, awards=[main,[0,0,0,7760]+[0]*5]))
        self.assertEqual(h['pots'], [dict(chips=12600, eligible=[2,3,4]), dict(chips=8000, eligible=[3,4])])
        self.assertEqual(h['returned'][4], 1000)
        self.assertEqual(h['rake_hundredths'], dict(flop_only=30000, every_hand=30000))
        self.assertEqual(sum(h['next_stack']), sum(stacks)-300)
        self.assertIn('error', ineligible)
        self.assertIn('error', double_fee)

    def test_fail_closed_without_poisoning_next_request(self):
        invalid = [dict(profile='hu100'), dict(stack=[2000]*8), dict(stack=[2000]*8+[0]),
                   dict(stack=[1 << 32]*9), dict(sb=True), dict(button=-1),
                   dict(stack=[1]*9), dict(hand='KdKs'), dict(board='Ac7d2c'),
                   dict(actions=[[3, 'f']]), dict(actions=[[2, 'x']]), dict(actions=[[2, 'r199']]),
                   dict(awards=[]), dict(actions=FOLDS+[[8, 'f'], [0, 'f'], [1, 'x']])]
        *failed, good = replay(*invalid, {})
        self.assertEqual(len(failed), len(invalid))
        self.assertTrue(all('error' in r for r in failed))
        self.assertEqual(good['pot'], 600)
        conflict = '{"profile":"hu100",' + json.dumps(BASE)[1:]
        output = subprocess.check_output([str(ENGINE)], text=True, input=conflict, timeout=5)
        self.assertIn('error', json.loads(output))

    def test_gtopen_position_stack_and_rake_units(self):
        for btn in (0, 5, 8):
            for profile, ante in [('wpk9-each-1sb', 0.5), ('wpk9-each-1bb', 1)]:
                q = dict(BASE, profile=profile, button=btn)
                result = gt.export(q, [300, 500], 'flop_only')
                self.assertEqual(result['open_raises'], [3, 5])
                self.assertEqual(result['posts'], [0]*7 + [0.5, 1])
                self.assertEqual(result['ante'], ante)
                self.assertEqual((result['rake_pct'], result['rake_cap']), (3, 3))
                self.assertTrue(result['no_flop_no_drop'])
                for j, chips in enumerate(result['stacks']):
                    self.assertEqual(chips + ante, q['stack'][(btn+3+j) % 9] / 100)
        self.assertFalse(gt.export(BASE, [300], 'every_hand')['no_flop_no_drop'])
        for q, opens in [(BASE,[150]), (BASE,[99999]), (dict(BASE,actions=FOLDS),[300]),
                         (dict(BASE,stack=[150]*9),[300])]:
            with self.assertRaises(ValueError):
                gt.export(q, opens, 'flop_only')


if __name__ == '__main__':
    unittest.main()
