import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
import defense_offline as offline


class Offline(unittest.TestCase):
    def test_duplicate_deal_inference(self):
        # +/- 1 BB in two orientations cancel, not two independent observations.
        rows=[dict(index=1,seat=0,opponent='a',delta_chips=100,status='ok'),
              dict(index=1,seat=1,opponent='a',delta_chips=-100,status='ok'),
              dict(index=2,seat=0,opponent='b',delta_chips=120,status='ok')]
        out=offline.summarize(rows,3,['a','b'])
        self.assertEqual(out['paired']['mean'],10)
        self.assertEqual(out['opponents']['a']['mean'],0)
        self.assertEqual(out['opponents']['b']['mean'],20)
        self.assertEqual(out['statuses'],{'ok':3})
        with self.assertRaises(ValueError):
            offline.summarize(rows+rows,3,['a','b'])

    def test_policy_and_information_boundary(self):
        q=dict(button=0,hand='AcJd',board='AhJh4sTh2c',
               actions='r250,r1125,c,r1125,c,x,x,r3375,r7750'.split(','))
        def ask(item):
            return subprocess.run(['build/defense_offline','.local/models/river-compact.onnx'],
                                  cwd=ROOT,input=json.dumps(item)+'\n',text=True,
                                  capture_output=True,timeout=60)
        r=ask(q)
        self.assertEqual(r.returncode,0,r.stderr)
        a=json.loads(r.stdout)
        self.assertEqual(a['status'],'ok')
        self.assertAlmostEqual(a['range_fold'],.2203245147,places=6)
        self.assertAlmostEqual(a['after'],1.0,places=6)
        self.assertNotEqual(ask(dict(q,opponent='AcAs')).returncode,0)
        self.assertNotEqual(ask(dict(q,actions=q['actions'][:-1])).returncode,0)


if __name__=='__main__':
    unittest.main()
