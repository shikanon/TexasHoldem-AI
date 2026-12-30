"""Small, versioned little-endian weight interchange. No pickles."""
import argparse
import hashlib
import math
from pathlib import Path
import struct

DIMS = (112, 96, 64, 32, 16)
NET_BYTES = 4 * sum((i + 1) * j for i, j in zip(DIMS, DIMS[1:]))
MAGIC = 0x324B5057
DEFAULT = (0.02, 0.01, 0.014, 0.0)
CONTROL = (.50, .62, 1., 0., 0., 0., 0., 0., 0., .02, .014, 1.)


def check(data):
    c = 14695981039346656037
    for x in data:
        c = ((c ^ x) * 1099511628211) & 0xFFFFFFFFFFFFFFFF
    return struct.pack('<Q', c)


def read(path):
    data = Path(path).read_bytes()
    magic, version, count, size = struct.unpack_from('<4I', data)
    if (magic, size) != (MAGIC, NET_BYTES) or version not in (1, 2, 3) or count not in range(1, 17):
        raise ValueError('bad network format')
    base = {1: 32, 2: 80, 3: 84}[version]
    if len(data) != base+8 + count * size or check(data[16:-8]) != data[-8:]:
        raise ValueError('truncated or modified network')
    if version == 3 and struct.unpack_from('<f', data, 80)[0] not in range(1, count):
        raise ValueError('invalid street split')
    return struct.unpack_from('<4f' if version == 1 else '<16f', data, 16), [
        data[base+i*size:base+(i+1)*size] for i in range(count)]


def save(path, nets, tuning=DEFAULT, split=0):
    if not 1 <= len(nets) <= 16 or any(len(b) != NET_BYTES for b in nets):
        raise ValueError('expected 1 to 16 networks')
    if not all(math.isfinite(x) for x in tuning):
        raise ValueError('nonfinite tuning')
    if len(tuning) not in (4, 16):
        raise ValueError('expected 4 or 16 hyperparameters')
    if split and (len(tuning) != 16 or split not in range(1, len(nets))):
        raise ValueError('expected calibrated preflop and postflop networks')
    version = 3 if split else 1 if len(tuning) == 4 else 2
    data = struct.pack('<4f' if len(tuning) == 4 else '<16f', *tuning)
    data += (struct.pack('<f', split) if split else b'') + b''.join(nets)
    out = struct.pack('<4I', MAGIC, version, len(nets), NET_BYTES) + data + check(data)
    with Path(path).open('xb') as f:
        f.write(out)
    return hashlib.sha256(out).hexdigest()


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    ap.add_argument('output')
    ap.add_argument('inputs', nargs='+')
    ap.add_argument('--tuning', type=float, nargs=4, default=DEFAULT,
                    metavar=('RISK', 'SIZE_PENALTY', 'TEMPERATURE', 'ATTACK'))
    ap.add_argument('--control', type=float, nargs=12)
    ap.add_argument('--split', type=int, default=0, help='number of preflop-only networks before postflop experts')
    args = ap.parse_args()
    print(save(args.output, [net for path in args.inputs for net in read(path)[1]],
               [*args.tuning, *(args.control or [])], args.split))
