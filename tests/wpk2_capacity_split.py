"""Check physical deal isolation and opponent rotations without emitting cards.

Run python3 -B tests/wpk2_capacity_split.py CapacityExam1.
"""
import argparse
from hashlib import sha256
import json
import re

from wpk2_recalibrated_audit import BASE, blocks, check, compact, manifest, session


REFERENCES = {
    'HybridDev2': ('pilot', 593704128, 9, 200),
    'CalDev1': ('pilot', 87934125, 8, 200),
    'FullExam1': ('holdout', 156874093, 18, 400),
}
OTHERS = (3, 4, 5, 6, 7, 8, 0, 1)
CHANGED = (0, 2, 4, 6)
FIRST = 101


def change(before, after):
    return {'from': before, 'to': after, 'first': FIRST}


SCHEDULES = {
    'Known': [change('nit', 'maniac'), 'guide_draw', change('nit', 'maniac'), 'trap',
              change('nit', 'maniac'), 'fit', change('nit', 'maniac'), 'station'],
    'Unseen': [change('guide', 'lag'), 'odd', change('lag', 'short'), 'guide',
               change('short', 'pressure'), 'lag', change('pressure', 'guide'), 'short'],
}
LINEUPS = {label: ['equity_tight' if i in CHANGED else role for i, role in enumerate(roles)]
           for label, roles in SCHEDULES.items()}


def references(used):
    prior = {}
    for name, design in REFERENCES.items():
        folder = BASE/name
        cfg, result = manifest(folder)
        check((cfg['phase'], cfg['seed'], cfg['blocks'], cfg['hands']) == design,
              name+' reference design')
        start = len(used)
        # blocks() checks each sequence digest against the reconstructed 23 cards
        # per hand and rejects duplicate deals anywhere in the shared set.
        for _ in blocks(folder, cfg, result, used):
            pass
        prior[name] = len(used)-start
        check(prior[name] == cfg['blocks']*cfg['hands'], name+' incomplete reference')
    return prior


def routes(b, panel, row):
    rot = b % 9
    hero = (rot+2) % 9
    label = panel['label']
    where = f'block {b} {label}'
    lineup = LINEUPS[label]
    roster = {str(identity): lineup[(i+b) % 8] for i, identity in enumerate(OTHERS)}
    check(panel['roster']['byId'] == roster and panel['roster']['depths'] in (None, [100]*9),
          where+' opponent roster')
    adapters = row['stats']['adapters']
    check(list(adapters) == [str(hero)], where+' hero seat')
    obs = adapters[str(hero)]
    check(obs['seat'] == hero and obs['hands'] == len(row['ledger']) and
          obs['decisions'] == len(row['times']), where+' observer')
    slots = {seat: (OTHERS.index((seat-rot) % 9)+b) % 8 for seat in range(9) if seat != hero}
    counts = {str(i): {'from': 0, 'to': 0} for i in CHANGED}
    for hand, entry in enumerate(row['ledger'], 1):
        for seat, _ in entry['request']['actions']:
            if seat != hero and slots[seat] in CHANGED:
                counts[str(slots[seat])]['from' if hand < FIRST else 'to'] += 1
    check(counts == obs['routed'] and all(min(v.values()) > 0 for v in counts.values()),
          where+' switch routing')
    return len(counts)


def audit(folder):
    cfg, result = manifest(folder)
    check(cfg['phase'] == 'holdout' and cfg['seed'] == 891275316 and cfg['blocks'] == 18 and
          cfg['hands'] == 200 and cfg['rotations'] == 1 and cfg['switch_at'] == FIRST-1 and
          cfg['room_ids'] == [0] and cfg['depth_bb'] == 100 and cfg['balance'] == 'carry' and
          cfg['history'] == 'ledger' and list(cfg['arms']) == ['active'] and
          cfg['lineups'] == list(SCHEDULES) and cfg['custom'] == LINEUPS, 'capacity design')
    extension = json.loads((folder/'plan.json').read_bytes())['extension']
    check(extension['schedules'] == SCHEDULES, 'opponent schedules')
    used = set()
    prior = references(used)
    start = len(used)
    fingerprint = sha256()
    verified = matched = switches = 0
    for b, panels, deals, digest in blocks(folder, cfg, result, used):
        fingerprint.update(''.join(deals).encode())
        for panel in panels:
            row = panel['results']['active'][0]
            verified += len(session(row, panel, cfg, b % 9, deals, digest))
            switches += routes(b, panel, row)
        matched += 1
    distinct = len(used)-start
    check(distinct == 3600 and verified == result['verified'] == 7200 and
          matched == 18 and switches == 144, 'incomplete paired examination')
    return dict(planHash=result['planHash'], distinctDeals=distinct, disjointFrom=prior,
                blocks=cfg['blocks'], matchedPanels=matched, verified=verified,
                switchHand=FIRST, changedSeatsPerPanel=len(CHANGED), checkedSwitches=switches,
                dealDigest=fingerprint.hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name')
    name = parser.parse_args().name
    check(re.fullmatch(r'[a-zA-Z][a-zA-Z0-9_-]{0,39}', name), 'expected a local experiment name')
    print(compact(audit(BASE/name)))
