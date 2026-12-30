"""Build an isolated offline GTOpen adapter and export the four study tables."""
from hashlib import sha256
from pathlib import Path
import argparse, json, os, subprocess, sys, tarfile

SRC = Path(__file__).resolve().parent
ROOT = SRC.parents[1]
sys.path.insert(0, str(ROOT/'tools'))
from wepoker9_gtopen import UPSTREAM, export

WORK = ROOT/'.local/wpk9_external'
TREE = WORK/f'GTOpen-{UPSTREAM}'
ARCHIVE = '522549b2c3cb6b60f31201c850fa45dfce99d729d63dc8f572a1584e7bbb9976'
MAIN = '6b5cb1d44ebe55fa32f26f990735b335a60e3d6adbe1f7f7e9f183bdd57ce408'
FLOOR = """// WPK9 local adaptation: floor the chip charge on the modeled pot.
        // Every supported amount is a multiple of 1/6 BB.
        let chips = (pot * 6.0).round();
        let r = (chips * self.cfg.rake_pct / 100.0).floor() / 6.0;"""

def build(env):
    work = WORK/'upstream.tar.gz'
    if not work.exists():
        url = f'https://codeload.github.com/MatthewPDingle/GTOpen/tar.gz/{UPSTREAM}'
        subprocess.run(['curl','-fsSL','--retry','3','-o',str(work),url],check=True)
    if sha256(work.read_bytes()).hexdigest() != ARCHIVE:
        raise ValueError('GTOpen archive digest mismatch')
    with tarfile.open(work) as tar:
        tar.extractall(WORK,filter='data')
    module = TREE/'crates/solver/src/preflop/mod.rs'
    original = module.read_bytes()
    if sha256(original).hexdigest()!=MAIN:
        raise ValueError('unexpected GTOpen solver source')
    expr = 'let r = pot * self.cfg.rake_pct / 100.0;'
    if original.count(expr.encode()) != 1:
        raise ValueError('unknown rake implementation')
    guard = b'if st.raises < cfg.max_raises'
    limited = b"""// WPK9 study tree: no squeeze after a flat, 4-bet+ only by earlier raisers.
    if st.raises < cfg.max_raises && st.callers == 0
        && (st.raises < 2 || st.raised & (1 << actor) != 0)"""
    if original.count(guard)!=1:
        raise ValueError('unknown raise implementation')
    module.write_bytes(original.replace(expr.encode(),FLOOR.encode()).replace(guard,limited))
    (TREE/'crates/solver/examples/wpk9.rs').write_bytes((SRC/'gtopen.rs').read_bytes())
    subprocess.run(['cargo','build','--locked','--release','-j2','-p','solver','--example','wpk9'],
                   cwd=TREE,env=env,check=True)

def config(ante, mode):
    req = dict(profile='wpk9-each-1sb' if ante==3 else 'wpk9-each-1bb',
               sb=3,bb=6,button=8,stack=[600]*9,actions=[])
    cfg = export(req,[18],mode)
    cfg.update(limp=False,add_allin=False,max_raises=4,allin_threshold=0.80)
    return cfg

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--build',action='store_true')
    parser.add_argument('--iterations',type=int,default=0)
    parser.add_argument('--ante',nargs='+',type=int,choices=[3,6],default=[3,6])
    parser.add_argument('--mode',nargs='+',choices=['flop_only','every_hand'],default=['flop_only','every_hand'])
    args = parser.parse_args()
    WORK.mkdir(parents=True,exist_ok=True)
    env = {k:v for k,v in os.environ.items() if not k.startswith('PREFLOP_')}
    env.update(RAYON_NUM_THREADS='3',PREFLOP_LEAF_REFRESH='5',CARGO_PROFILE_RELEASE_LTO='false')
    if args.build:
        build(env)
    for ante in args.ante:
        for mode in args.mode:
            name = f'gtopen-{ante}-{mode}'
            conf = WORK/(name+'.config.json')
            conf.write_text(json.dumps(config(ante,mode)))
            command = [str(TREE/'target/release/examples/wpk9'), str(conf), str(args.iterations)]
            if args.iterations>5:
                command.append(str(WORK/(name+'.json')))
            print(name,flush=True)
            subprocess.run(command,env=env,cwd=TREE,check=True)

if __name__=='__main__':
    main()
