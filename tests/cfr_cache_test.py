"""Optional tests using the tagged public code plus NumPy, no weights needed."""
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"))
import cfr_cache as cache
cache.sources()
from src.blueprint import compact_policy as compact, policy_cache


class Slices(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)
        mapping=patch.object(cache,'CACHE',self.path/'combined')
        mapping.start()
        self.addCleanup(mapping.stop)
        self.model=dict(sha256='a'*64,schema='unit-test',entries=4)
        self.ids=['1'*64,'2'*64]
        self.rows=[
            ('01'+'00'*15,['check','allin'],[0.125,0.875],200,False),
            ('03'*16,['fold','call','half'],[1/3,1/3,1/3],0,True),
            ('04'*16,['fold','call','half'],[0.2,0.7,0.1],19,False),
            ('ff'*16,['check','allin'],[1e-80,1.],0,False),
        ]
        for j, identifier in enumerate(self.ids):
            rows=compact.CompactBuilder()
            for record in self.rows[j*2:j*2+2]:
                rows.add(*record)
            policy_cache.save(self.path,identifier,self.model['schema'],rows.build_sorted())

    def test_join_remaps_menu_ids_without_changing_probability_bits(self):
        report=cache.merge(self.model,self.path,self.ids)
        self.assertEqual(report['entries'],len(self.rows))
        table, flags, counts = policy_cache.load(cache.CACHE,self.model['sha256'],self.model['schema'])
        for key,menu,values,count,flag in self.rows:
            self.assertEqual(table[key],(tuple(menu),tuple(values)))
            self.assertEqual(flags.__contains__(key),flag)
            self.assertEqual(counts[key],count)
        manifest=cache.cache_path(self.model)/'manifest.json'
        self.assertEqual(cache.digest(manifest),report['cache_manifest_sha256'])
        with patch.dict(os.environ,{cache.PIN:'0'*64}),patch.object(cache,'sources',return_value=self.model):
            with self.assertRaisesRegex(ValueError,'manifest'):
                cache.load_release(lambda bundle: None)

    def test_out_of_order(self):
        with self.assertRaisesRegex(ValueError,'unordered'):
            cache.merge(self.model,self.path,self.ids[::-1])

    def test_missing_segment(self):
        with self.assertRaisesRegex(ValueError,'entry count'):
            cache.merge(self.model,self.path,self.ids[:1])


if __name__=='__main__':
    unittest.main()
