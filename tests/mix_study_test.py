"""Paired strategy evidence. No network, snapshot, or model needed."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import mix_study as ms
import mix_terminal as mt
import paired_cfr as pc
from defense_validation_test import adopted, river


def scores(pair):
    return dict(br_bb=pair,exploitability_pct=5*sum(pair))


def case(index):
    a=dict(adopted=True,status='ok',mix=1.,bound_chips=2.,guard_br_attacker_bb_after=5.)
    b=dict(a,mix=.5,bound_chips=.7,guard_br_attacker_bb_after=4.)
    return dict(id=str(index),pot_bb=10,model=scores([3,4]),trial=scores([2,3]),old=scores([2,3]),new=scores([3,1]),
                jam_responses=[dict(old=a,new=b)],mixed=1)


class TestStudy(unittest.TestCase):
    def test_real_match_drift(self):
        old=dict(adopted(),cfr_trace=[],cfr_fallbacks=0)
        new=dict(river(status='range_budget'),cfr_trace=[],cfr_fallbacks=0)
        self.assertEqual(pc.verify_hand(old,new,0,-1),(-100,-10000))
        with self.assertRaises(ValueError):
            pc.verify_hand(old,dict(new,cfr_fallbacks=1),0,-1)
        new['decisions'][0][4]=.31
        with self.assertRaises(ValueError):
            pc.verify_hand(old,new,0,-1)

    def test_seat_risk_and_overall(self):
        a,b=case(0),case(1)
        b['new']=scores([2,4])
        b['old']=scores([3,4])
        result=ms.summarize([a,b])
        self.assertEqual(result['vs_parent']['delta_pp']['mean'],0)
        self.assertEqual(result['vs_parent']['regressions'],['1'])
        self.assertEqual(result['vs_parent']['any_seat_worse'],2)
        self.assertEqual(result['vs_v12']['delta_pp']['mean'],-5)
        self.assertEqual(result['vs_v12']['regressions'],[])
        self.assertEqual(result['vs_v12']['any_seat_worse'],1)
        self.assertEqual(result['vs_model']['improved'],2)

    def test_reject_incomplete_or_unsafe(self):
        for field,value in [('mix',0.),('bound_chips',1.4),('guard_br_attacker_bb_after',6.),
                            ('adopted',False),('status','timeout')]:
            a=case(0)
            a['jam_responses'][0]['new'][field]=value
            with self.assertRaises(ValueError):
                ms.summarize([a])
        with self.assertRaises(ValueError):
            ms.summarize([case(0),case(0)])
        a=case(0)
        a['new']['exploitability_pct']+=2
        with self.assertRaises(ValueError):
            ms.summarize([a])

    def test_all_duplicate_deals(self):
        row=dict(seat=1,index=0,opponent='A',delta_chips=160.)
        result=mt.aggregate([row],4,['A','B'])
        self.assertEqual(result['by_opponent']['A']['mean'],20)
        self.assertEqual(result['equal_opponent']['mean'],10)
        opposite=dict(row,opponent='B',delta_chips=-160.)
        self.assertEqual(mt.aggregate([row,opposite],4,['A','B'])['equal_opponent']['t95'],[0.,0.])
        with self.assertRaises(ValueError):
            mt.aggregate([row,row],4,['A','B'])

    def test_mix_is_one_common_policy(self):
        self.assertAlmostEqual(mt.interpolate(.2,.8,.25),.35)
        self.assertEqual(mt.interpolate(.2,.8,1.),.8)
        for x in [float('nan'),-.1,0,1.01]:
            with self.assertRaises(ValueError):
                mt.interpolate(.2,.8,x)


if __name__=='__main__':
    unittest.main()
