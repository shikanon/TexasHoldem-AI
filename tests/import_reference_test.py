"""Offline reference import tests. All destinations live in temporary checkouts."""
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'tools'))
import import_reference as importer
import scorecard as bench
import version_archive as archive

TAG, PORTABLE = importer.TAG, importer.PORTABLE


class ReferenceImport(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.work = Path(tmp.name).resolve()
        self.root = self.work/'checkout'
        self.folder = self.root/'versions'/TAG
        self.folder.mkdir(parents=True)
        (self.root/'tools').mkdir()
        self.versions = self.root/'.local/bench/versions'
        self.dest = self.versions/TAG
        self.runtime = self.root/bench.ORT
        self.portable = self.work/PORTABLE
        self.payload = self.work/(TAG+'.zip')
        inputs = {}
        for key in (*importer.SNAPSHOT_FILES, *archive.LICENSES, 'tools/never_import.py'):
            inputs[key] = self.work/'inputs'/key
            inputs[key].parent.mkdir(parents=True, exist_ok=True)
            inputs[key].write_bytes(b'weights' if key in (bench.MODEL, bench.OPPONENT) else key.encode())
        self.meta = dict(name=TAG, mode='base', rules=bench.RULES, schema=bench.SCHEMA,
                         files={key:bench.digest(inputs[key]) for key in importer.SNAPSHOT_FILES[1:]})
        inputs['version.json'].write_text(json.dumps(self.meta))
        record = archive.write_zip(self.payload, inputs, self.meta)
        record['rebuild_verified'] = True
        inventory = self.folder/'archive.json'
        inventory.write_text(json.dumps(record))
        spec = dict(id=TAG, version='1.0.0', parent=None, mode='base', rules=bench.RULES,
                    archive_sha256=record['sha256'], inventory_sha256=bench.digest(inventory),
                    engine_sha256=self.meta['files'][bench.ENGINE],
                    model_sha256=self.meta['files'][bench.MODEL])
        release = self.folder/'release.json'
        release.write_text(json.dumps(spec))
        doc = bench.read(ROOT/'versions/scenarios.json')
        doc['scenarios']['hu100']['baseline_release_sha256'] = bench.digest(release)
        (self.root/'versions/scenarios.json').write_text(json.dumps(doc))
        self.package()
        override = patch.multiple(bench, ROOT=self.root, VERSIONS=self.versions, BASE=spec['model_sha256'])
        override.start()
        self.addCleanup(override.stop)

    def package(self, wrong_metadata=False):
        with ZipFile(self.portable, 'w') as bundle:
            bundle.write(self.payload, 'payload/'+self.payload.name)
            for name in ('release.json', 'archive.json'):
                path = self.folder/name
                if wrong_metadata and name == 'release.json':
                    path = self.work/name
                    path.write_bytes(b'0'*(self.folder/name).stat().st_size)
                bundle.write(path, f'versions/{TAG}/{name}')
            bundle.writestr('tools/version_archive.py', 'raise AssertionError("do not execute")')
        (self.folder/(PORTABLE+'.sha256')).write_text(bench.digest(self.portable)+'  '+PORTABLE+'\n')

    def test_only_snapshot_files_and_live_tools(self):
        self.assertEqual(importer.import_reference(self.portable), self.meta)
        self.assertEqual(bench.version(TAG), self.meta)
        files = {str(p.relative_to(self.dest)) for p in self.dest.rglob('*') if p.is_file()}
        self.assertEqual(files, set(importer.SNAPSHOT_FILES))
        self.assertTrue((self.dest/'tools').is_symlink())
        self.assertEqual((self.dest/'tools').resolve(), self.root/'tools')
        self.assertTrue((self.dest/bench.ENGINE).stat().st_mode & 0o100)
        self.assertFalse((self.dest/bench.MODEL).samefile(self.dest/bench.OPPONENT))
        self.assertFalse(self.runtime.samefile(self.dest/bench.ORT))
        with self.assertRaises(FileExistsError):
            importer.import_reference(self.portable)
        self.assertEqual(bench.version(TAG), self.meta)

    def test_existing_empty_destination_is_not_reused(self):
        self.dest.mkdir(parents=True)
        with self.assertRaises(FileExistsError):
            importer.import_reference(self.portable)
        self.assertEqual(list(self.dest.iterdir()), [])

    def test_refuse_linked_parent(self):
        other = self.work/'other'
        other.mkdir()
        (self.root/'.local').symlink_to(other, target_is_directory=True)
        with self.assertRaises(ValueError):
            importer.import_reference(self.portable)
        self.assertEqual(list(other.iterdir()), [])

    def test_existing_runtime(self):
        self.runtime.parent.mkdir(parents=True)
        self.runtime.write_bytes(b'other')
        with self.assertRaisesRegex(ValueError, 'Runtime'):
            importer.import_reference(self.portable)
        self.assertFalse(self.dest.exists())
        self.assertEqual(self.runtime.read_bytes(), b'other')
        self.runtime.write_bytes(bench.ORT.encode())
        before = self.runtime.stat()
        importer.import_reference(self.portable)
        self.assertEqual(self.runtime.stat().st_ino, before.st_ino)
        self.assertEqual(self.runtime.stat().st_mtime_ns, before.st_mtime_ns)

    def test_verify_both_layers_and_catalogue(self):
        with self.portable.open('ab') as f:
            f.write(b'corrupt')
        with self.assertRaisesRegex(ValueError, 'portable SHA-256'):
            importer.import_reference(self.portable)
        self.package(wrong_metadata=True)
        with self.assertRaisesRegex(ValueError, 'metadata mismatch'):
            importer.import_reference(self.portable)
        data = self.payload.read_bytes()
        self.payload.write_bytes(b'X'+data[1:])
        self.package()
        with self.assertRaisesRegex(ValueError, 'archive size or SHA-256'):
            importer.import_reference(self.portable)
        with (self.folder/'release.json').open('ab') as f:
            f.write(b' ')
        with self.assertRaisesRegex(ValueError, 'permanent HU100'):
            importer.import_reference(self.portable)
        self.assertFalse(self.dest.exists())
        self.assertFalse(self.runtime.exists())

    def test_failed_postcheck_rolls_back_only_new_files(self):
        with patch.object(bench, 'version', side_effect=ValueError('simulated error')):
            with self.assertRaisesRegex(ValueError, 'simulated error'):
                importer.import_reference(self.portable)
            self.assertFalse(self.dest.exists())
            self.assertFalse(self.runtime.exists())
            self.runtime.write_bytes(bench.ORT.encode())
            with self.assertRaisesRegex(ValueError, 'simulated error'):
                importer.import_reference(self.portable)
            self.assertFalse(self.dest.exists())
            self.assertEqual(self.runtime.read_bytes(), bench.ORT.encode())


class RealPortable(unittest.TestCase):
    def test_isolated_cli(self):
        portable = ROOT/'.local/releases'/TAG/PORTABLE
        if not portable.is_file():
            self.skipTest('optional local portable ZIP not present')
        with tempfile.TemporaryDirectory() as tmp:
            checkout = Path(tmp).resolve()
            (checkout/'tools').mkdir()
            (checkout/'versions'/TAG).mkdir(parents=True)
            for name in ('import_reference', 'scenarios', 'scorecard', 'version_archive', 'league', 'evaluate'):
                shutil.copyfile(ROOT/'tools'/(name+'.py'), checkout/'tools'/(name+'.py'))
            for key in ('scenarios.json', TAG+'/release.json', TAG+'/archive.json', TAG+'/'+PORTABLE+'.sha256'):
                shutil.copyfile(ROOT/'versions'/key, checkout/'versions'/key)
            cmd = [sys.executable, '-B', 'tools/import_reference.py', str(portable)]
            receipt = json.loads(subprocess.check_output(cmd, cwd=checkout))
            self.assertTrue(receipt['verified'])
            self.assertEqual(Path(receipt['path']), checkout/'.local/bench/versions'/TAG)
            code = ('import scorecard, json; print(json.dumps(scorecard.version("hu100-v1")))')
            meta = json.loads(subprocess.check_output([sys.executable, '-B', '-c', code], cwd=checkout/'tools'))
            spec = bench.read(checkout/'versions'/TAG/'release.json')
            self.assertEqual(meta['files'][bench.ENGINE], spec['engine_sha256'])
            self.assertEqual(meta['files'][bench.MODEL], spec['model_sha256'])
            self.assertFalse((checkout/'build').exists())


if __name__ == '__main__':
    unittest.main()
