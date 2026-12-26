"""Recompute all HU200 decisions from a completed local match, without network.

Usage: python3 tests/slumbot_policy_replay.py .local/slumbot-v1-256
The independent card/settlement check is in slumbot_replay.py.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

from slumbot_replay import MOVE, check, strict_object, verify

ROOT = Path(__file__).resolve().parents[1]
PLAYER = 'build/slumbot_player'
MODEL = '.local/bench/versions/hu100-v1/candidate/river-compact.onnx'
ORT = '.local/onnx/lib/libonnxruntime.1.dylib'


def digest(path):
    h = sha256()
    with path.open('rb') as f:
        for part in iter(lambda:f.read(1024*1024),b''):
            h.update(part)
    return h.hexdigest()


def read(path):
    return json.loads(path.read_bytes(),object_pairs_hook=strict_object)


def queries(row):
    # Only the current acting seat's private cards and currently public board
    # enter each request. Never pass a full runout or the opponent's hand.
    history = []
    decisions = {d['event']:d for d in row['decisions']}
    for street,line in enumerate(row['action'].split('/')):
        for match in MOVE.finditer(line):
            event = len(history)
            if event in decisions:
                visible = row['board'][:(0,3,4,5)[street]]
                req = dict(button=0, hand=''.join(row['hole_cards']),
                           board=''.join(visible), actions=history.copy())
                yield req, decisions[event]
            history.append(match.group(0).replace('b','r').replace('k','x'))


def paths_verified(folder):
    receipt = read(folder/'receipt.json')
    plan = read(folder/'plan.json')
    verify_inputs(plan)
    for name in ('plan.json','hands.jsonl','errors.jsonl'):
        check(digest(folder/name)==receipt['sha256'][name], 'changed '+name)
    return receipt,plan


def verify_inputs(plan):
    snapshot = read(ROOT/'reports/hu100-v1-manifest.json')
    check(plan['version']==snapshot['name']=='hu100-v1' and plan['mode']=='base'
          and plan['initial']==20000 and plan['blinds']==[50,100], 'unknown cohort')
    for name in (PLAYER, MODEL, 'tools/slumbot_player.cpp'):
        check(digest(ROOT/name)==plan['digests'][name], 'changed '+name)
    check(snapshot['files']['candidate/river-compact.onnx']==plan['digests'][MODEL]
          and snapshot['files'][ORT]==digest(ROOT/ORT), 'frozen model or runtime changed')


def main(folder):
    receipt,plan = paths_verified(folder)
    rules = verify(folder/'hands.jsonl')
    check(plan['count']==receipt['hands']==rules['hands'] and rules['first_index']==0, 'incomplete match')
    errors = {}
    with (folder/'errors.jsonl').open('rb') as f:
        for line in f:
            item = json.loads(line,object_pairs_hook=strict_object)
            after,n = item['after'],item['actions']
            check(type(n) is int and 0<=n<=256 and type(after) is int and 0<=after<rules['hands'],
                  'bad interruption count')
            errors.setdefault(after,[]).append(n)
    check(sum(map(len,errors.values()))==receipt['interrupted_requests'], 'interruption log incomplete')
    result = replay_rows(folder,plan,rules,errors)
    check((receipt,plan)==paths_verified(folder), 'log changed during replay')
    return result


def replay_rows(folder,plan,rules,errors):
    """Check the RNG stream, actions and probabilities. Caller verifies provenance and completion."""
    actions=probabilities=skipped=0
    cmd = [ROOT/PLAYER, '--model', ROOT/MODEL, '--seed', plan['action_seed']]
    with subprocess.Popen(cmd, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as proc:
        def ask(req):
            proc.stdin.write(json.dumps(req)+'\n')
            proc.stdin.flush()
            result = json.loads(proc.stdout.readline())
            check('error' not in result and result['initial']==20000, 'local inference failed')
            return result

        with (folder/'hands.jsonl').open('rb') as hands:
            for raw in hands:
                row = json.loads(raw,object_pairs_hook=strict_object)
                i = row['index']
                # The player is stateless apart from one RNG draw per decision.
                # Interrupted hands cannot be evaluated; preserve their draw count.
                for n in errors.get(i,[]):
                    for _ in range(n):
                        ask(dict(hand='AcAd',actions=[]))
                        skipped += 1
                for req,logged in queries(row):
                    reply = ask(req)
                    check(reply['actor']==1-row['client_pos'] and reply['event']==logged['event'],
                          f'actor mismatch on hand {i}')
                    check(reply['policy']==logged['policy'] and reply['action']==logged['action'],
                          f'policy or RNG mismatch on hand {i} event {logged["event"]}')
                    actions += 1
                    probabilities += len(reply['policy'])
        proc.stdin.close()
        check(proc.wait(timeout=10)==0, 'local player failed')
    check(actions==rules['decisions'] and digest(folder/'hands.jsonl')==rules['log_sha256'], 'log changed during replay')
    return dict(verified=True, hands=rules['hands'], decisions=actions, probabilities=probabilities,
                log_sha256=rules['log_sha256'], player_sha256=plan['digests'][PLAYER],
                model_sha256=plan['digests'][MODEL], interrupted_hand_rng_draws=skipped,
                exact_actions_and_distributions=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder',type=Path)
    try:
        print(json.dumps(main(parser.parse_args().folder),indent=2))
    except (OSError,ValueError,KeyError,subprocess.SubprocessError) as exc:
        print(str(exc),file=sys.stderr)
        sys.exit(1)
