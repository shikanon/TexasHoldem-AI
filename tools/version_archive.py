#!/usr/bin/env python3
"""Pack, verify and restore a scorecard snapshot with its offline engine source.

The SHA-256 inventory under versions/ belongs in source control. Keep the ZIP
separately. Verification and restoration require only Python's standard library
and never run code from the archive. Pack runs the local, trusted Makefile in a
temporary directory and requires a byte-identical engine from the source copy.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import platform
import re
import shutil
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = 'hu100-offline-zip-v1'
ENGINE, MODEL, BASE = 'build/hu', 'candidate/river-compact.onnx', '.local/models/river-compact.onnx'
ORT = '.local/onnx/lib/libonnxruntime.1.dylib'
LINKER = '.local/onnx/lib/libonnxruntime.dylib'
LICENSES = ['.local/onnx/LICENSE', '.local/models/LICENSE', 'third_party/nlohmann-json-LICENSE.txt']
# Never traverse the live tools symlink, Git metadata, caches, logs or sessions.
# Review additions to these directories before expanding the release inventory.
TOOLS = """benchmark.py benchmark_trainer.py benchmark_trainer_rules.mjs cfr_breakdown.py
cfr_bridge.py cfr_cache.py cfr_compare.py cfr_download.py cfr_exact.py cfr_match.py
compact.sh compact_onnx.py evaluate.py league.py measure_core.cpp measure_io.py
mine.cpp performance_gate.py river_audit.cpp scorecard.py setup_json.sh setup_model.py
summarize_trainer_rules.py portable_release.py version_archive.py version_card.py
slumbot_match.py slumbot_player.cpp slumbot_report.py slumbot_segments.py scenarios.py import_reference.py
defense_holdout.py defense_validation.py defense_recheck.py river_sample.cpp river_sample.py river_sample_report.py
defense_offline.cpp defense_offline.py cache_soak.py memory_compare.py range_memory.cpp range_memory.py
strength_review.py mix_terminal.py mix_study.py mix_audit.cpp paired_cfr.py cfr_pool.py plan_audit.cpp plan_study.py
expanded_audit.cpp expanded_study.py plan_fixed.cpp plan_match.py open_guard_dump.cpp open_guard_bound.py
river_stress.cpp river_stress.py range_panel.cpp range_panel.py multi_audit.cpp multi_audit.py
multi_evidence.py slumbot_multi.cpp slumbot_pair16.py""".split()
TESTS = """cfr_cache_test.py cfr_deals.cpp cfr_exact_test.py cfr_menu.cpp cfr_menu_probability.py
cfr_menu_test.py controller_test.cpp evaluate_test.py game_test.cpp lbr_test.cpp mine_test.py
performance_gate_test.py river_audit_ranges.cpp river_audit_ranges.json river_audit_verify.cpp
river_test.cpp scorecard_test.py small_games.cpp solver_test.cpp system_test.py verify_cfr_match.py
verify_onnx.py verify_open_spiel.py verify_trainer.py version_archive_test.py version_card_test.py
import_reference_test.py defense_test.py defense_fixtures.cpp defense_spots.json defense_validation_test.py river_reach.cpp river_sample_test.py scenarios_test.py
slumbot_player_test.py slumbot_policy_replay.py slumbot_replay.py slumbot_report_test.py slumbot_segments_test.py
defense_offline_test.py memory_compare_test.py strength_review_test.py mix_study_test.py cfr_pool_test.py plan_match_test.py expanded_study_test.py
opening_guard_test.cpp river_stress_test.py range_panel_test.py multi_range_test.cpp slumbot_pair16_test.py""".split()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def component(name):
    require(re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,79}', name), 'invalid version')
    return name


def member(name):
    parts = name.split('/')
    require(all(re.fullmatch(r'[A-Za-z0-9_.+-]+', p) and p.casefold() not in ('.', '..', '.git')
                for p in parts), 'unsafe path in archive')
    return name


def digest(stream):
    h = sha256()
    for chunk in iter(lambda: stream.read(1 << 20), b''):
        h.update(chunk)
    return h.hexdigest()


def fingerprint(path):
    with path.open('rb') as f:
        return digest(f)


def safe_file(root, key):
    path = root / member(key)
    require(path.is_file() and path.resolve() == root.resolve()/key, 'not a regular source: '+key)
    return path


def destinations(name):
    component(name)
    return (ROOT/'.local/releases'/name/(name+'.zip'), ROOT/'versions'/name/'archive.json')


def read_bundle(archive, meta, output=None):
    """Validate even if a foreign zip has ambiguous names or embedded links."""
    require(meta['schema']==SCHEMA, 'unknown schema')
    files = meta['files']
    require({ENGINE, MODEL, BASE, ORT, LINKER, 'version.json', *LICENSES} <= set(files),
            'incomplete inventory')
    for path in files:
        member(path)
    require(len({p.casefold() for p in files})==len(files), 'case collision')
    for p in files:
        parent = Path(p).parent
        while parent != Path('.'):
            require(str(parent) not in files, 'file and directory share a name')
            parent = parent.parent
    entries = {p for p, item in files.items() if 'copy' not in item}
    with archive.open('rb') as stream:
        require(archive.stat().st_size==meta['bytes'] and digest(stream)==meta['sha256'],
                'archive size or SHA-256 mismatch')
        stream.seek(0)
        with ZipFile(stream) as z:
            require(len(z.infolist())==len(entries) and set(z.namelist())==entries,
                    'unexpected, missing or duplicate ZIP members')
            for info in z.infolist():
                key = member(info.filename)
                require(info.orig_filename==key and stat.S_ISREG(info.external_attr >> 16),
                        'ambiguous or non-file ZIP member')
                require(info.file_size==files[key]['bytes'], 'wrong member size')
                with z.open(info) as f:
                    require(digest(f)==files[key]['sha256'], 'wrong member SHA-256: '+key)
            version = json.loads(z.read('version.json'))
            require(version['name']==meta['name'] and version['mode']==meta['mode'] and
                    version['rules']==meta['rules'] and set(version['files'])=={ENGINE, MODEL, BASE, ORT}
                    and all(files[k]['sha256']==v for k,v in version['files'].items()),
                    'wrong snapshot identity')
            for key in files.keys()-entries:
                src = files[key]['copy']
                require(src in entries and {BASE:MODEL, LINKER:ORT}.get(key)==src and
                        files[key]==dict(files[src], copy=src), 'invalid deduplication record')
            if output is None:
                return
            # No extractall, chmod from untrusted bits, or link creation.
            output.mkdir(parents=True, exist_ok=False)
            for key in sorted(entries):
                target = output/key
                target.parent.mkdir(parents=True, exist_ok=True)
                with z.open(key) as source, target.open('xb') as out:
                    shutil.copyfileobj(source, out)
                if key==ENGINE or key.endswith('.sh'):
                    target.chmod(0o755)
            for key in files.keys()-entries:
                target = output/key
                target.parent.mkdir(parents=True, exist_ok=True)
                with (output/files[key]['copy']).open('rb') as source, target.open('xb') as out:
                    shutil.copyfileobj(source, out)
            for key,item in files.items():
                require(fingerprint(safe_file(output,key))==item['sha256'], 'restore mismatch: '+key)


def inputs(snapshot, source):
    sources = ['Makefile', '.local/include/nlohmann/json.hpp', *LICENSES]
    sources += ['versions/scenarios.json', 'versions/hu100-v1/release.json',
                'versions/hu100-v1/hu100-v1-portable.zip.sha256',
                'versions/hu100-v1.1.0/release.json', 'versions/hu100-v1.1.0/archive.json',
                'versions/hu100-v1.1.0/hu100-v1.1.0-portable.zip.sha256',
                'versions/hu100-v1.2.0/release.json', 'versions/hu100-v1.2.0/archive.json',
                'versions/hu100-v1.2.0/hu100-v1.2.0-portable.zip.sha256',
                'versions/hu100-v1.3.0/release.json', 'versions/hu100-v1.3.0/archive.json',
                'versions/hu100-v1.3.0/hu100-v1.3.0-portable.zip.sha256',
                'versions/hu100-v1.3.1/release.json', 'versions/hu100-v1.3.1/archive.json',
                'versions/hu100-v1.3.1/hu100-v1.3.1-portable.zip.sha256',
                'versions/hu100-v1.4.0/release.json', 'versions/hu100-v1.4.0/archive.json',
                'versions/hu100-v1.4.0/hu100-v1.4.0-portable.zip.sha256',
                'versions/hu100-v1.5.0/release.json', 'versions/hu100-v1.5.0/archive.json',
                'versions/hu100-v1.5.0/hu100-v1.5.0-portable.zip.sha256',
                'reports/hu100-v1-manifest.json',
                'versions/hu100-v1/archive.json', 'third_party/onnxruntime-1.30.0-ThirdPartyNotices.txt']
    sources.extend('tools/'+s for s in TOOLS)
    sources.extend('tests/'+s for s in TESTS)
    for pattern in ('src/*.cpp','include/hu/*.hpp','.local/onnx/include/*.h'):
        sources += [str(path.relative_to(source)) for path in source.glob(pattern)]
    selected = {k:safe_file(source,k) for k in sources}
    selected.update({k:safe_file(snapshot,k) for k in ('version.json',ENGINE,MODEL,BASE,ORT)})
    return selected


def write_zip(path, selected, snapshot):
    # Store identical opponent/candidate weights once, and restore distinct files.
    files = {}
    with ZipFile(path, 'x') as z:
        for key,p in sorted(selected.items()):
            if key==BASE and snapshot['files'][BASE]==snapshot['files'][MODEL]:
                continue
            info = ZipInfo(member(key))
            info.compress_type = ZIP_DEFLATED
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.file_size = p.stat().st_size
            files[key] = dict(bytes=info.file_size, sha256=fingerprint(p))
            with p.open('rb') as source, z.open(info, 'w') as dest:
                shutil.copyfileobj(source,dest)
    if BASE not in files:
        files[BASE] = dict(files[MODEL], copy=MODEL)
    files[LINKER] = dict(files[ORT], copy=ORT)
    return dict(schema=SCHEMA, name=snapshot['name'], mode=snapshot['mode'], rules=snapshot['rules'],
                system=platform.system(), machine=platform.machine(), filename=path.name,
                sha256=fingerprint(path), bytes=path.stat().st_size, files=files)


def pack(name, source):
    import scorecard
    archive, record = destinations(name)
    require(not record.exists() and not archive.exists(), 'already archived, choose a new version')
    snapshot = scorecard.version(name)
    root = scorecard.VERSIONS/name
    selected = inputs(root, source.resolve())
    with TemporaryDirectory(prefix='hu100-archive-') as td:
        work = Path(td)
        payload = work/archive.name
        meta = write_zip(payload,selected,snapshot)
        extracted = work/'selftest'
        read_bundle(payload,meta,extracted)
        subprocess.run(['make','-s','-B','-j3','build/hu'],cwd=extracted,check=True)
        require(fingerprint(extracted/ENGINE)==snapshot['files'][ENGINE],
                'source did not reproduce frozen binary; recover matching source and toolchain')
        for key, expected in snapshot['opponent_sources'].items():
            require(fingerprint(safe_file(extracted,key))==expected, 'opponent drift: '+key)
        meta['rebuild_verified'] = True
        archive.parent.mkdir(parents=True,exist_ok=True)
        record.parent.mkdir(parents=True,exist_ok=True)
        with payload.open('rb') as f, archive.open('xb') as out:
            shutil.copyfileobj(f,out)
        require(fingerprint(archive)==meta['sha256'],'stored archive changed')
        with record.open('x') as f:
            json.dump(meta, f, sort_keys=True, indent=2)
            f.write('\n')
    print(record)
    return meta


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    sub = cli.add_subparsers(dest='cmd',required=True)
    create = sub.add_parser('pack')
    create.add_argument('name')
    create.add_argument('--source', type=Path, default=ROOT,
                        help='trusted matching checkout with installed build headers')
    for command in ('verify','restore'):
        p = sub.add_parser(command)
        p.add_argument('name')
        p.add_argument('--archive',type=Path,help='offline ZIP after moving the package')
        if command=='restore':
            p.add_argument('directory',type=Path,help='new, unused destination')
    args = cli.parse_args()
    path, record = destinations(args.name)
    if args.cmd=='pack':
        meta = pack(args.name,args.source)
    else:
        meta = json.loads(record.read_text())
        require(meta['name']==args.name,'wrong release record')
        path = args.archive or path
        read_bundle(path,meta,getattr(args,'directory',None))
    print(json.dumps(dict(version=args.name, archive=str(path), bytes=meta['bytes'],
                          sha256=meta['sha256'], files=len(meta['files']), verified=True)))


if __name__=='__main__':
    try:
        main()
    except (OSError,ValueError,KeyError,subprocess.CalledProcessError,BadZipFile) as exc:
        sys.exit(str(exc))
