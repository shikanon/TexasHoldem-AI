"""A change of action likelihoods only. Preserve the value net and budget."""
from pathlib import Path
import hashlib
import json
import struct
import sys

ROOT = Path(__file__).resolve().parents[2]
VERSION = ROOT/'versions/wpk9-v2'
sys.path.insert(0, str(ROOT/'tools/wpk9_v2'))
from weights import check, read

SPEC = VERSION/'config/joint.json'
PARENT = VERSION/'models/t7pd.wpk'
ACTOR = VERSION/'snapshots/actor3.wpk'
HISTORY = VERSION/'history/history.wph'
DEST = VERSION/'joint'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def need(ok, explanation):
    if not ok:
        raise ValueError(explanation)


def pack(actor):
    data = PARENT.read_bytes()
    m, ver, value, size = struct.unpack_from('<4I', data)
    need((m,ver) == (0x524b5057, 1) and check(data[16:-8]) == data[-8:], 'bad source bundle')
    need(data[80+value:-8] == ACTOR.read_bytes() and len(actor) == size, 'wrong actor architecture')
    new = data[:80+value] + actor
    return new + check(new[16:])


def adapt(actor, buf):
    need(len(buf) == 24*97*4, 'wrong history size')
    return struct.pack('<4I', 0x31485057, 1, 24, 97) + actor[-8:] + buf + check(buf)


def sources():
    return {str(p.relative_to(ROOT)): digest(p) for p in
            [ACTOR, HISTORY, PARENT, SPEC, VERSION/'config/history.json', VERSION/'history/training.json']}


def verify(folder=DEST):
    params = json.loads(SPEC.read_text())
    r = json.loads((folder/'fit.json').read_text())
    need(r['format'] == 'wpk2-joint-1' and r['source'] == sources(), 'source mismatch')
    previous = json.loads((VERSION/'history/training.json').read_text())
    need(r['data'] == previous['generator'] and len(r['epochs']) == params['epochs']
         and r['epochRows'] == previous['epoch_rows'], 'changed training data')
    winner = min(r['epochs'], key=lambda e: e['criterion'])
    for n, e in enumerate(r['epochs']):
        v = e['dev']
        need(e['n'] == n+1 and abs(e['criterion'] - (
            .5*v['all'] + .25*v['heads'] + .25*v['multi'])) < 1e-10, 'changed selection')
    need(winner['n'] == r['selected'], 'not the selected network')
    actor = folder/'actor.wpk'
    read(actor)
    ref = actor.read_bytes()
    hist = (folder/'history.wph').read_bytes()
    need((folder/'joint.wpk').read_bytes() == pack(ref), 'value network, schedule or actor changed')
    need(hist == adapt(ref, hist[24:-8]), 'history layer changed')
    for k in ('actor.wpk', 'joint.wpk', 'history.wph'):
        need(digest(folder/k) == r['artifacts'][k], 'model mismatch')
    need(r['test']['all'] > 0 and r['test']['rows'] > 0 and r['test']['rows'] ==
         r['original']['rows'], 'missing test')
    print('PASS joint actor',r['selected'],'epochs, test',r['original']['all'],r['test']['all'])


if __name__ == '__main__':
    verify(Path(sys.argv[1]) if len(sys.argv)>1 else DEST)
