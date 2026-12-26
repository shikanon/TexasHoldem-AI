"""Offline fixture tests. The fake engine is never executed."""
import json
from pathlib import Path
import stat
import sys
import tempfile
import unittest
import warnings
from zipfile import ZipFile, ZipInfo

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import version_archive as va


class OfflineArchive(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.zip=self.root/'fixture.zip'
        self.dest=self.root/'restored'
        self.inputs={}
        for key in [va.MODEL,va.BASE,va.ORT,va.ENGINE,*va.LICENSES,'tools/evaluate.py']:
            path=self.root/'src'/key
            path.parent.mkdir(parents=True,exist_ok=True)
            path.write_bytes(('weights' if key in (va.MODEL,va.BASE) else key).encode())
            self.inputs[key]=path
        meta=dict(name='fixture', mode='base',rules='HU100-50-100-0-0-v1',
                  files={k:va.fingerprint(self.inputs[k]) for k in [va.MODEL,va.BASE,va.ORT,va.ENGINE]})
        self.inputs['version.json']=self.root/'src/version.json'
        self.inputs['version.json'].write_text(json.dumps(meta))
        self.record=va.write_zip(self.zip,self.inputs,meta)

    def foreign(self,name,mode=stat.S_IFREG):
        with ZipFile(self.zip,'a') as z:
            info=ZipInfo(name)
            info.external_attr=(mode|0o644)<<16
            z.writestr(info,b'outside')
        self.record['sha256']=va.fingerprint(self.zip)
        self.record['bytes']=self.zip.stat().st_size
        self.record['files'][name]=dict(bytes=7,sha256=va.sha256(b'outside').hexdigest())

    def test_restore_copies_and_tools_are_independent(self):
        self.inputs['tools/evaluate.py'].write_text('drift')
        va.read_bundle(self.zip,self.record,self.dest)
        self.assertEqual((self.dest/'tools/evaluate.py').read_text(),'tools/evaluate.py')
        self.assertEqual((self.dest/va.ORT).read_bytes(),(self.dest/va.LINKER).read_bytes())
        self.assertFalse((self.dest/va.MODEL).samefile(self.dest/va.BASE))
        self.assertTrue((self.dest/va.ENGINE).stat().st_mode&0o100)
        self.assertFalse(any(p.is_symlink() for p in self.dest.rglob('*')))

    def test_refuses_overwrite(self):
        self.dest.mkdir()
        (self.dest/'prior').write_text('safe')
        with self.assertRaises(FileExistsError):
            va.read_bundle(self.zip,self.record,self.dest)
        self.assertEqual((self.dest/'prior').read_text(),'safe')
        with self.assertRaises(FileExistsError):
            va.write_zip(self.zip,{},{})

    def test_changed_archive_or_record(self):
        self.record['files'][va.ENGINE]['sha256']='0'*64
        with self.assertRaisesRegex(ValueError,'member SHA-256'):
            va.read_bundle(self.zip,self.record,self.dest)
        with self.zip.open('ab') as f:
            f.write(b'extra')
        with self.assertRaisesRegex(ValueError,'archive size'):
            va.read_bundle(self.zip,self.record,self.dest)
        self.assertFalse(self.dest.exists())

    def test_traversal_in_zip(self):
        self.foreign('../outside')
        with self.assertRaises(ValueError):
            va.read_bundle(self.zip,self.record,self.dest)
        self.assertFalse((self.root/'outside').exists())
        for item in ['.git/config','a//b','tmp/./a','/root','a/../b','C:/windows',r'a\..\b','x\x00']:
            with self.assertRaises(ValueError):
                va.member(item)
        for item in ['../a','a/b','..','', '.git','a\\b']:
            with self.assertRaises(ValueError):
                va.destinations(item)

    def test_zip_links_are_rejected(self):
        self.foreign('link',stat.S_IFLNK)
        with self.assertRaisesRegex(ValueError,'non-file'):
            va.read_bundle(self.zip,self.record,self.dest)
        self.assertFalse(self.dest.exists())

    def test_alias_cannot_escape(self):
        self.record['files'][va.BASE]['copy']='../../outside'
        with self.assertRaisesRegex(ValueError,'deduplication'):
            va.read_bundle(self.zip,self.record,self.dest)
        self.assertFalse(self.dest.exists())

    def test_case_collisions(self):
        self.foreign('build/HU')
        with self.assertRaisesRegex(ValueError,'collision'):
            va.read_bundle(self.zip,self.record)

    def test_duplicate_names(self):
        with warnings.catch_warnings():
            warnings.simplefilter('ignore',UserWarning)
            self.foreign(va.ENGINE)
        with self.assertRaisesRegex(ValueError,'duplicate'):
            va.read_bundle(self.zip,self.record)

    def test_input_symlink_is_rejected(self):
        (self.root/'src/link').symlink_to(self.inputs[va.MODEL])
        with self.assertRaisesRegex(ValueError,'regular source'):
            va.safe_file(self.root/'src','link')


if __name__=='__main__':
    unittest.main()
