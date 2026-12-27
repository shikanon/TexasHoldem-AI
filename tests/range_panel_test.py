"""Panel selection, safety bound, units, pairing and corruption regressions."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
from range_panel import METHODS, outside_segment, summarize, validate


def sample(i):
    methods = {name: dict(low_bound_pct=.2, high_bound_pct=.5, tv=.1, gap_pct=.09, br_bb=.25)
               for name in METHODS}
    methods['posterior'].update(low_bound_pct=.25, high_bound_pct=.4, br_bb=.20)
    # The method that maximizes actual defense EV is intentionally different
    # from the method that passes the predeclared minimax selection.
    methods['nearest'].update(low_bound_pct=.1, high_bound_pct=.8, br_bb=.01)
    return dict(deal=i, amounts=[325, 400, 475], actions=['r400','c','x','x','x','x'],
                index=0, street=0, actor=0, button=0, pot_bb=8, methods=methods,
                linear_weight=.5, harmonic_weight=.425, reference_value_bb=[0, .01],
                choice='posterior', direct_br_bb=.20, projected_br_bb=.8)


class RangePanel(unittest.TestCase):
    def test_units(self):
        panel = summarize([sample(i) for i in range(32)], True)
        m = panel['methods']['selected']
        self.assertEqual(panel['choices'], {'posterior': 32})
        self.assertAlmostEqual(m['mean_delta_pp'], -.625)
        self.assertAlmostEqual(m['simultaneous95_pp'][1], -.625)
        self.assertEqual(m['better'], 32)
        self.assertAlmostEqual(panel['vs_projected']['mean_delta_pp'], -7.5)

    def test_segment_witness(self):
        row = sample(0)
        self.assertTrue(outside_segment(row))
        # At equality the upper bound is consistent with a segment prior.
        row['direct_br_bb'] = .01 + .4*8/100
        self.assertFalse(outside_segment(row))
        row['direct_br_bb'] += 1e-8
        self.assertFalse(outside_segment(row))
        row['direct_br_bb'] += .0001
        self.assertTrue(outside_segment(row))

    def test_pairing(self):
        good = [sample(i) for i in range(32)]
        for broken in (good[:31], good[::-1], good[:31]+[good[0]]):
            with self.assertRaises(ValueError):
                summarize(broken, False)

    def test_reference_cannot_select(self):
        r = sample(0)
        r.update(choice='nearest', direct_br_bb=.01)
        with self.assertRaises(ValueError):
            validate(r, False)

    def test_tie_break(self):
        r = sample(0)
        r['methods']['posterior']['high_bound_pct'] = .5
        with self.assertRaises(ValueError):
            validate(r, False)
        r.update(choice='linear', direct_br_bb=.25)
        validate(r, False)

    def test_reject_corruption(self):
        for k, v in [('direct_br_bb', .21), ('actor', 1), ('reference_value_bb', [0, .1]),
                     ('amounts', [400, 400, 475]), ('linear_weight', .1), ('index', -1)]:
            with self.subTest(k=k), self.assertRaises(ValueError):
                validate(dict(sample(0), **{k: v}), True)
        for k, v in [('tv', 1.5), ('gap_pct', .11), ('br_bb', float('nan')), ('low_bound_pct', -1)]:
            r = sample(0)
            r['methods']['harmonic'][k] = v
            with self.subTest(k=k), self.assertRaises(ValueError):
                validate(r, False)


if __name__ == '__main__':
    unittest.main()
