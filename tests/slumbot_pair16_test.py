"""No-network checks of paired HU200 scheduling, interruption logging, and replay."""
import copy
from contextlib import redirect_stdout
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools'))
import slumbot_pair16 as pilot


class Client:
    def __init__(self, *args, **kwargs):
        self.stdin = io.StringIO()
        check = dict(actor=0, initial=20000, event=0, action='f', policy=[['f',1]],
                     source='river_v3', street=0, status='not_requested')
        self.stdout = io.StringIO((json.dumps(check)+'\n')*32)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def wait(self, timeout):
        return 0

    def poll(self):
        return 0


def sample():
    plan = pilot.design('111')
    plan['assets'] = {k:pilot.BASE for k in pilot.FILES}
    receipt = dict(hands=pilot.TOTAL, sessions=2*pilot.ROUNDS, interrupted_requests=0)
    rows = []
    for i in range(pilot.TOTAL):
        mode = plan['blocks'][i//pilot.HANDS]['mode']
        net = 50 if mode=='multi' else -50
        r = dict(mode=mode, index=i, session=i//pilot.HANDS+1, block=i//pilot.HANDS, hand_id=i+1, winnings=net,
                 session_num_hands=i%pilot.HANDS+1, session_total=net*(i%pilot.HANDS+1), baseline_winnings=net+5,
                 session_baseline_total=(net+5)*(i%pilot.HANDS+1), action='f', board=[], hole_cards=['Ah','2d'],
                 client_pos=int(net<0), decisions=[] if net>0 else [dict(event=0,action='f',street=0,ms=1,
                     policy=[['f',1]],source='river_v3',status='not_requested',multi_used=False,
                     approximate=False)])
        rows.append(r)
    return plan, receipt, rows


class TestPilot(unittest.TestCase):
    def test_units_and_order(self):
        plan, receipt, rows = sample()
        for row in rows:
            pilot.replay.replay(row)
        result = pilot.summarize(plan, receipt, rows, [])
        for field in ['winnings', 'baseline_winnings']:
            self.assertEqual(result['contrast'][field]['multi_minus_robust'], [100.]*pilot.ROUNDS)
            self.assertEqual(result['contrast'][field]['round_t95'], [100.,100.])
        self.assertEqual(result['by_mode']['multi']['net_bb'],pilot.TOTAL/4)
        self.assertEqual(result['by_mode']['multi']['baseline_winnings']['mean'],55)
        self.assertEqual(result['by_mode']['robust']['seats']['BB']['hands'],0)
        self.assertEqual(sum(b['mode']=='multi' for b in plan['blocks'][::2]),pilot.ROUNDS//2)
        for row in rows:
            row.pop('baseline_winnings')
            row.pop('session_baseline_total')
        self.assertNotIn('baseline_winnings',pilot.summarize(plan,receipt,rows,[])['contrast'])

    def test_change_detection(self):
        plan, receipt, rows = sample()
        for key in ['session_total','session_baseline_total','block','mode','session','hand_id']:
            broken = copy.deepcopy(rows)
            broken[0][key] = -1
            with self.assertRaises(ValueError):
                pilot.summarize(plan,receipt,broken,[])
        plan['blocks'].reverse()
        plan['blocks'][0]['seed']='0'
        with self.assertRaises(ValueError):
            pilot.summarize(plan,receipt,rows,[])

    def test_serial_http_interrupt(self):
        class Session:
            def __init__(self,*args,**kwargs):
                self.count = 0
                self.prev = ''
            def close(self):
                pass
        interrupted = []
        def dealer(conn, route, token, incr):
            self.assertEqual(token,conn.prev)
            conn.prev += 'SECRET'
            record = dict(token=conn.prev,client_pos=1,hole_cards=['Ac','2d'],board=[],action='')
            if route=='new_hand':
                self.assertIsNone(incr)
                return record
            self.assertEqual(incr,'f')
            if not interrupted and conn.count==2:
                interrupted.append(1)
                raise TimeoutError('SECRET')
            conn.count+=1
            return dict(record,action='f', winnings=-50, session_num_hands=conn.count,
                        session_total=-50*conn.count, baseline_winnings=0, session_baseline_total=0)
        with tempfile.TemporaryDirectory() as t, patch.object(pilot, 'FILES', [pilot.OPPONENT]), \
                patch.object(pilot, 'ROOT', Path(t)), patch.object(pilot.subprocess,'Popen',Client), \
                patch.object(pilot.http.client,'HTTPSConnection',Session), patch.object(pilot,'post',dealer), \
                patch.object(pilot.time,'sleep'), patch.object(pilot.select,'select',return_value=([1],[],[])), \
                redirect_stdout(io.StringIO()):
            model = Path(t)/pilot.OPPONENT
            model.parent.mkdir(parents=True)
            model.write_bytes(b'mock')
            folder = Path(t)/'study'
            with patch.object(pilot,'BASE',pilot.digest(model)):
                pilot.prepare(folder)
                pilot.run(folder)
                result = pilot.verify(folder)
                self.assertTrue(result['settlement']['verified'])
                self.assertEqual(result['receipt']['sessions'],2*pilot.ROUNDS+1)
                self.assertEqual(result['interruptions'][0]['after'],2)
                self.assertEqual(result['interruptions'][0]['actions'],1)
                for path in folder.iterdir():
                    self.assertNotIn('SECRET',path.read_text())
                with (folder/'hands.jsonl').open('a') as stream:
                    stream.write('\n')
                with self.assertRaises(ValueError):
                    pilot.verify(folder)


if __name__=='__main__':
    unittest.main()
