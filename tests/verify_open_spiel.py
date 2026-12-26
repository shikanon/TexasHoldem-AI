"""Compare every terminal utility, both best responses, EV and NashConv.

Run from the repository root after setting up the JSON header.

    make build/small_games
    python3.12 -m venv .local/spiel
    .local/spiel/bin/python -m pip install --only-binary=:all: --no-deps open_spiel==2.0.2
    .local/spiel/bin/python tests/verify_open_spiel.py

Only the pyspiel extension is used. No external dependency enters gameplay.
Reference implementation: https://github.com/google-deepmind/open_spiel
"""

import json
import math
from pathlib import Path
import subprocess

import pyspiel


ROOT = Path(__file__).resolve().parents[1]
TOLERANCE = 1e-8


def compare(game_name, data):
    game = pyspiel.load_game(game_name)
    root = game.new_initial_state()
    key_map = {}
    joint = {}
    payments = {}
    max_payoff_error = 0.0

    def visit(state):
        nonlocal max_payoff_error
        history = state.history()
        if state.is_terminal():
            key = "".join(map(str, history))
            v = data["payoff0"][key]
            u0, u1 = state.returns()
            max_payoff_error = max(max_payoff_error, abs(u0 - v), abs(u1 + v))
            payments[key] = v
            return
        if state.is_chance_node():
            outcomes = state.chance_outcomes()
            for action, probability in outcomes:
                if abs(probability * len(outcomes) - 1) > 1e-13:
                    raise ValueError("expected uniform chance without replacement")
                visit(state.child(action))
            return

        seat = state.current_player()
        # Substitute the actor's own private card for the two private draws.
        # Every later draw or betting action is public in these two games.
        key = str(history[seat]) + "".join(map(str, history[2:]))
        info = state.information_state_string()
        if key_map.setdefault(info, key) != key:
            raise ValueError("exported policy distinguishes hidden states")
        probs = data["policy"][key]
        actions = state.legal_actions()
        policy = [(a, probs[a]) for a in actions]
        if any(not math.isfinite(x) or x < 0 for x in probs):
            raise ValueError("nonfinite or negative action probability")
        if abs(sum(probs) - 1) > 1e-12 or abs(sum(x for _, x in policy) - 1) > 1e-12:
            raise ValueError("probability assigned to illegal action or missing mass")
        if joint.setdefault(info, policy) != policy:
            raise ValueError("inconsistent legal action set")
        for action in actions:
            visit(state.child(action))

    visit(root)
    if (payments != data["payoff0"] or len(key_map) != data["infosets"]
            or set(key_map.values()) != set(data["policy"])):
        raise ValueError("game trees differ")

    report = {
        "terminal_histories": len(payments),
        "information_sets": len(key_map),
        "max_abs_payoff_error": max_payoff_error,
    }
    maximum = max_payoff_error
    for name, policy in (
        ("uniform", pyspiel.UniformRandomPolicy(game)),
        ("cfr", pyspiel.TabularPolicy(joint)),
    ):
        ev = pyspiel.expected_returns(root, policy, -1, False)
        br = [pyspiel.TabularBestResponse(game, p, policy).value_from_state(root)
              for p in range(2)]
        gap = pyspiel.nash_conv(game, policy, True)
        candidate = data[name]
        errors = {
            "ev": max(abs(ev[p] - candidate["ev"][p]) for p in range(2)),
            "best_response": max(abs(br[p] - candidate["best_response"][p]) for p in range(2)),
            "nash_conv": abs(gap - candidate["nash_conv"]),
            "exploitability": abs(gap / 2 - candidate["exploitability"]),
        }
        if not all(math.isfinite(e) for e in errors.values()):
            raise ValueError("nonfinite result")
        maximum = max(maximum, *errors.values())
        report[name] = {"ev": ev, "best_response": br, "nash_conv": gap,
                        "abs_errors": errors}
    report["max_abs_error"] = maximum
    return report


if __name__ == "__main__":
    raw = subprocess.check_output([ROOT / "build/small_games", "--audit"])
    output = json.loads(raw)
    results = {name: compare(name, output[name]) for name in ("kuhn_poker", "leduc_poker")}
    valid = all(game["max_abs_error"] <= TOLERANCE for game in results.values())
    print(json.dumps({"open_spiel_version": pyspiel.__version__, "tolerance": TOLERANCE,
                      "games": results, "passed": valid}, allow_nan=False, indent=2))
    if not valid:
        raise SystemExit(1)
