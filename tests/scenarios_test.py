"""The permanent HU100 reference must not leak into other rules or table sizes."""
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import scenarios as sc
import version_card as card

RULES = 'HU100-50-100-0-0-v1'
CANDIDATE = 'hu100-v1.1.0'


class ScenarioTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)/'versions'
        (self.root/sc.FIRST).mkdir(parents=True)
        for name in ('scenarios.json', 'hu100-v1/release.json', 'hu100-v1/archive.json'):
            shutil.copyfile(sc.VERSIONS/name, self.root/name)

    def register_fixture(self):
        # Only the catalogue and inventory are needed for an offline query.
        folder = self.root/CANDIDATE
        folder.mkdir()
        archive = sc.read(self.root/sc.FIRST/'archive.json')
        archive['name'] = CANDIDATE
        archive['sha256'] = '1'*64
        (folder/'archive.json').write_text(json.dumps(archive))
        spec = sc.read(self.root/sc.FIRST/'release.json')
        spec.update(id=CANDIDATE, version='1.1.0', parent=sc.FIRST, players=2,
                    scenario='hu100', archive_sha256=archive['sha256'],
                    inventory_sha256=sc.bench.digest(folder/'archive.json'))
        (folder/'release.json').write_text(json.dumps(spec))
        return spec

    def test_permanent_identity(self):
        rows = sc.profiles(self.root)
        self.assertEqual(rows['hu100']['baseline_release_sha256'],
                         '4127bad2a81a7c12e5b2b515d59011d08731e2a86b97b9608c153f57ce799d3b')
        self.assertEqual(rows['6max']['status'], 'planned')
        self.assertIsNone(rows['6max']['rules'])
        result = sc.resolve(2, RULES, root=self.root)
        self.assertEqual((result['id'], result['mode']), ('hu100-v1', 'base'))
        self.assertEqual(result['model_sha256'], sc.bench.BASE)

    def test_no_nearest_match(self):
        for seats, rules in [(2, None), (2, ''), (2, 'HU200-50-100-0-0-v1'),
                             (2, 'HU100-50-100-1-0-v1'), (2, 'HU100-50-100-0-1-v1'),
                             (3, RULES), (6, RULES), (9, RULES), (6, None), ('2', RULES)]:
            with self.subTest(players=seats, rules=rules), self.assertRaises(ValueError):
                sc.resolve(seats, rules, sc.FIRST, self.root)
        for tag in ['6max-v1.0.0', 'hu200-v1.1.0', '', CANDIDATE]:
            with self.assertRaises(ValueError):
                sc.resolve(2, RULES, tag, self.root)

    def test_named_candidate_does_not_change_default(self):
        self.register_fixture()
        self.assertEqual(sc.check(self.root)['versions'], [sc.FIRST, CANDIDATE])
        self.assertEqual(sc.resolve(2, RULES, CANDIDATE, self.root)['id'], CANDIDATE)
        self.assertEqual(sc.resolve(2, RULES, root=self.root)['id'], sc.FIRST)

    def test_reject_tampered_metadata(self):
        spec = self.register_fixture()
        for change in (dict(parent='6max-v1.0.0'), dict(parent=CANDIDATE),
                       dict(parent=None), dict(version='1.1.1'), dict(scenario='6max'),
                       dict(players=6), dict(rules='HU200-50-100-0-0-v1'),
                       dict(engine_sha256='0'*64), dict(archive_sha256='2'*64)):
            with self.subTest(change=change), self.assertRaises(ValueError):
                (self.root/CANDIDATE/'release.json').write_text(json.dumps(dict(spec, **change)))
                sc.check(self.root)

    def test_pin_first_release_and_inventory(self):
        for name in ('release.json', 'archive.json'):
            path = self.root/sc.FIRST/name
            original = path.read_bytes()
            path.write_bytes(original+b' ')
            with self.assertRaises(ValueError):
                sc.check(self.root)
            path.write_bytes(original)

    def test_only_enabled_protocol(self):
        path = self.root/'scenarios.json'
        doc = sc.read(path)
        for series, field, value in [('hu100','stack_bb',200), ('hu100','players',6),
                                     ('hu100','reset_each_hand',1), ('hu100','permanent_baseline',CANDIDATE),
                                     ('6max','status','active'), ('6max','rules',RULES)]:
            row = doc['scenarios'][series]
            old, row[field] = row[field], value
            path.write_text(json.dumps(doc))
            with self.assertRaises(ValueError):
                sc.check(self.root)
            row[field] = old

    def test_preflight_precedes_build(self):
        for tag, parent, opts in (
            (CANDIDATE, sc.FIRST, ['--players','6','--rules',RULES]),
            (CANDIDATE, sc.FIRST, ['--scenario','6max']),
            (CANDIDATE, sc.FIRST, ['--players','2']),
            (CANDIDATE, sc.FIRST, ['--rules','hu200','--players','2']),
            ('6max-v1.0.0', sc.FIRST, []),
            (CANDIDATE, '6max-v1.0.0', []),
        ):
            argv = ['version_card.py', tag, '--parent', parent, '--title', 'fixture',
                    '--notes', __file__, '--mode', 'base', *opts]
            with patch.object(sys, 'argv', argv), patch.object(card.bench,'freeze') as build:
                with self.assertRaises(ValueError):
                    card.main()
                build.assert_not_called()
        card.check_lineage(CANDIDATE, sc.FIRST, 'hu100', 2, RULES)

    def test_existing_archive_guard(self):
        for kwargs in (dict(players=6), dict(scenario='6max'), dict(stack_bb=200),
                       dict(rules='unknown'), dict(ante=1), dict(rake_bps=1)):
            with self.assertRaises(ValueError):
                sc.check_rules(dict(sc.HU100, **kwargs))


if __name__ == '__main__':
    unittest.main()
