"""An unconfirmed room is neither a strategy nor a HU100 variant."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
import scenarios as sc


class RoomDraft(unittest.TestCase):
    def test_room_is_unassigned(self):
        folder = sc.VERSIONS / '9max-wepoker'
        draft = sc.read(folder / 'draft.json')
        self.assertEqual(draft['schema'], 'holdem-room-draft-v1')
        self.assertEqual(draft['id'], folder.name)
        self.assertEqual(draft['capacity'], 9)
        self.assertEqual(draft['first_strategy_dealt_players'], 9)
        self.assertEqual(draft['status'], 'draft')
        self.assertIsNone(draft['rules'])
        self.assertIsNone(draft['permanent_baseline'])
        self.assertTrue({'dealt_players', 'game', 'blinds', 'buy_in', 'reset_each_hand',
                         'ante', 'straddle', 'fees', 'special_payoffs'} <= draft['room'].keys())
        room = draft['room']
        self.assertEqual((room['game'], room['deck'], room['dealt_players']), ('nlhe-cash', 52, 'variable'))
        self.assertIs(room['reset_each_hand'], False)
        self.assertEqual(room['ante']['choices'], ['1sb', '1bb'])
        self.assertEqual(room['fees']['rake_bps'], 300)
        self.assertEqual(room['fees']['cap_bb_per_hand'], 3)
        self.assertEqual(room['runouts']['usual'], 1)
        self.assertIs(room['insurance']['available'], True)
        self.assertEqual(room['insurance']['ai_policy'], 'decline')
        self.assertFalse((folder / 'release.json').exists())

    def test_no_strategy_by_capacity_or_remaining_players(self):
        catalogue = sc.check()
        self.assertEqual(catalogue['scenarios']['9max']['status'], 'planned')
        self.assertNotIn('9max-wepoker', catalogue['versions'])
        for count in range(2, 10):
            for rules in (None, '9max-wepoker', sc.HU100['rules']):
                if count == 2 and rules == sc.HU100['rules']:
                    continue
                with self.subTest(count=count, rules=rules), self.assertRaises(ValueError):
                    sc.resolve(count, rules, sc.FIRST)
        self.assertEqual(sc.resolve(2, sc.HU100['rules'])['id'], sc.FIRST)
        with self.assertRaises(ValueError):
            sc.resolve(2, sc.HU100['rules'], '9max-wepoker-v0.1.0')


if __name__ == '__main__':
    unittest.main()
