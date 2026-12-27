"""Black-box net settlement checks. All evidence is synthetic and terminal."""
import json
from pathlib import Path
import subprocess
import unittest

ENGINE = Path(__file__).resolve().parents[1] / 'build/wepoker9'
BOARD = 'As4d6h7s2d'
LATE = [[i, 'f'] for i in range(2, 8)]
MODES = ('flop_only', 'every_hand', 'fixed100')


def cards(bb='KdKc', btn='QcQh', utg=None):
    return [None, bb, utg, None, None, None, None, None, btn]


def hand(ante=3, **overrides):
    q = dict(op='settle', profile='wpk9-each-1sb' if ante == 3 else 'wpk9-each-1bb',
             button=8, sb=3, bb=6, stack=[600]*9, mode='fixed100',
             rounding='nearest', allocation='proportional', board='', show=[None]*9,
             actions=LATE + [[8, 'r18'], [0, 'f'], [1, 'f']])
    return dict(q, **overrides)


def river(ante, size, short=False):
    # Short UTG opens all-in when present. Only BB and BTN act postflop.
    stack = [600]*9
    pre = LATE + [[8, 'r12']]
    if short:
        stack[2] = 12 + ante
        pre = [[2, 'r12']] + LATE[1:] + [[8, 'c']]
    actions = pre + [[0, 'f'], [1, 'c']] + [[1, 'x'], [8, 'x']]*2
    actions += [[1, 'x'], [8, 'r'+str(size)], [1, 'c']]
    return hand(ante, stack=stack, actions=actions, board=BOARD,
                show=cards(utg='AhAd' if short else None))


def batch(*requests):
    payload = ''.join((q if isinstance(q, str) else json.dumps(q)) + '\n' for q in requests)
    result = subprocess.check_output([str(ENGINE)], text=True, input=payload, timeout=10)
    rows = [json.loads(line) for line in result.splitlines()]
    if len(rows) != len(requests):
        raise AssertionError('expected one response per line')
    return rows


