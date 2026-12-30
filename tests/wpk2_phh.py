from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.wpk9_phh.extract import project, cents


def history(day=9, private="????", flop="2h3d4h"):
    tokens = [f'd dh p{i} {private}' for i in range(1, 10)]
    tokens += ['p3 cbr 6']+[f'p{i} f' for i in (4,5,6,7,8,9,1)]
    tokens += ['p2 cc', 'd db '+flop, 'p2 cc', 'p3 cbr 6.50', 'p2 f']
    return f"""[1]
variant = 'NT'
starting_stacks = {[100]*9}
blinds_or_straddles = [1.00, 2.00, 0, 0, 0, 0, 0, 0, 0]
min_bet = 2
antes = {[0]*9}
month = 7
day = {day}
year = 2009
actions = {tokens}
players = ['blocked']
winnings = [12345]
""".encode('ascii')


def run(rows):
    return subprocess.check_output([ROOT/'build/wpk2_phh'], input=''.join(rows), text=True)


class History(unittest.TestCase):
    def test_redaction_and_split(self):
        day, row = project(history(), 'ps2')
        self.assertEqual(day, 9)
        self.assertEqual(row, project(history(private='KdAh', flop='xxxxxx'), 'ps2')[1])
        self.assertRegex(row, r'^ps2_early [\d \-]+\n$')
        self.assertTrue(project(history(day=10), 'ps2')[1].startswith('ps2_late '))
        self.assertNotIn('12345', row)
        self.assertEqual(cents(b'200.40'), 20040)
        for invalid in (b'inf', b'1.005', b'1e5', b'-1'):
            with self.assertRaises(ValueError):
                cents(invalid)
        for before, after in [(b'1.00, 2.00, 0', b'1.00, 2.00, -2'), (b'p9 ????', b'p8 ????'),
                              (b'p3 cbr 6.50', b'p3 cbr 0'), (b'p2 cc', b'p2 invalid'),
                              (b'min_bet = 2', b'min_bet = 3'), (b'month = 7', b'month = 6')]:
            with self.assertRaises(ValueError):
                project(history().replace(before, after), 'ps2')

    def test_replay(self):
        _, row = project(history(), 'ps2')
        out = run([row])
        self.assertIn('ps2_early hands 1\n', out)
        self.assertIn('pos 2 1 1 0\n', out)
        self.assertIn('pos 3 1 1 1\n', out)
        self.assertIn('count 3/0/3/2/3 0 0 1 0 0 1 0\n', out)
        self.assertIn('count 1/1/0/0/3 0 0 1 0 1 0 0\n', out)
        for invalid in (row.replace(' 650 ', ' 100 '), row.replace(' -1 0 ', ' '),
                        row.rstrip()[:-4]+'\n', row.rstrip()+' 2 0\n', row.replace(' 650 ', ' 150000 ')):
            result = run([invalid])
            self.assertIn('hands 0\n', result)
            self.assertNotIn(' count ', result)
            self.assertIn(' rejected 1 ', result)


if __name__ == '__main__':
    unittest.main()
