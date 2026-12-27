"""History protocol and fixture oracles, without rebuilding prior versions."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'tools'))
import wepoker9_history as h


class History(unittest.TestCase):
    def test_contracts(self):
        cases = list(h.cases())
        self.assertEqual(len(cases), 108)
        self.assertEqual(len({name for name, _, _ in cases}), len(cases))
        self.assertEqual(sum(q['op']=='settle' for _,q,_ in cases),48)
        # Batch only terminal calls, so this test remains cheap.
        replay = [(q,x) for _,q,x in cases if q['op']=='settle' or 'call_minus_fold' in x]
        payload = ''.join(json.dumps(dict(q,continuation='multiway') if q['op']=='decide' else q)+'\n'
                          for q,_ in replay)
        outputs = subprocess.check_output([h.ROOT/'build/wepoker9'],input=payload,text=True,timeout=10)
        lines = outputs.splitlines()
        self.assertEqual(len(lines),len(replay))
        for (q,x),line in zip(replay,lines):
            r = json.loads(line)
            self.assertEqual(h.inspect(q,r,x,'candidate'),[])
            self.assertIn('pot',h.inspect(q,dict(r,pot=r['pot']+1),x,'candidate'))
            k = 'fee' if q['op']=='settle' else 'call'
            self.assertIn(k,h.inspect(q,dict(r,**{k:r[k]+1}),x,'candidate'))

    def test_regressions(self):
        q = dict(op='decide')
        e = dict(actor=2,call=6,pot=36,raise_to=[12,597])
        r = dict(e, action='c',actions=['f','c','r12'],prob=[.1,.8,.1])
        self.assertEqual(h.inspect(q,r,e,'candidate'),[])
        for change in (dict(action='x'),dict(action='r598'),dict(actions=['x','c']),
                       dict(actions=['f','c','r11']),dict(actions=['f','c','r598']),
                       dict(raise_to=[13,597]),dict(actor=3),dict(prob=[.1,.8,.2]),
                       dict(prob=[.5,0,.5]),dict(fallback='insufficient_budget')):
            self.assertTrue(h.inspect(q,{**r,**change},e,'candidate'))
        a = dict(action='f',distribution={'c':.2,'f':.8})
        b = dict(action='r18',distribution={'r18':.6,'f':.4})
        flags,tv = h.difference(a,b)
        self.assertEqual(flags,['action_change','policy_shift'])
        self.assertAlmostEqual(tv,.6)
        self.assertEqual(h.difference(a,dict(b,fallback='paired_multiway',limited=True))[:1],
                         (['action_change','new_limit','new_fallback','policy_shift'],))
        self.assertEqual(h.difference({'ledger':'a'},{'ledger':'b'}),(['ledger_change'],None))

    def test_no_overwrite_or_retarget(self):
        with tempfile.TemporaryDirectory() as tmp:
            dest = Path(tmp)
            with self.assertRaises(FileExistsError):
                h.freeze(dest)
            manifest = dest/'manifest.json'
            metadata = dict(schema=h.SCHEMA,engines={k:dict(binary='../wepoker9',commit=c,continuation=v)
                for k,(c,v) in h.VERSIONS.items()})
            h.write_new(manifest,metadata)
            with self.assertRaises(FileExistsError):
                h.write_new(manifest,{})
            with self.assertRaisesRegex(ValueError,'identity'):
                h.load_manifest(manifest)
            self.assertEqual(json.loads(manifest.read_text()),metadata)


if __name__=='__main__':
    unittest.main()
