"""Run with .local/cfr-env/bin/python tests/cfr_exact_test.py."""
from pathlib import Path
import sys
import unittest

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from cfr_exact import analyse


class ExactOnly(unittest.TestCase):
    def test_filtered_seats_can_reverse_conclusion(self):
        net = np.array([[10000, -10000], [200, -100]] * 10)
        mask = np.array([[False, True], [True, True]] * 10)
        result = analyse(net, mask, 100)
        self.assertEqual(result["full_match"]["bb100"], 25)
        self.assertEqual(result["exact_only"]["bb100"], -3300)
        self.assertEqual(result["split"]["zero_net_single_deals"], 10)
        self.assertEqual(result["split"]["single_excluded"]["net_bb"], 1000)
        self.assertEqual(result, analyse(net[:, ::-1], mask[:, ::-1], 100))

    def test_whole_deal_is_sampling_unit(self):
        net = np.array([[10000, -10000], [-10000, 10000]] * 10)
        result = analyse(net, np.ones_like(net, dtype=bool), 100)
        self.assertEqual(result["exact_only"]["cluster_se_bb100"], 0)
        self.assertEqual(result["exact_only"]["bootstrap"]["ci95"], [0, 0])
        self.assertLess(result["full_match"]["one_sided_95_bernstein_lower_bb100"], 0)

    def test_empty_subgroup_fails(self):
        with self.assertRaises(ValueError):
            analyse(np.zeros((10, 2)), np.zeros((10, 2), dtype=bool), 100)


if __name__ == "__main__":
    unittest.main()
