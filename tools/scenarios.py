#!/usr/bin/env python3
"""Read-only strategy selection by exact player count, rules and optional version."""
import argparse
import json
from pathlib import Path
import re

import scorecard as bench
from evaluate import require, unique_object

VERSIONS = Path(__file__).resolve().parents[1] / 'versions'
FIRST = 'hu100-v1'
# Each supported engine needs an explicit rules contract. A new JSON row alone
# must never make a multiplayer game runnable with the two-player engine.
HU100 = dict(players=2, game='nlhe-cash', rules='HU100-50-100-0-0-v1',
             stack_bb=100, blinds=[50, 100], reset_each_hand=True, rake_bps=0, ante=0)


def read(path):
    require(path.is_file() and not path.is_symlink(), 'missing or linked file: '+str(path))
    return json.loads(path.read_bytes(), object_pairs_hook=unique_object)


def number(tag):
    if tag == FIRST:
        return (1, 0, 0)
    require(isinstance(tag, str) and len(tag) <= 80, 'invalid release ID')
    match = re.fullmatch(r'hu100-v([1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)', tag)
    require(match and tag != 'hu100-v1.0.0',
            'only hu100-vMAJOR.MINOR.PATCH is enabled, 1.0.0 is reserved as hu100-v1')
    return tuple(map(int, match.groups()))


def check_rules(data):
    """Also check explicit fields on metadata that already contains a rules ID."""
    require(data.get('rules') == HU100['rules'] and data.get('scenario', 'hu100') == 'hu100',
            'wrong scenario or rules for HU100')
    for key, expected in HU100.items():
        if key in data:
            require(json.dumps(data[key]) == json.dumps(expected), 'wrong HU100 '+key)


def profiles(root=VERSIONS):
    doc = read(root/'scenarios.json')
    require(doc['schema'] == 'holdem-scenarios-v1', 'unknown catalogue schema')
    entries = doc['scenarios']
    active = entries['hu100']
    require(bench.RULES == HU100['rules'] and active['status'] == 'active'
            and active['permanent_baseline'] == FIRST and HU100.keys() <= active.keys(),
            'invalid HU100 protocol or baseline')
    check_rules(active)
    require(bench.digest(root/FIRST/'release.json') == active['baseline_release_sha256'],
            'permanent HU100 release changed')
    for key, row in entries.items():
        if key != 'hu100':
            count = row['players']
            require(type(count) is int and count >= 3 and key == f'{count}max'
                    and row == dict(status='planned', players=count, rules=None, permanent_baseline=None),
                    'multiplayer series must remain unassigned until implemented')
    return entries


def release(tag, root=VERSIONS):
    """Check every parent back to the pinned original, even for a named candidate."""
    requested = tag
    while True:
        version = number(tag)
        folder = root/tag
        require(not folder.is_symlink(), 'linked release directory')
        card = read(folder/'release.json')
        check_rules(card)
        if tag != FIRST:
            require('scenario' in card and 'players' in card, 'missing release scenario')
        require(card['id'] == tag and card['version'] == '.'.join(map(str, version))
                and card['mode'] in bench.MODES, 'wrong release ID, version or mode')
        path = folder/'archive.json'
        inventory = read(path)
        check_rules(inventory)
        files = inventory['files']
        for key in ('engine_sha256', 'model_sha256', 'archive_sha256', 'inventory_sha256'):
            require(re.fullmatch('[a-f0-9]{64}', card[key]), 'invalid digest: '+key)
        require(inventory['name'] == tag and inventory['rebuild_verified'] is True
                and inventory['mode'] == card['mode'] and inventory['schema'] == 'hu100-offline-zip-v1'
                and card['inventory_sha256'] == bench.digest(path)
                and card['archive_sha256'] == inventory['sha256']
                and card['engine_sha256'] == files[bench.ENGINE]['sha256']
                and card['model_sha256'] == files[bench.MODEL]['sha256'],
                'inconsistent archive inventory: '+tag)
        if tag == requested:
            result = card
        if tag == FIRST:
            require(card['parent'] is None and card['mode'] == 'base', 'invalid baseline')
            return result
        tag = card['parent']
        require(number(tag) < version, 'parent must be an earlier HU100 release')


def resolve(players, rules, version=None, root=VERSIONS):
    rows = profiles(root)
    matches = [key for key, row in rows.items() if row['status'] == 'active'
               and type(players) is int and row['players'] == players and row['rules'] == rules]
    require(len(matches) == 1, 'no unique active strategy for those players and rules')
    key = matches[0]
    baseline = rows[key]['permanent_baseline']
    card = release(baseline if version is None else version, root)
    return dict(card, scenario=key, players=players, permanent_baseline=baseline)


def check(root=VERSIONS):
    rows = profiles(root)
    tags = sorted((p.parent.name for p in root.glob('*/release.json')), key=number)
    for tag in tags:
        release(tag, root)
    return dict(verified=True, scenarios=rows, versions=tags)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='action', required=True)
    commands.add_parser('list', help='list active and planned scenarios')
    commands.add_parser('check', help='verify registrations and inventory hashes without archives')
    query = commands.add_parser('resolve', help='select the permanent baseline or an explicit version')
    query.add_argument('--players', required=True, type=int)
    query.add_argument('--rules', required=True)
    query.add_argument('--version')
    args = parser.parse_args()
    try:
        if args.action == 'list':
            data = profiles()
        elif args.action == 'check':
            data = check()
        else:
            data = resolve(args.players, args.rules, args.version)
    except (KeyError, TypeError, ValueError, OSError) as exc:
        parser.error(str(exc))
    print(json.dumps(data, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
