"""Verify paired comparisons, interruptions and change detection without any weights."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import expanded_study as study


def row(i):
    def score(value):
        return dict(br_bb=[value,value],self_play_bb=[0.,0.],exploitability_pct=10*value)
    return dict(id='sample-'+str(i),public=dict(button=0,board='2s4h6c8dTc',
                actions=['c','x','x','x','x','x']),pot_bb=10,public_decisions=5,
                counts=dict(scheduled=4,adopted=4,fallback=0,extended=2,extension_solves=1,
                            unreachable=1,statuses=dict(ok=4)),
                exceptions=[],root_tv=.25,old=score(1.),static=score(.5),
                model=score(2.),new=score((1+i%2)*.1))


class Panel(unittest.TestCase):
    def test_contrasts(self):
        rows=[row(i) for i in range(study.COUNT)]
        result=study.summary(rows)
        for key,delta in [('old',-8.5),('static',-3.5),('model',-18.5)]:
            pair=result['vs_'+key]['delta_pp']
            self.assertAlmostEqual(pair['mean'],delta)
            self.assertLess(pair['simultaneous95'][0],pair['t95'][0])
            self.assertGreater(pair['simultaneous95'][1],pair['t95'][1])
        with self.assertRaises(ValueError):
            study.summary(rows[:-1]+rows[:1])

    def test_opening_risk(self):
        r=row(0)
        fixture=dict(r['public'],id=r['id'],native_reach=True)
        r['opening']=dict(frequency=.1,old_bb_per_root=1,new_bb_per_root=.9,
                          bound_pct=.009,stress_pct=.095,mix=.8,gap_pct=.105)
        study.validate(r,fixture)
        for field,value in [('frequency',-1),('mix',1.1),('bound_pct',.011),
                            ('stress_pct',.101),('stress_pct',.004),('new_bb_per_root',21)]:
            invalid=dict(r,opening=dict(r['opening'],**{field:value}))
            with self.assertRaises(ValueError):
                study.validate(invalid,fixture)

    def test_resume(self):
        selected=[dict(row(i)['public'],id=row(i)['id'],native_reach=True)
                  for i in range(study.COUNT)]
        calls=[]
        def pilot(folder,plan):
            path=folder/'river.jsonl'
            if not path.exists():
                path.write_text('development test')
            study.seal(folder,'selection.json',dict(log_sha256=study.sc.digest(path)))
            return selected,400
        def fake(command):
            inputs=study.sc.read(command[-1])
            calls.append(inputs[0]['id'])
            if len(calls)==3:
                raise RuntimeError('simulated interruption')
            return json.dumps(dict(self_test=True,suite=study.SUITE,
                                   cases=[row(int(q['id'].split('-')[1])) for q in inputs]))
        asset=str(Path(__file__).resolve())
        plan=dict(versions=dict(new=study.CANDIDATE),assets={asset:study.sc.digest(Path(asset))})
        with tempfile.TemporaryDirectory() as tmp, patch.object(study,'AUDIT',asset), \
             patch.object(study,'design',return_value=plan), \
             patch.object(study,'cohort',pilot),patch.object(study.subprocess,'check_output',fake), \
             contextlib.redirect_stdout(io.StringIO()):
            folder=Path(tmp)/'panel'
            with self.assertRaisesRegex(RuntimeError,'interruption'):
                study.run(folder,study.CANDIDATE,False)
            first=study.run(folder,study.CANDIDATE,True)
            self.assertEqual(first,study.run(folder,study.CANDIDATE,True))
            self.assertEqual(len(calls),study.COUNT//study.CHUNK+1)
            self.assertEqual(calls[2],calls[3])
            (folder/'audit-06.json').write_text('changed')
            with self.assertRaises(ValueError):
                study.run(folder,study.CANDIDATE,True)


if __name__=='__main__':
    unittest.main()
