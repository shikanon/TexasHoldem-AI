"""Train only the external player. Does not read any project policy."""
import argparse, json, hashlib, time, pathlib, sys
from importlib.metadata import version
import numpy as np
import independent9
import pyspiel
from open_spiel.python.algorithms import external_sampling_mccfr as ext
from open_spiel.python.algorithms import mccfr
from types import SimpleNamespace

class Table:
    def __init__(self, seed, wide):
        self.dealer = independent9.Dealer(seed, wide)
        self.new_initial_state = self.dealer.new_initial_state
    def get_type(self):
        return SimpleNamespace(dynamics=pyspiel.GameType.Dynamics.SEQUENTIAL)
    def num_players(self):
        return 9

def digest(p):
    return hashlib.sha256(pathlib.Path(p).read_bytes()).hexdigest()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--seed', type=int, default=719663)
    parser.add_argument('--iterations', type=int, default=40000)
    parser.add_argument('--checkpoint', type=int, default=5000)
    parser.add_argument('--out', default='mccfr')
    parser.add_argument('--tree', choices=['narrow','wide'], required=True)
    args = parser.parse_args()
    if args.iterations<1 or args.checkpoint<1:
        raise ValueError('bad count')
    np.random.seed(args.seed)
    game = Table(args.seed + 1, args.tree=='wide')
    solver = ext.ExternalSamplingSolver(game, average_type=ext.AverageType.SIMPLE)
    start=time.monotonic()
    for n in range(1,args.iterations+1):
        solver.iteration()
        if n in [100,500,1000] or n%1000==0:
            print(n,len(solver._infostates),round(time.monotonic()-start,2),flush=True)
        if n % args.checkpoint and n!=args.iterations:
            continue
        # The OpenSpiel policy divides accumulated average-policy entries
        # by their sum. A uniform 1e-6 initializer alone is not real support.
        policy={}
        for key, row in solver._infostates.items():
            avg=row[mccfr.AVG_POLICY_INDEX]
            visits=round(float(avg.sum()))
            if visits<1:
                continue
            p=avg/avg.sum()
            assert len(p)<=5 and abs(p.sum()-1.)<1e-9 and p.min()>=0.
            policy[key]=[visits,p.tolist()]
        meta=dict(algorithm='OpenSpiel ExternalSamplingSolver SIMPLE',solver_version=version('open-spiel'),
            solver_sha256=digest(ext.__file__),base_sha256=digest(mccfr.__file__),
            numpy=version('numpy'),python=sys.version.split()[0],
            seed=args.seed,deck_seed=args.seed+1,iterations=n,traversals=9*n,
            rows=len(policy),visited=len(solver._infostates),
            pre=game.dealer.bins,table=policy)
        if args.tree=='wide':
            meta['tree']='wide-v1'
        out=pathlib.Path(f'{args.out}-{n}.json')
        with out.open('x') as f:json.dump(meta,f,sort_keys=True,separators=(',',':'))
        print('saved',out,len(policy),digest(out),flush=True)
if __name__=='__main__':main()
