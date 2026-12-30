"""Isolated v7 training and v8 conditional-rollout regression checks."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from wepoker9_engine_test import MODES
from wepoker9_multiway_test import last_call
from wepoker9_research_test import FLATS, research
from wepoker9_search_test import facing, public

ROOT = Path(__file__).resolve().parents[1]
ENGINE = ROOT / 'build/wpk9_search'
TRAINER = ROOT / 'build/wpk9_train'
ENV = {k: v for k, v in os.environ.items() if not k.startswith('WPK9_')}


def train(path, deals=8192, seed=71001):
    return subprocess.run([TRAINER, '--deals', str(deals), '--seed', str(seed), '--output', path],
                          env=ENV, capture_output=True, text=True, timeout=60)


def batch(*requests, model=None, style=None, scope=None):
    env = ENV.copy()
    if model is not None:
        env['WPK9_PREFLOP_FILE'] = str(model)
    if style is not None:
        env['WPK9_CONTINUATION'] = style
    if scope is not None:
        env['WPK9_SEARCH_SCOPE'] = scope
    data = ''.join(json.dumps(q) + '\n' for q in requests)
    out = subprocess.check_output([ENGINE], input=data, text=True, env=env, timeout=30)
    rows = [json.loads(line) for line in out.splitlines()]
    if len(requests) != len(rows):
        raise AssertionError('one response per request required')
    return rows


def blueprint(**kwargs):
    return dict(research(**kwargs), continuation='blueprint')


def four_way(**kwargs):
    return research(hole='QsJs', actions=FLATS+[[8, 'c'], [0, 'f'], [1, 'c']],
                    board='2s7sKd', seat=1, iterations=48, **kwargs)


class Experiments(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.home = Path(cls.temp.name)
        cls.model = cls.home / 'first.json'
        result = train(cls.model)
        result.check_returncode()
        cls.manifest = json.loads(result.stdout)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def test_retrain_and_swap(self):
        copy = self.home / 'copy.json'
        train(copy).check_returncode()
        self.assertEqual(copy.read_bytes(), self.model.read_bytes())
        self.assertNotEqual(train(copy).returncode, 0)
        self.assertEqual(copy.read_bytes(), self.model.read_bytes())
        newer = self.home / 'second.json'
        train(newer, seed=71002).check_returncode()
        q = blueprint()
        a, = batch(q, model=self.model)
        b, = batch(q, model=newer)
        self.assertEqual(a['refinement']['version'], self.manifest['checksum'])
        self.assertNotEqual(a['refinement']['version'], b['refinement']['version'])
        self.assertEqual(batch(q, model=self.model), [a])
        self.assertNotIn('refinement', batch(q)[0])

    def test_checkpoint_resume_and_sizing(self):
        def run(name, n, *options):
            return subprocess.run([TRAINER, '--deals', str(n), '--output', self.home/(name+'.json'),
                                   '--checkpoint', self.home/(name+'.bin'), *options],
                                  env=ENV, capture_output=True, text=True, timeout=60)

        params = ('--seed', '25', '--opponent-open-to', '18')
        run('begin', 4096, *params).check_returncode()
        first = self.home / 'begin.bin'
        stage = run('stage', 8192, '--resume', first)
        stage.check_returncode()
        manifest = json.loads(stage.stdout)
        self.assertEqual(manifest['previous_deals_per_panel'], 4096)
        self.assertEqual(manifest['added_deals_per_panel'], 4096)
        self.assertEqual((manifest['seed'], manifest['opponent_open_to']), (25, 18))
        direct = run('direct', 8192, *params)
        direct.check_returncode()
        for ext in ('.bin', '.json'):
            self.assertEqual((self.home/('direct'+ext)).read_bytes(),
                             (self.home/('stage'+ext)).read_bytes())

        # Standard open-to-18 is off the compact menu at UTG.
        hands = [a+'s'+b+'d' for a in '23456789TJQKA' for b in '23456789TJQKA']
        cases = [blueprint(actions=[[2, 'r18']], seat=3, hole=h) for h in hands]
        old = batch(*cases, model=self.model)
        trained = batch(*cases, model=self.home/'stage.json')
        self.assertTrue(all(x['refinement']['source'] == 'coarse' for x in old))
        self.assertTrue(any(x['refinement']['source'] == 'fine' for x in trained))

        broken = self.home / 'bad-checkpoint.bin'
        broken.write_bytes(first.read_bytes()[:-1])
        for n, opts in [(4096, ('--resume', first)), (4097, ('--resume', broken)),
                        (4097, ('--resume', first, '--seed', '26')),
                        (4097, ('--resume', first, '--opponent-open-to', '0')),
                        (4097, ('--resume', self.model)), (4097, ('--opponent-open-to', '11'))]:
            self.assertNotEqual(run('rejected', n, *opts).returncode, 0)
            self.assertFalse(list(self.home.glob('rejected.*')))

    def test_reject_configuration_errors(self):
        def reject(var, value):
            run = subprocess.run([ENGINE], env={**ENV, var: str(value)},
                                 input='', capture_output=True, text=True, timeout=5)
            self.assertNotEqual(run.returncode, 0)
            self.assertFalse(run.stdout)
        reject('WPK9_CONTINUATION', 'unknown')
        reject('WPK9_SEARCH_SCOPE', 'sometimes')
        corrupt = self.home / 'bad.json'
        reject('WPK9_PREFLOP_FILE', corrupt)
        for attr, value in [('seed', 42), ('checksum', '0'), ('format', 'v0'), ('panels', [])]:
            model = json.loads(self.model.read_text())
            model[attr] = value
            corrupt.write_text(json.dumps(model))
            reject('WPK9_PREFLOP_FILE', corrupt)
        model = json.loads(self.model.read_text())
        model['panels'][0]['rows'][0][3] = -1
        corrupt.write_text(json.dumps(model))
        reject('WPK9_PREFLOP_FILE', corrupt)

    def test_six_panels_and_169_classes(self):
        # Query the same 169 observations in all six simultaneous panels.
        ranks = '23456789TJQKA'
        hands = [a+'s'+b+('s' if a_index > b_index else 'd')
                 for a_index, a in enumerate(ranks) for b_index, b in enumerate(ranks)]
        cases = [blueprint(ante=ante, mode=mode, hole=hole)
                 for ante in (3, 6) for mode in MODES for hole in hands]
        rows = batch(*cases, model=self.model)
        legacy = batch(*cases)
        for panel in range(6):
            block = rows[169*panel:169*(panel+1)]
            self.assertEqual(len({r['refinement']['class'] for r in block}), 169)
            self.assertEqual(len({r['refinement']['key'] for r in block}), 169)
            self.assertEqual({r['panel'] for r in block}, {panel})
            self.assertTrue(any(r['refinement']['source'] == 'fine' for r in block))
        changed = 0
        for row, old in zip(rows, legacy):
            self.assertEqual(row['actions'], old['actions'])
            self.assertIn(row['action'], old['actions'])
            self.assertAlmostEqual(sum(row['prob']), 1)
            self.assertGreaterEqual(min(row['prob']), 0)
            fine = row['refinement']
            n = fine['visits']
            self.assertAlmostEqual(fine['weight'], .85*n/(n+32))
            if n == 0:
                self.assertEqual(row['prob'], old['prob'])
            elif row['prob'] != old['prob']:
                changed += 1
        self.assertGreater(changed, 100)

    def test_preflop_context_and_bounds(self):
        def facing_open(seat, amount):
            return blueprint(actions=[[i, 'r'+str(amount) if i == seat else 'f']
                                      for i in range(2, 8)], seat=8)
        cases = [facing_open(2, 15), facing_open(3, 15), facing_open(2, 18),
                 blueprint(stack=[120]*9), blueprint(stack=[300]*9), blueprint(),
                 blueprint(stack=[1200]*9)]
        rows = batch(*cases, model=self.model)
        keys = {r['refinement']['key'] for r in rows}
        self.assertEqual(len(keys), len(cases))
        self.assertNotIn(0, keys)
        rotated, = batch(blueprint(button=0, seat=3), model=self.model)
        self.assertEqual(rows[5]['refinement'], rotated['refinement'])
        # Jam boundary and fixed-fee cliff cannot inherit a nearby refined row.
        requests = [blueprint(stack=[36]*9), blueprint(stack=[40]+[600]*8),
                    dict(facing(23), continuation='blueprint', rounding='floor')]
        for r, base in zip(batch(*requests, model=self.model), batch(*requests)):
            self.assertFalse(r.pop('refinement')['weight'])
            self.assertEqual(r, base)
        self.assertNotIn('c', batch(requests[-1], model=self.model)[0]['actions'])
        prior = dict(blueprint(), continuation='prior')
        self.assertEqual(batch(prior), batch(prior, model=self.model, style='mixed'))

    def test_research_public_root_uses_fine_prior(self):
        q = public(research(iterations=169, mode='flop_only'))
        old, = batch(q)
        new, repeat = batch(q, q, model=self.model, style='normal')
        self.assertEqual(new, repeat)
        self.assertEqual(new['actions'], old['actions'])
        self.assertEqual(new['iterations'], 169)
        self.assertEqual(len(new['rows']), 169)
        self.assertTrue(any(row['prob'] != old['rows'][label]['prob']
                            for label, row in new['rows'].items()))
        self.assertNotIn('class', new['refinement'])
        self.assertNotIn('blueprint_action', new['experiment'])
        self.assertIn('error', batch(dict(q, hole='AcAh'), model=self.model)[0])

    def test_variants_independent_and_reproducible(self):
        q = public(four_way())
        old, = batch(q)
        baseline, = batch(q, style='normal')
        baseline.pop('experiment')
        self.assertEqual(old, baseline)
        variants = []
        for i, style in enumerate(('normal', 'fold', 'call', 'raise', 'mixed')):
            a, b = batch(q, q, style=style)
            self.assertEqual(a, b)
            self.assertEqual(a['actions'], old['actions'])
            self.assertEqual(a['iterations'], q['iterations'])
            audit = a['experiment']
            self.assertEqual(audit['continuation'], style)
            self.assertEqual([n > 0 for n in audit['rollout_actions']],
                             [i == j or i == 4 for j in range(4)])
            variants.append(a['rows'])
        for i, rows in enumerate(variants):
            self.assertNotIn(rows, variants[:i])
        # The fine preflop table has no role at a postflop root.
        combined, = batch(q, model=self.model, style='mixed')
        self.assertEqual(combined['rows'], variants[-1])

    def test_selective_and_fallback(self):
        skip = research()
        bench = four_way()
        multi = dict(last_call(12), continuation='research', rounding='floor')
        exact = dict(facing(22, True), continuation='research', rounding='floor')
        rows = batch(skip, bench, multi, exact, model=self.model, style='mixed', scope='selective')
        self.assertEqual([a['experiment']['trigger'] for a in rows],
                         ['skip_preflop', 'fee_cliff', 'multiway_all_in', 'river_enumeration'])
        self.assertFalse(rows[0]['experiment']['searched'])
        self.assertEqual(rows[0]['action'], batch(blueprint(), model=self.model)[0]['action'])
        r = rows[1]
        self.assertTrue(r['experiment']['texture']['flush_draw'])
        self.assertEqual(r['experiment']['previous_aggressor'], 2)
        self.assertEqual(r['experiment']['active'], 4)
        self.assertTrue(r['experiment']['searched'])
        self.assertFalse(r['experiment']['adopted'])
        self.assertEqual(r['fallback'], 'paired_multiway')
        self.assertLess(r['visits'], 32)
        self.assertLess(r['effective_visits'], 24)
        self.assertEqual(rows[2]['joint_call_delta'], -10)
        self.assertAlmostEqual(rows[3]['call_minus_fold'], 76)
        for r in rows[2:]:
            self.assertEqual(sum(r['experiment']['rollout_actions']), 0)
            self.assertTrue(r['experiment']['adopted'])
        for r in rows:
            self.assertEqual(r['experiment']['changed'], r['action'] != r['experiment']['blueprint_action'])
            self.assertIn(r['action'], r['actions'])

    def test_private_selection_matches_public_solve(self):
        q = dict(four_way(), iterations=2400, hole='JcTh', board='Js8s2d', seat=8)
        q['actions'] += [[1, 'x'], [2, 'r36'], [7, 'c']]
        decision, solved = batch(q, public(q), style='mixed', scope='selective')
        self.assertEqual(decision['experiment']['trigger'], 'large_pot')
        self.assertTrue(decision['experiment']['adopted'])
        self.assertGreaterEqual(decision['visits'], 32)
        self.assertGreaterEqual(decision['effective_visits'], 24)
        self.assertEqual(decision['prob'], solved['rows'][decision['class']]['prob'])
        self.assertEqual(decision['iterations'], q['iterations'])


if __name__ == '__main__':
    unittest.main()
