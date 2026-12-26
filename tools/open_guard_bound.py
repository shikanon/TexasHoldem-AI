#!/usr/bin/env python3
"""Single-constraint lower bound for conditional direct-jam exploitability."""
from pathlib import Path
import hashlib
import itertools
import json
import sys

import numpy as np


def require(ok, message):
    if not ok:
        raise ValueError(message)


def certificate(path, row=None):
    data = json.loads(path.read_text())
    a = data['attacker']
    w, v = np.array(data['ranges'])[[1-a, a]]
    fw, fv = np.array(data['fixed'])[[1-a, a]]
    x = np.array(data['call'])
    b = np.array(data['cap'])
    ranks = np.array(data['rank'])
    live = ranks > 0
    for weight in (w,v,fw,fv):
        require(np.all(np.isfinite(weight)) and np.all(weight>=0) and
                abs(weight.sum()-1)<1e-9 and not weight[~live].any(), 'invalid weights')
    vm = v*np.array(data['native'])
    require(vm.sum()>0, 'unreachable jam')
    vm /= vm.sum()
    mismatch = [float(abs(w-fw).sum()),float(abs(vm-fv).sum())]
    require(max(mismatch)<1e-9,'fixture does not match model-conditioned ranges')
    holes = np.array(list(itertools.combinations(range(52),2)))
    M = np.zeros((1326,52))
    M[np.arange(1326)[:,None],holes] = 1
    valid = ((M@M.T==0) & live[:,None] & live).astype(float)
    # J_j = F_j + A_j x, measured against the normalized pre-jam defender
    # range. Do not divide rows by their compatible-hand mass.
    stake = data['pot']/2
    F = (valid@w)*stake
    payoff = valid*(np.sign(ranks[:,None]-ranks)*data['initial']-stake)
    A = payoff*w
    mass = v@valid@w
    require(abs(mass-data['mass'])<1e-10, 'wrong root mass')
    require(np.max((F+A@x-b)[live])<1e-7, 'initial solution violates cap')
    # The frozen audit uses independent normalized ranges after observing
    # the shove. They determine the objective, never any constraint's RHS.
    g = fw*(fv@payoff)
    z = fw@valid@fv
    scale = 50/(data['jam_pot']*z)
    best = (g<0).astype(float)
    # Relax the problem to a single row. Pick largest current violation.
    if row is None:
        row = int(np.argmax(F+A@best-b))
    require(0<=row<len(live) and live[row], "invalid attacker combo")
    required = float((F+A@best-b)[row])
    require(required>0, 'unconstrained optimum already feasible')
    gain = A[row]*(2*best-1)
    price = np.divide(abs(g),gain,out=np.full_like(g,np.inf),where=gain>0)
    candidate = best.copy()
    remaining = required
    for i in np.argsort(price):
        require(gain[i]>0, 'infeasible row')
        amount = min(remaining,gain[i])
        candidate[i] += (1-2*best[i])*amount/gain[i]
        remaining -= amount
        if remaining <= 0:
            break
    # A feasible dual multiplier for one row is automatically feasible
    # for all rows by setting their remaining multipliers to zero.
    multiplier = price[i]
    dual = np.minimum(0.,g+multiplier*A[row]).sum() - multiplier*(b[row]-F[row]) - g@best
    primal = g@(candidate-best)
    require(abs(primal-dual)<1e-7 and abs(F[row]+A[row]@candidate-b[row])<1e-7,
            'failed dual check')
    def risk(y):
        # An upper bound: some old best responses may have been strictly optimal jams.
        excess = np.maximum(0.,F+A@y-b)
        delta = float(v@excess/mass)
        return dict(conditional_pct=float(scale*(g@(y-best))),
                    violating_rows=int((excess>1e-7).sum()),
                    worst_cfv_increase_chips=float(excess.max()),
                    root_br_increase_upper_chips=delta,
                    root_gap_upper_pct=data['err']+50*delta/data['pot'])
    def card(k):
        return '23456789TJQKA'[k%13]+'cdhs'[k//13]
    return dict(fixture=data['id'],input_sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
        l1_differences=mismatch,root_mass=float(mass),conditional_mass=float(z),
        independent_max_cfv_error_chips=data['max_cfv_error_chips'],
        row=row,hand=''.join(map(card,holes[row])),row_prior=float(v[row]),cap_chips=float(b[row]),
        excess_chips=required,multiplier=float(multiplier),primal_chips=float(primal/z),
        dual_chips=float(dual/z),lower_bound_pct=float(dual*scale),original=risk(x),
        one_row_only=risk(candidate),unconstrained=risk(best))


if __name__ == '__main__':
    print(json.dumps(certificate(Path(sys.argv[1]),int(sys.argv[2]) if len(sys.argv)>2 else None),indent=2,allow_nan=False))
