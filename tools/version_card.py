#!/usr/bin/env python3
"""Create or catalogue immutable local releases. No Git refs or remote writes."""
import argparse
from pathlib import Path
import json
from zipfile import ZipFile

import scorecard as bench
import scenarios
from scenarios import FIRST, number
import version_archive as archive
from evaluate import require, unique_object
from league import save

ROOT=bench.ROOT
UPSTREAM=dict(repo_id='christianengel/river-hunl-rnad-v3',
              revision='ccbcf991fed64d8834e969f38b323660f5677890',
              path='onnx/rnad_v3_45b.onnx',
              sha256='6477e8e723ae38543c3f6135b77e55a8742da15f7e855ba187c792bb7ca98ad5')


def check_lineage(tag,parent,scenario=None,players=None,rules=None):
    number(tag)
    # A fully qualified hu100 ID already fixes the protocol. Any added
    # constraints must agree before a local build or snapshot can be created.
    require(scenario is None or scenario=='hu100','only hu100 can be frozen')
    require((players is None)==(rules is None),'supply --players and --rules together')
    if players is None:
        players,rules=scenarios.HU100['players'],bench.RULES
    if tag==FIRST:
        require(parent is None,'the first release has no parent')
    else:
        require(parent and number(parent)<number(tag),'specify a lower parent release')
    scenarios.resolve(players,rules,parent,ROOT/'versions')


def catalogue(tag, title, parent, notes):
    check_lineage(tag,parent)
    path,inventory=archive.destinations(tag)
    folder=inventory.parent
    require(not (folder/'README.md').exists() and not (folder/'release.json').exists(),
            'existing release, edit README.md for documentation only')
    meta=scenarios.read(inventory)
    scenarios.check_rules(meta)
    require(meta['name']==tag and meta['rebuild_verified'] is True,'unverified source')
    archive.read_bundle(path,meta)
    with ZipFile(path) as z:
        v=json.loads(z.read('version.json'),object_pairs_hook=unique_object)
    scenarios.check_rules(v)
    require(v['schema']==bench.SCHEMA and v['mode'] in bench.MODES,'wrong snapshot protocol or mode')
    weights=v['files'][bench.MODEL]
    spec=dict(id=tag,version='.'.join(map(str,number(tag))),title=title,parent=parent,
              scenario='hu100',players=2,
              created=v['created'],mode=v['mode'],rules=v['rules'],
              engine_sha256=v['files'][bench.ENGINE],model_sha256=weights,
              archive_sha256=meta['sha256'],inventory_sha256=bench.digest(inventory),
              upstream_before_compaction=UPSTREAM if weights==bench.BASE else None)
    body=f"""# {tag} · {title}

| 属性 | 固定值 |
| --- | --- |
| 版本 | {spec['version']} |
| 场景 | 双人单挑 100 BB（hu100） |
| 父版本 | {parent or '首版'} |
| 策略模式 | {v['mode']} |
| 牌局协议 | {v['rules']} |
| 引擎 SHA-256 | `{spec['engine_sha256']}` |
| 实际权重 SHA-256 | `{weights}` |

[版本身份](release.json) · [离线包清单](archive.json) · [管理及恢复方法](../README.md)

{notes.strip()}
"""
    save(folder/'release.json',spec)
    with (folder/'README.md').open('x') as f:
        f.write(body)
    print(folder/'README.md')


def main():
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument('id')
    cli.add_argument('--parent')
    cli.add_argument('--scenario', help='expected strategy series')
    cli.add_argument('--players',type=int,help='number dealt in, requires --rules')
    cli.add_argument('--rules',help='exact protocol ID, requires --players')
    cli.add_argument('--title',required=True)
    cli.add_argument('--notes',required=True,type=Path,
                     help='Markdown body with purpose, changes, weights, evidence and limits')
    cli.add_argument('--mode',choices=sorted(bench.MODES))
    cli.add_argument('--model',type=Path)
    cli.add_argument('--existing',action='store_true',help='catalogue an already verified archive')
    a=cli.parse_args()
    check_lineage(a.id,a.parent,a.scenario,a.players,a.rules)
    require(a.title.strip() and '\n' not in a.title and '\r' not in a.title, 'invalid title')
    notes=a.notes.read_text()
    require(notes.strip(),'empty release notes')
    if a.existing:
        require(not a.mode and not a.model,'existing archive already fixes model and mode')
    else:
        require(a.mode is not None,'supply the exact --mode')
        path,inventory=archive.destinations(a.id)
        require(not path.exists() and not inventory.parent.exists(), 'id already used')
        bench.freeze(a.id,a.mode,a.model or ROOT/bench.OPPONENT)
        archive.pack(a.id,ROOT)
    catalogue(a.id,a.title,a.parent,notes)


if __name__=='__main__':
    main()
