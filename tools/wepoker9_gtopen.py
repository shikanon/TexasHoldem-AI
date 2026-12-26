#!/usr/bin/env python3
"""Export one full-ring PreflopConfig for study. Never starts a solver."""
import argparse
import json
from pathlib import Path
import subprocess
import sys

from evaluate import require, unique_object

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM = 'cce623385cd9bf05868a8c05e0715b678b62ad06'
POSITIONS = ['UTG', 'UTG+1', 'MP', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB']


def export(request, opens, trigger):
    require(isinstance(request, dict) and request.get('actions') == [], 'expected a hand start')
    require(trigger in ('flop_only', 'every_hand'), 'specify rake trigger')
    line = json.dumps(request, allow_nan=False) + '\n'
    state = json.loads(subprocess.check_output([str(ROOT/'build/wepoker9_replay')],
                                              input=line, text=True, timeout=5))
    require('error' not in state, state.get('error'))
    require(all(state['stack']), 'GTOpen requires chips behind after every forced post')
    bb = request['bb']
    # GTOpen indexes UTG first, has separate dead ante and live posts,
    # and adds ante back in PreflopConfig::left. Export the chips available
    # for betting (remaining stack plus live post), not the initial balance.
    order = [(request['button'] + 3 + i) % 9 for i in range(9)]
    live = [state['bet'][i] for i in order]
    playable = [state['stack'][i] + state['bet'][i] for i in order]
    ante = state['paid'][order[0]]
    require(sum(live) + 9 * ante == state['pot'], 'unexpected opening ledger')
    require(opens and all(type(x) is int and 2 * bb <= x <= max(playable) for x in opens),
            'open amounts must be integer chips from 2 BB to the deepest playable stack')
    # Study menu only. Its raise cap does not apply to legal hand replays.
    return dict(positions=POSITIONS, stack=max(playable)/bb, stacks=[x/bb for x in playable],
                posts=[x/bb for x in live], ante=ante/bb, bb_ante=0,
                rake_pct=3.0, rake_cap=3.0, no_flop_no_drop=trigger == 'flop_only',
                rake_threebet=False, limp=True, add_allin=True, max_raises=4,
                open_raises=[x/bb for x in sorted(set(opens))], raise_mults=[3.0],
                limper_extra=1.0, caller_extra=1.0, card_removal=True,
                realization='leafnet', leaf_net='v4', leaf_net_3p='v1')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__, epilog='Target GTOpen '+UPSTREAM)
    parser.add_argument('--open-to', nargs='+', type=int, required=True, help='chips, excluding the ante')
    parser.add_argument('--trigger', choices=['flop_only', 'every_hand'], required=True)
    args = parser.parse_args()
    try:
        root = json.load(sys.stdin, object_pairs_hook=unique_object)
        print(json.dumps(export(root, args.open_to, args.trigger), indent=2))
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        parser.error(str(exc))
