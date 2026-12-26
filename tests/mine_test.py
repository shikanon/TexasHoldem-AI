"""Run python3 tests/mine_test.py after make build/mine build/hu."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
MINE, HU = ROOT / "build/mine", ROOT / "build/hu"


def fixture(n=60):
    header = dict(deals=n, offset=123, seed="18446744073709551615", mode="base",
                  old="base", limit_ms=2850, wide=False, rules="HU100-50-100-0-0-v1",
                  opponent="tag", model="river.onnx", old_model="same", threads=2)
    items = [header]
    for index in range(123, 123+n):
        def decision(k):
            return [[k, "river_v3", "not_requested", 0.5, 1.0]]
        # The candidate and baseline first disagree as BB, after the open.
        # Reverse the seat order in the second list to catch positional zips.
        sb = dict(seat=0, net=-50, actions=["f"], decisions=decision(0))
        new = dict(seat=1, net=-100, actions=["r250", "f"], decisions=decision(1))
        old = dict(seat=1, net=250, actions=["r250", "r10000", "f"], decisions=decision(1))
        items.append(dict(index=index, new=[new, sb], old=[deepcopy(sb), old]))
    stats = dict(decisions=n*2, scheduled=0, statuses={}, adopted=0, certified_local=0,
                 emergencies=0, ge_3s=0, gt_10s=0, max_ms=0.5, sampled_peak_mib=50)
    items.append(dict(header, new_stats=stats, old_stats=stats.copy(), elapsed_s=1.,
                      bb100=-75, old_bb100=100, delta_bb100=-175))
    return items


class MineTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(dir=ROOT / "build")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def write(self, rows, filename="sample"):
        path = self.root / filename
        path.write_text("".join(json.dumps(row) + "\n" for row in rows))
        return path

    def mine(self, *paths, valid=True):
        p = subprocess.run([MINE, *paths], capture_output=True, text=True)
        if valid:
            self.assertEqual(p.returncode, 0, p.stderr)
        else:
            self.assertNotEqual(p.returncode, 0)
            self.assertEqual(p.stdout, "")  # even if the first input was valid
        return [json.loads(row) for row in p.stdout.splitlines()]

    def test_dedup_and_divergence(self):
        path = self.write(fixture())
        rows = self.mine(path, path)
        self.assertEqual(len(rows), 50)
        self.assertEqual(len({x["index"] for x in rows}), 50)
        self.assertEqual(len({x["request"]["hand"] for x in rows}), 50)
        for row in rows:
            self.assertIn("version_divergence", row["reason"])
            self.assertEqual((row["seat"], row["net"]), (1, -100))
            self.assertEqual(set(row), {"request", "priority", "reason", "opponent",
                                        "index", "seat", "net"})
            request = row["request"]
            self.assertEqual(request, dict(hand=request["hand"], button=0, board="", actions=["r250"]))
            self.assertRegex(request["hand"], r"^(?:[23456789TJQKA][cdhs]){2}$")

    def test_reject_contamination_and_damage(self):
        clean = self.write(fixture(2), "a")
        for opponent in ("cfr-fixture", "unknown", "H1", "H2", "matteo"):
            rows = fixture(2)
            rows[0]["opponent"] = rows[-1]["opponent"] = opponent
            self.mine(clean, self.write(rows), valid=False)
        for index, key, value in (
            (0, "group", "H1"), (0, "model", "held-out.onnx"), (0, "seed", "18446744073709551616"),
            (1, "index", 5), (-1, "delta_bb100", 0), (-1, "old_bb100", -100), (-1, "bb100", 1)
        ):
            rows = fixture(2)
            rows[index][key] = value
            self.mine(clean, self.write(rows), valid=False)
        for key, value in (("net", 0), ("seat", 0), ("actions", ["r199", "f"]),
                           ("actions", ["r250"]), ("decisions", [])):
            rows = fixture(2)
            rows[1]["new"][0][key] = value
            self.mine(self.write(rows), valid=False)
        self.mine(self.write(fixture(2)[:-1]), valid=False)
        self.mine(self.write(fixture(2) + [{}]), valid=False)

    def test_cfr_counts(self):
        rows = fixture(2)
        rows[0]["opponent"] = rows[-1]["opponent"] = "cfr"
        rows[-1]["external_actions"] = dict(exact=3, translated=2, uniform=1, fallback=1)
        self.assertEqual(len(self.mine(self.write(rows))), 2)
        rows[-1]["external_actions"]["fallback"] = 2
        self.mine(self.write(rows), valid=False)

    def test_native_arena_and_batch(self):
        path = self.root / "deals"
        subprocess.run([HU, "arena", "--opponent", "tag", "--deals", "12",
                        "--seed", "20261226", "--output", path],
                       check=True, stdout=subprocess.DEVNULL)
        rows = self.mine(path)
        self.assertTrue(rows)
        lines = [json.loads(line) for line in path.read_text().splitlines()]
        payload = "".join(json.dumps(r["request"]) + "\n" for r in rows)
        process = subprocess.run([HU, "batch"], input=payload, text=True,
                                 check=True, capture_output=True)
        replies = process.stdout.splitlines()
        self.assertEqual(len(replies), len(rows))
        for row, reply in zip(rows, replies):
            hand = lines[1 + row["index"]]["new"][row["seat"]]
            prefix = row["request"]["actions"]
            self.assertEqual(hand["actions"][:len(prefix)], prefix)
            self.assertLess(len(prefix), len(hand["actions"]))
            self.assertEqual(json.loads(reply)["state"]["actor"], row["seat"])
        # Different deal, identical action traces and declared payoffs.
        lines[0]["seed"] = lines[-1]["seed"] = "7"
        self.mine(self.write(lines), valid=False)


if __name__ == "__main__":
    unittest.main()
