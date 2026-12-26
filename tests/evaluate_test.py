"""Run with python3 tests/evaluate_test.py. No external packages or arena needed."""
import json
import math
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from evaluate import CFR_DIGEST, CFR_RELEASE, evaluate, screen, t_critical


class EvaluateTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)

    def fixture(self, name, new, old=None, seed="18446744073709551615"):
        header = dict(deals=len(new), offset=7, limit_ms=2850, mode="river", wide=False,
                      old="base" if old is not None else "", opponent=name, seed=seed,
                      rules="HU100-50-100-0-0-v1")
        scores = {"new": new}
        if old is not None:
            scores["old"] = old
        rows = [header]
        for i in range(len(new)):
            row = {"index": i + 7}
            for v, values in scores.items():
                # Reversed input order tests seat handling. Each pair has
                # average x, with offsetting seat effects.
                x = values[i]
                row[v] = [dict(seat=1, net=x-50, actions=["f"], decisions=[]),
                          dict(seat=0, net=x+50, actions=["f"], decisions=[])]
            rows.append(row)
        footer = dict(header, elapsed_s=1., bb100=sum(new)/len(new))
        for v in scores:
            footer[v+"_stats"] = dict(decisions=0, scheduled=0, certified_local=0, adopted=0,
                                      emergencies=0, ge_3s=0, gt_10s=0)
        if old is not None:
            footer["old_bb100"] = sum(old)/len(old)
            footer["delta_bb100"] = footer["bb100"] - footer["old_bb100"]
        return rows + [footer]

    def write(self, rows):
        file = self.directory / (rows[0]["opponent"] + ".jsonl")
        file.write_text("".join(json.dumps(r) + "\n" for r in rows))
        return file

    def test_student(self):
        self.assertAlmostEqual(t_critical(1), 1/math.tan(.025*math.pi), places=10)
        self.assertAlmostEqual(t_critical(1, 8), 1/math.tan(.025*math.pi/8), places=9)
        self.assertAlmostEqual(t_critical(2), 4.30265272975, places=9)
        self.assertAlmostEqual(t_critical(10), 2.22813885199, places=9)
        self.assertAlmostEqual(t_critical(1000000), 1.959966357, places=7)

    def test_pair_units_and_covariance(self):
        file = self.write(self.fixture("tag", [101, 0, -101], [100, 0, -100]))
        report = evaluate([file], 200)
        self.assertEqual(report["independent_deals"], 3)
        self.assertEqual(report["hands"], 12)
        self.assertEqual(report["bonferroni"]["comparisons"], 4)
        self.assertEqual(report["decision"], "inconclusive")
        pair = report["opponents"]["tag"]
        self.assertEqual(pair["by_seat"]["new"], {"BTN": 50, "BB": -50})
        self.assertEqual(pair["delta"]["mean"], 0)
        self.assertEqual(pair["delta"]["sample_sd_bb"], .01)
        self.assertAlmostEqual(pair["delta"]["t95"][1], 4.30265272975/math.sqrt(3))
        self.assertLessEqual(pair["delta"]["bootstrap95"][1], 1)
        self.assertEqual(report["risk"]["new"]["simultaneous95"][0], 0)
        self.assertAlmostEqual(report["risk"]["delta"]["simultaneous95"][0],
                               -report["risk"]["old"]["simultaneous95"][1])

    def test_joint_bootstrap_and_family_weight(self):
        # Opponents in T3 exactly cancel each other's random deal effects.
        # T4 has just one member and receives equal weight to T3.
        files = [self.write(self.fixture(k, scores, [0]*4)) for k, scores in {
            "tag": [200, 0, -20, 12], "lag": [-200, 0, 20, -12], "odd": [16]*4
        }.items()]
        r = evaluate(files, 500)
        self.assertEqual(r, evaluate(files[::-1], 500))
        self.assertEqual(r["bonferroni"]["comparisons"], 9)
        self.assertEqual(r["families"]["T3"]["bootstrap95"], [0, 0])
        self.assertEqual(r["equal_family_mean"]["bootstrap95"], [8, 8])
        self.assertEqual(r["worst_family"]["estimate"], 0)
        self.assertEqual(r["risk"]["new"]["estimate"], 48)
        self.assertEqual(r["risk"]["delta"]["estimate"], 48)

    def test_risk_and_baseline(self):
        files = [self.write(self.fixture("lbr", [-20, -20], [-30, -30])),
                 self.write(self.fixture("river", [10, 10], [3, 3]))]
        r = evaluate(files, 100)
        self.assertEqual(r["risk"]["delta"]["simultaneous95"], [-10, -10])
        self.assertEqual(r["margin_screen"], "risk_improvement")
        self.assertEqual(r["decision"], "inconclusive")
        only = evaluate([self.write(self.fixture("tag", [-2, -4]))], 100)
        self.assertEqual(only["decision"], "baseline_only")
        self.assertNotIn("delta", only["risk"])
        self.assertEqual(only["risk"]["new"]["estimate"], 3)
        self.assertEqual(only["equal_family_mean"]["mean"], -3)
        one = evaluate([self.write(self.fixture("tag", [-100], [100]))], 100)
        self.assertIsNone(one["equal_family_mean"]["t95"])
        self.assertIsNone(one["risk"]["delta"]["simultaneous95"])
        self.assertIsNone(one["worst_family"]["bootstrap95"])
        self.assertEqual(one["decision"], "inconclusive")

    def test_strict_margins(self):
        self.assertEqual(screen([-1, 0], [[-1, 2]]), "noninferior_pending_performance")
        self.assertEqual(screen([-1, 1], [[-1, 2]]), "inconclusive")
        self.assertEqual(screen([1, 2], [[-1, 2]]), "inconclusive")
        self.assertEqual(screen([1.01, 2], [[-1, 2]]), "reject")
        self.assertEqual(screen([-1, -.1], [[-2, 2]]), "inconclusive")
        self.assertEqual(screen([-1, -.1], [[-3, -2]]), "inconclusive")
        self.assertEqual(screen([-1, -.1], [[-3, -2.01]]), "reject")

    def cfr_rows(self):
        # Synthetic log records for the audit only. No policy is loaded.
        rows = self.fixture("cfr", [25, -75], [25, -75])
        for h in (rows[0], rows[-1]):
            h.update(opponent_release=CFR_RELEASE, opponent_sha256=CFR_DIGEST)
        for v in ("new", "old"):
            for i, mode in enumerate(("exact", "translated"), 1):
                bb, btn = rows[i][v]
                btn.update(net=-50, actions=["f"], decisions=[[0]], cfr_trace=[], cfr_fallbacks=0)
                first = dict(event=0, street=0, mode=mode,
                             reason="positive-mass" if mode=="exact" else "positive-mass-witness",
                             bound_reached=False, translation_states=0 if mode=="exact" else 2)
                bb.update(net=100 if i==1 else -100,
                          actions=["c","x","r100","f"] if i==1 else ["c","x","x","r100","f"],
                          decisions=[[1], [2]] if i==1 else [[1], [2], [4]], cfr_trace=[first,
                            dict(event=3, street=1, mode="uniform", reason="missing-key",
                                 bound_reached=True, translation_states=512)], cfr_fallbacks=1)
            rows[-1][v+"_stats"]["decisions"] = 7
        rows[-1]["external_actions"] = dict(exact=2, translated=2, uniform=4, fallback=4)
        return rows

    def test_cfr_audit_across_opponents(self):
        river = self.fixture("river", [10, 20], [10, 20])
        river[0]["opponent_sha256"] = river[-1]["opponent_sha256"] = "a"*64
        paths = [self.write(self.cfr_rows()), self.write(river)]
        result = evaluate(paths, 100)
        self.assertEqual(result, evaluate(paths[::-1], 100))
        self.assertNotIn("opponent_sha256", result["config"])
        self.assertEqual(result["opponents"]["river"]["opponent_sha256"], "a"*64)
        cfr = result["opponents"]["cfr"]
        self.assertEqual(cfr["opponent_sha256"], CFR_DIGEST)
        for key in ("new", "old"):
            audit = cfr["runtime"][key]["cfr"]
            self.assertEqual(audit["fallback_rate"], .5)
            self.assertEqual(audit["by_street"]["preflop"]["translated"], 1)
            self.assertEqual(audit["by_street"]["flop"]["uniform"], 2)
            self.assertIsNone(audit["by_street"]["river"]["fallback_rate"])
            self.assertEqual(audit["bound_reached"], 2)
            self.assertEqual(audit["descriptive_hand_groups"]["with_fallback"]["hands"], 2)

    def test_cfr_rejects_tampering(self):
        for damage in (
            lambda rows: [r.update(opponent_sha256=None) for r in (rows[0],rows[-1])],
            lambda rows: [r.update(opponent_release="v0.5.2") for r in (rows[0],rows[-1])],
            lambda rows: rows[1]["new"][0]["cfr_trace"][0].update(mode="synthetic_menu"),
            lambda rows: rows[1]["new"][0]["cfr_trace"][0].update(event=2),
            lambda rows: rows[1]["new"][0]["cfr_trace"][0].update(street=4),
            lambda rows: rows[1]["new"][0]["cfr_trace"][1].update(street=0),
            lambda rows: rows[1]["new"][0]["cfr_trace"][0].update(reason="missing-key"),
            lambda rows: rows[1]["new"][0]["cfr_trace"].pop(),
            lambda rows: rows[1]["old"][0].update(cfr_fallbacks=0),
            lambda rows: rows[-1]["external_actions"].update(fallback=1),
            lambda rows: rows[-1]["external_actions"].update(exact=0, translated=4),
            lambda rows: rows[-1]["external_actions"].update(synthetic_menu=0),
        ):
            rows = self.cfr_rows()
            damage(rows)
            with self.assertRaises(ValueError):
                evaluate([self.write(rows)], 100)

    def test_invalid(self):
        for name in ("fold", "call", "random", "unknown", "cfr-fixture"):
            with self.assertRaises(ValueError):
                evaluate([self.write(self.fixture(name, [1]))])
        a = self.write(self.fixture("tag", [1, 2]))
        b = self.write(self.fixture("lag", [1, 2], seed="1"))
        for paths in ([a, b], [a, a]):
            with self.assertRaises(ValueError):
                evaluate(paths)
        for damage in (
            lambda rows: rows.pop(),
            lambda rows: rows.pop(1),
            lambda rows: rows.append(rows[-1]),
            lambda rows: rows[1]["new"][0].update(seat=0),
            lambda rows: rows[1]["new"][0].update(net=math.nan),
            lambda rows: rows[1].pop("old"),
            lambda rows: rows[2].update(index=7),
            lambda rows: rows[-1].update(bb100=99),
        ):
            rows = self.fixture("tag", [1, 2], [1, 2])
            damage(rows)
            with self.assertRaises(ValueError):
                evaluate([self.write(rows)])


if __name__ == "__main__":
    unittest.main()
