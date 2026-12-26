"""Check C++ projection against the pinned release's native menu and Rust rules.

Build tests/cfr_menu.cpp as build/cfr_menu_test. See docs/cfr-menu.md.
Uses .local/cfr-env, no policy weights and no network.
"""
import json
from pathlib import Path
import random
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from cfr_bridge import load, native_menu, token

load(True)
from src.game.hand import Hand, Table
from src.game.types import Action, ActionKind


def cases(rows, valid=True):
    payload = "".join(json.dumps(row) + "\n" for row in rows)
    r = subprocess.run([ROOT / "build/cfr_menu_test"], input=payload, capture_output=True, text=True)
    if valid:
        if r.returncode:
            raise RuntimeError(r.stderr)
        return list(map(json.loads, r.stdout.splitlines()))
    if r.returncode == 0:
        raise AssertionError("invalid input accepted")


class CfrMenu(unittest.TestCase):
    def test_split_clip_and_merge(self):
        rows = [dict(policy=[["f", .1], ["c", .2], ["r250", .3], ["r300", .2], ["r10000", .2]]),
                dict(actions=["r9800"], policy=[["c", .6], ["r10000", .4]]),
                dict(actions=["r9800", "r10000"], policy=[["f", .4], ["c", .6]])]
        first, short, all_in = cases(rows)
        self.assertEqual(first["menu"], [["f", .1], ["c", .2], ["r200", .15],
                                         ["r300", .35], ["r400", 0], ["r500", .2]])
        self.assertAlmostEqual(first["moved"], .5)
        self.assertAlmostEqual(first["clipped"], .2)
        self.assertEqual(short["menu"], [["f", 0], ["c", .6], ["r10000", .4]])
        self.assertEqual(all_in["menu"], rows[2]["policy"])

    def test_reject_bad_policy(self):
        for policy in [[["x", 1]], [["r199", 1]], [["c", .9]], [["c", .3], ["c", .7]]]:
            cases([dict(policy=policy)], valid=False)

    def test_native_menus_and_probability_invariants(self):
        rng = random.Random(4268765235)
        rows, expected = [], []
        for i in range(256):
            table = Table(("p0", "p1"), (10000, 10000), button=i%2)
            game = Hand.start(table, hand_id="control", seed=i)
            history = []
            while not game.finished:
                view = game.observe(game.actor)
                menu = [c.action for c in native_menu(view)]
                support = [token(a) for a in menu]
                legal = view.legal_actions
                extra = None
                if ActionKind.RAISE in legal.kinds:
                    extra = Action(ActionKind.RAISE, rng.randint(legal.min_raise_to, legal.max_raise_to))
                choices = list(dict.fromkeys(support + ([token(extra)] if extra else [])))
                weights = [rng.random() for _ in choices]
                policy = {a: w/sum(weights) for a, w in zip(choices, weights)}
                rows.append(dict(actions=list(history), button=i%2, board="".join(view.board),
                                 policy=list(policy.items())))
                expected.append((support, policy))
                # Include both in-menu and arbitrary legal betting histories.
                if i%5 == 0:
                    action = next(a for a in menu if token(a) in {"x", "c"})
                elif extra and rng.random() < .15:
                    action = extra
                else:
                    action = rng.choice(menu)
                history.append(token(action))
                game = game.apply(action)
        self.assertEqual({len(row["board"]) for row in rows}, {0, 6, 8, 10})
        self.assertGreater(len(rows), 1000)
        for (support, policy), out in zip(expected, cases(rows), strict=True):
            self.assertEqual([a for a, _ in out["menu"]], support)
            projected = dict(out["menu"])
            self.assertAlmostEqual(sum(projected.values()), 1.)
            self.assertGreaterEqual(min(projected.values()), 0.)
            for a in ("f", "x", "c"):
                self.assertEqual(policy.get(a), projected.get(a))
            targets = [int(a[1:]) for a in support if a.startswith("r")]
            high = max(targets, default=0)
            moved = sum(p for a, p in policy.items() if a not in support)
            clipped = sum(p for a, p in policy.items() if a.startswith("r") and int(a[1:]) > high)
            self.assertAlmostEqual(out["moved"], moved)
            self.assertAlmostEqual(out["clipped"], clipped)
            before = sum(min(int(a[1:]), high)*p for a, p in policy.items() if a.startswith("r"))
            after = sum(int(a[1:])*p for a, p in projected.items() if a.startswith("r"))
            self.assertAlmostEqual(before, after)


if __name__ == "__main__":
    unittest.main()