class Settlement(unittest.TestCase):
    def checked(self, *requests):
        rows = batch(*requests)
        for q, h in zip(requests, rows):
            self.assertNotIn('error', h)
            self.assertEqual(sum(h['paid']), h['pot'])
            self.assertEqual(sum(p['gross'] for p in h['pots']), h['pot'])
            self.assertEqual(sum(p['fee'] for p in h['pots']), h['fee'])
            self.assertEqual(sum(h['net']), -h['fee'])
            for p in h['pots']:
                self.assertTrue(set(p['winners']) <= set(p['eligible']) <= set(h['live']))
                self.assertEqual(sum(p['awards']) + p['fee'], p['gross'])
                for i, amount in enumerate(p['awards']):
                    self.assertGreaterEqual(amount, 0)
                    if amount:
                        self.assertIn(i, p['winners'])
            for i in range(9):
                self.assertEqual(h['won'][i], sum(p['awards'][i] for p in h['pots']))
                self.assertEqual(h['won'][i] - h['paid'][i], h['net'][i])
                self.assertEqual(q['stack'][i] + h['net'][i], h['next_stack'][i])
            self.assertEqual([[e['seat'], e['action']] for e in h['actions']], q['actions'])
        return rows

    def test_six_rules_and_preflop_runout(self):
        for ante, walk, rounded, full in [(3,42,1,600), (6,69,2,627)]:
            rows = self.checked(*(hand(ante, mode=m) for m in MODES))
            self.assertEqual([h['fee'] for h in rows], [0,rounded,0])
            for h in rows:
                self.assertFalse(h['saw_flop'])
                self.assertEqual((h['pot'], h['returned'][8], h['live']), (walk,12,[8]))
                self.assertEqual(h['actions'][0], dict(seat=2, street=0, action='f',
                                 pot=9*ante+9, call=6, bet=0, to_call=6, can_raise=True))
            stacks = [600]*9
            stacks[1] = stacks[8] = 285 + ante
            all_in = hand(ante, board=BOARD, show=cards(), stack=stacks,
                          actions=LATE+[[8,'r285'],[0,'f'],[1,'c']])
            rows = self.checked(*(dict(all_in, mode=m) for m in MODES))
            self.assertEqual([h['fee'] for h in rows], [18,18,100])
            for h in rows:
                self.assertEqual((h['street'], h['saw_flop'], h['pot']), (0,True,full))
                self.assertEqual(h['won'][1], full-h['fee'])

    def test_refunds_and_rounding(self):
        q = river(6, 19)
        q.update(actions=q['actions'][:-1] + [[1,'f']], show=[None]*9)
        h, = self.checked(q)
        self.assertEqual((h['returned'][8], h['pot'], h['fee']), (19,81,0))
        q = hand(6, actions=[[i,'c'] for i in range(2,9)]+[[0,'r30']]+[[i,'f'] for i in range(1,9)])
        h, = self.checked(q)
        self.assertEqual((h['returned'][0], h['pot'], h['fee'], h['won'][0]), (24,108,100,8))
        rows = self.checked(*(hand(3, mode='every_hand', rounding=r)
                              for r in ('floor','nearest','ceil')))
        self.assertEqual([h['fee'] for h in rows], [1,1,2])

    def test_river_cliff(self):
        rows = self.checked(river(6,9), river(3,23), river(6,10))
        self.assertEqual([h['pot'] for h in rows], [99,100,101])
        self.assertEqual([h['fee'] for h in rows], [0,100,100])
        self.assertEqual([h['won'][1] for h in rows], [99,0,1])
        self.assertEqual(rows[1]['pots'][0]['winners'], [1])
        self.assertEqual(rows[1]['won'], [0]*9)
        self.assertEqual(rows[1]['actions'][-1], dict(seat=1, street=3, action='c',
                         pot=77, call=23, bet=0, to_call=23, can_raise=True))

    def test_side_pots(self):
        q = river(3,18,short=True)
        prop, main, cap = self.checked(q, dict(q, allocation='main_first'),
                                      dict(river(3,300,short=True), mode='flop_only'))
        for h in (prop, main, cap):
            self.assertEqual([p['eligible'] for p in h['pots']], [[1,2,8],[1,8]])
            self.assertEqual([p['winners'] for p in h['pots']], [[2],[1]])
        self.assertEqual([p['gross'] for p in prop['pots']], [66,36])
        self.assertEqual([p['fee'] for p in prop['pots']], [65,35])
        self.assertEqual([p['fee'] for p in main['pots']], [66,34])
        self.assertEqual(prop['won'][1:3], [1,1])
        self.assertEqual(main['won'][1:3], [2,0])
        self.assertEqual([p['fee'] for p in cap['pots']], [2,16])

    def test_button_rotation_and_carry(self):
        # An odd net chip goes to the first tied winner left of the button.
        q = river(6,10)
        stacks = [600]*9
        for offset in range(9):
            btn, bb = (8+offset)%9, (1+offset)%9
            rotate = dict(q, button=btn, stack=stacks, board='AsKsQsJsTs',
                          actions=[[(s+offset)%9,a] for s,a in q['actions']],
                          show=q['show'][-offset:] + q['show'][:-offset])
            h, = self.checked(rotate)
            self.assertEqual(h['pots'][0]['winners'], sorted([btn,bb]))
            self.assertEqual((h['won'][bb], h['won'][btn]), (1,0))
            stacks = h['next_stack']
        self.assertEqual(stacks, [500]*9)

    def test_reject_bad_evidence_and_recover(self):
        q, walk = river(3,23), hand()
        bad = [
            dict(q, board=BOARD[:-2]), dict(q, board='AsAs6h7s2d'),
            dict(q, show=cards(bb='AsAd')), dict(q, show=cards(bb='KdKd')),
            dict(q, show=cards(btn='KdQh')), dict(q, show=cards(utg='AhAd')),
            dict(q, show=cards(bb=None)), dict(q, show=cards(btn='Qh')),
            dict(q, show=q['show'][:-1]), dict(walk, show=cards(bb=None)),
            dict(walk, board=BOARD), dict(q, actions=q['actions'][:-1]),
            dict(walk, actions=walk['actions']+[[8,'x']]),
            dict(walk, actions=[[3,'f']]+walk['actions'][1:]),
            dict(walk, actions=[[2,'x']]+walk['actions'][1:]),
            dict(walk, actions=LATE+[[8,'r11'],[0,'f'],[1,'f']]),
            dict(q, mode='none'), dict(q, rounding='random'), dict(q, allocation='each'),
            dict(q, user_id='synthetic'), dict(q, seat=4), dict(q, unknown=True),
            dict(q, hole='AhAd'), dict(q, stack=[600]*8), dict(q, button=True),
            {k:v for k,v in q.items() if k != 'show'},
            '{"mode":"every_hand",' + json.dumps(q)[1:],
            '{"show":null,' + json.dumps(q)[1:],
        ]
        first, *errors, last = batch(q, *bad, q)
        self.assertEqual(first['fee'], 100)
        self.assertEqual(first, last)
        for index, row in enumerate(errors):
            with self.subTest(index=index):
                self.assertEqual(set(row), {'error'})
                self.assertIsInstance(row['error'], str)

    def test_request_id_echo(self):
        plain, first, second = self.checked(hand(), hand(request_id=0), hand(request_id=17))
        self.assertEqual(first, dict(plain, request_id=0))
        self.assertEqual(second, dict(plain, request_id=17))


if __name__ == '__main__':
    unittest.main()
