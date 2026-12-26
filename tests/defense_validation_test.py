"""Synthetic, offline terminal-defense differential audit tests."""
from copy import deepcopy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import defense_validation as audit
import scorecard as sc


def base(seat, moves, events, net):
    return dict(seat=seat, actions=moves.split(), net=net, lbr_interpolations=0,
                decisions=[[k, 'river_v3', 'not_requested', 1., .5] for k in events])


def river(last='f', net=-100, mass=.875, source='river_v3', status='not_requested'):
    hand = base(0, 'c x x x x x r9900 '+last, [0, 3, 5, 7], net)
    hand['decisions'][-1][1:] = [source, status, 3., mass]
    return hand


def adopted(last='c', net=-10000, mass=.625):
    return river(last, net, mass, 'experimental_dcfr', 'ok')


class DefenseValidation(unittest.TestCase):
    def test_independent_deck_and_sign(self):
        # build/cfr_deals 6110935 0 5 and build/cfr_deals 6110936 6 1
        self.assertEqual(''.join(audit.deal(6110935, 0)), '6sKc9dTcAhKd7h3c9s')
        self.assertEqual(''.join(audit.deal(6110936, 6)), '3cAs2c8h2dQd4s8d5d')
        self.assertEqual([audit.showdown(audit.deal(6110935, i)) for i in range(5)],
                         [-1, 1, 1, -1, 0])

    def test_change_and_no_change_both_count(self):
        ledger = audit.Ledger()
        self.assertEqual(ledger.compare(adopted(), river(), 0, -1, 0), (-9900, -4950))
        # The same sampled fold can hide a material difference in call probability.
        self.assertEqual(ledger.compare(adopted('f', -100, .375), river(), 0, 1, 1), (0, 5050))
        self.assertEqual(ledger.compare(river(status='risk_rejected'), river(), 0, 0, 2), (0, 0))
        self.assertEqual(ledger.compare(adopted('c', 0), river(), 0, 0, 3), (100, 50))
        self.assertEqual(ledger.compare(adopted('f', -100, .875),
                                        river('c', 10000, .625), 0, 1, 4), (-10100, -5050))
        out = ledger.summary()
        self.assertEqual(out['scheduled'], 5)
        self.assertEqual(out['adopted'], 4)
        self.assertEqual(out['fallback_reasons'], {'risk_rejected': 1})
        self.assertEqual(out['changes'], {'c_to_f': 1, 'f_to_c': 2})
        self.assertEqual(out['changed_deals'], 3)

    def test_raise_jam_big_blind(self):
        old = base(1, 'r250 r1125 c r1125 c x x r3375 r7750 f', [1, 3, 5, 7, 9], -5625)
        new = deepcopy(old)
        new['actions'][-1] = 'c'
        new['decisions'][-1][1:] = ['experimental_dcfr', 'ok', 10., .75]
        new['net'] = 10000
        self.assertEqual(audit.Ledger().compare(new, old, 1, -1, 0), (15625, 3906.25))

    def test_no_spurious_jams(self):
        for hand in (base(0, 'r10000 c', [0], -10000),
                     base(0, 'c x x x r9900 f', [0, 3, 5], -100),
                     base(0, 'c x x x x x r9899 f', [0, 3, 5, 7], -100),
                     base(1, 'c x x x x x r9900 c', [1, 2, 4, 6], 10000),
                     base(0, 'r200 c x x x x x x', [0, 3, 5, 7], -200)):
            self.assertIsNone(audit.replay(hand, hand['seat'], -1))
            self.assertEqual(audit.Ledger().compare(hand, hand, hand['seat'], -1, 0), (0, 0))
        for prefix, events in [('c x x x r9900', [0, 3, 5]), ('c x x x x x r9899', [0, 3, 5, 7])]:
            with self.assertRaises(ValueError):
                audit.Ledger().compare(base(0, prefix+' c', events, -10000 if len(events)==3 else -9999),
                                       base(0, prefix+' f', events, -100), 0, -1, 0)

    def test_reject_corrupt_or_out_of_scope(self):
        invalid = [river('c', -10000, .625, status='timeout'), adopted('f', -100, 1.5),
                   river(status='approximate_history', mass=.25), adopted('c', 10000),
                   dict(adopted(), seat=1), dict(adopted(), lbr_interpolations=1),
                   dict(adopted(), actions=['f']),
                   dict(adopted(), actions='c x x x x x r9900 x'.split())]
        for index, value in [(0, 1), (1, 'experimental_dcfr'), (2, 'timeout'), (4, .25)]:
            corrupt = adopted()
            corrupt['decisions'][0][index] = value
            invalid.append(corrupt)
        for hand in invalid:
            with self.subTest(hand=hand), self.assertRaises(ValueError):
                audit.Ledger().compare(hand, river(), 0, -1, 0)

    def test_shared_deal_clusters(self):
        a = ([100., -100.], [10., 20.])
        b = ([-100., 100.], [20., 10.])
        combined = audit.metrics(audit.combined([a, b]))
        self.assertEqual(combined['delta']['t95'], [0, 0])
        self.assertEqual(combined['rb_delta']['t95'], [15, 15])
        with self.assertRaises(ValueError):
            audit.combined([a, ([1], [2])])

    def test_verified_scorecard(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            with self.assertRaises(ValueError):
                audit.audit(folder)
            old = sc.read(sc.ROOT/'reports/hu100-v1-manifest.json')
            new = dict(old, name='hu100-v1.1.0', mode='defense')
            plan = dict(id=folder.name, profile='smoke', rules=sc.RULES, versions=dict(new=new, old=old),
                        seed='6110935', deals=2, budget_ms=sc.BUDGET, threads=sc.THREADS,
                        opponents=['tag'], probes=[])
            panel = dict(independent_deals=2, hands=8, equal_family_mean=dict(mean=-2475),
                         opponents={'tag': dict(delta=dict(mean=-2475))})
            sc.save(folder/'plan.json', plan)
            sc.save(folder/'report.json', dict(plan=plan, panel=panel, completed='ok'))
            (folder/'report.md').write_text('synthetic')
            for side, snap in plan['versions'].items():
                candidate = int(side == 'new')
                header = dict(opponent='tag', rules=sc.RULES, seed=plan['seed'], deals=2, offset=0,
                              mode=snap['mode'], old='', wide=False, limit_ms=sc.BUDGET,
                              threads=sc.THREADS, model_sha256=sc.BASE)
                stats = dict(decisions=5, scheduled=candidate, certified_local=candidate, adopted=candidate,
                             emergencies=0, ge_3s=0, gt_10s=0, statuses={'ok':1} if candidate else {})
                first = adopted() if candidate else river()
                big = base(1, 'f', [], 50)
                body = [header, dict(index=0, new=[first, big]),
                        dict(index=1, new=[base(0, 'f', [0], -50), big]),
                        dict(header, elapsed_s=1, new_stats=stats, bb100=(first['net']+50)/4)]
                (folder/side).mkdir()
                (folder/side/'tag.jsonl').write_text(''.join(json.dumps(r)+'\n' for r in body))
            sc.save(folder/'checksums.json', sc.hashed(folder, [
                p.relative_to(folder) for p in folder.rglob('*') if p.is_file()]))
            with patch.object(sc, 'version', {v['name']:v for v in (old, new)}.__getitem__):
                data = audit.audit(folder)['panel']['overall']
                self.assertEqual(data['paired_hands'], 4)
                self.assertEqual(data['changed_hands'], 1)
                self.assertEqual(data['delta']['mean'], -2475)
                self.assertEqual(data['rb_delta']['mean'], -1237.5)
                self.assertEqual(data['total_delta_chips'], -9900)
                self.assertEqual(data['total_rb_delta_chips'], -4950)
                (folder/'new/tag.jsonl').write_text('incomplete')
                with self.assertRaises(ValueError):
                    audit.audit(folder)


if __name__ == '__main__':
    unittest.main()
