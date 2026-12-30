"""Check held-out masked probabilities with C++ and public conditioning."""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile
import sys
from data import SPEC, ROOT, VERSION, DIR, fingerprint


def audit(data, model):
    cfg = json.loads(SPEC.read_text())
    rec = json.loads((model/'training.json').read_text())
    layer = model/'history.wph'
    test = data/'samples'/('part-%d.bin' % (cfg['parts']-1))
    if (rec['sha256'] != fingerprint(layer) or rec['generator']['last'] != fingerprint(test)
            or fingerprint(SPEC) != rec['generator']['spec']):
        raise ValueError('unexpected history files')
    # This artifact supplies precisely the frozen actor; the reader does not
    # evaluate the value network or access a deal during this audit.
    with tempfile.TemporaryDirectory() as d:
        work = Path(d)/'pack'
        subprocess.run([sys.executable, '-B', DIR/'recipe.py', work, '--frozen', 't7p'],
                       check=True, stdout=subprocess.PIPE, cwd=ROOT)
        cmd = [ROOT/'build'/'wpk2_history', '--audit', work/'t7p.wpk', layer, test, str(cfg['fit']['field'])]
        cpu = json.loads(subprocess.check_output(cmd, cwd=ROOT))
    ref = rec['evaluation']
    if (cpu['count'] != ref['all']['rows'] or cpu['duels'] != ref['heads_up']['rows']
            or abs(cpu['nll']-ref['all']['after']) > 1e-5
            or abs(cpu['heads_up_nll']-ref['heads_up']['after']) > 1e-5
            or abs(cpu['brier']-ref['all']['brier_after']) > 1e-5):
        raise ValueError('C++/MLX probability mismatch')
    with (model/'cpu.json').open('x') as f:
        json.dump(dict(cpu=cpu, layer=fingerprint(layer), model=rec['actor'], dataset=fingerprint(test)),
                  f, indent=2, allow_nan=False)
        f.write('\n')
    print('PASS', cpu)


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('data', type=Path)
    cli.add_argument('model', type=Path)
    args = cli.parse_args()
    audit(args.data.resolve(), args.model.resolve())

