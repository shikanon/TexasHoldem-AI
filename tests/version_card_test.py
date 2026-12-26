"""Naming, ancestry and protection of the existing first release."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import version_card as card


class Versions(unittest.TestCase):
    def test_initial_alias(self):
        self.assertEqual(card.number('hu100-v1'),(1,0,0))
        for invalid in ('hu100-v1.0.0','hu100-v1.000.2','hu100-v1-dev','../v1','hu100-v2'):
            with self.assertRaises(ValueError):
                card.number(invalid)

    def test_lineage(self):
        card.check_lineage('hu100-v1',None)
        card.check_lineage('hu100-v1.0.1','hu100-v1')
        for candidate,parent in [('hu100-v1','hu100-v1'),('hu100-v1.2.0','hu100-v1.3.0'),
                                 ('hu100-v1.2.0',None)]:
            with self.assertRaises(ValueError):
                card.check_lineage(candidate,parent)

    def test_archived_identity(self):
        folder=card.ROOT/'versions'/'hu100-v1'
        a=card.bench.read(folder/'release.json')
        inventory=card.bench.read(folder/'archive.json')
        self.assertEqual(a['inventory_sha256'],card.bench.digest(folder/'archive.json'))
        self.assertEqual(a['archive_sha256'],inventory['sha256'])
        self.assertEqual(a['engine_sha256'],inventory['files'][card.bench.ENGINE]['sha256'])
        self.assertEqual(a['model_sha256'],inventory['files'][card.bench.MODEL]['sha256'])
        self.assertEqual(a['upstream_before_compaction'],card.UPSTREAM)
        with self.assertRaises(ValueError):
            card.catalogue('hu100-v1','must not replace',None,'test')


if __name__=='__main__':
    unittest.main()
