#!/usr/bin/env python3
"""Import the frozen hu100-v1 scorecard reference from a local portable ZIP, offline."""
import argparse
from contextlib import ExitStack
import json
import os
from pathlib import Path
import shutil
import stat
from tempfile import TemporaryDirectory
from zipfile import BadZipFile, ZipFile

import scenarios
import scorecard as bench
import version_archive as archive
from evaluate import require

TAG = scenarios.FIRST
PORTABLE = TAG + '-portable.zip'
SNAPSHOT_FILES = ('version.json', bench.ENGINE, bench.MODEL, bench.OPPONENT, bench.ORT)


def member(bundle, name, size):
    matches = [info for info in bundle.infolist() if info.filename == name]
    require(len(matches) == 1, 'missing or duplicate portable member: '+name)
    info = matches[0]
    require(info.orig_filename == name and stat.S_ISREG(info.external_attr >> 16)
            and info.file_size == size, 'invalid portable member: '+name)
    return info


def verify(portable, payload):
    """Use the checkout as the trust root, never execute the supplied restore tool."""
    registry = bench.ROOT/'versions'
    scenarios.resolve(2, bench.RULES, TAG, registry)
    folder = registry/TAG
    inventory = scenarios.read(folder/'archive.json')
    checksum = archive.safe_file(folder, PORTABLE+'.sha256').read_text().split()
    with portable.open('rb') as source:
        require(checksum == [archive.digest(source), PORTABLE], 'portable SHA-256 mismatch')
        source.seek(0)
        with ZipFile(source) as bundle:
            for name in ('release.json', 'archive.json'):
                expected = (folder/name).read_bytes()
                info = member(bundle, f'versions/{TAG}/{name}', len(expected))
                require(bundle.read(info) == expected, 'portable metadata mismatch: '+name)
            info = member(bundle, f'payload/{TAG}.zip', inventory['bytes'])
            with bundle.open(info) as data, payload.open('xb') as target:
                shutil.copyfileobj(data, target)
    archive.read_bundle(payload, inventory)
    return inventory


def prepare_dir(root, path, cleanup=None):
    for part in path.relative_to(root).parts:
        root = root/part
        require(not root.is_symlink(), 'linked destination directory: '+str(root))
        if not root.exists():
            root.mkdir()
            if cleanup is not None:
                cleanup.callback(root.rmdir)
        require(root.is_dir(), 'not a directory: '+str(root))


def copy_new(data, target, cleanup):
    with target.open('xb') as output:
        cleanup.callback(target.unlink)
        shutil.copyfileobj(data, output)


def import_reference(portable):
    root = bench.ROOT
    destination = bench.VERSIONS/TAG
    if destination.exists() or destination.is_symlink():
        raise FileExistsError('refusing to replace snapshot: '+str(destination))
    require((root/'tools').is_dir() and not (root/'tools').is_symlink(), 'missing checkout tools')
    with TemporaryDirectory(prefix='hu100-reference-') as tmp, ExitStack() as cleanup:
        payload = Path(tmp)/(TAG+'.zip')
        files = verify(portable, payload)['files']
        # scorecard.version() compares the snapshot library to the checkout's
        # runtime. A fresh checkout may have none. Never replace an existing one.
        runtime = root/bench.ORT
        prepare_dir(root, runtime.parent)
        if runtime.exists() or runtime.is_symlink():
            require(not runtime.is_symlink() and runtime.is_file()
                    and bench.digest(runtime) == files[bench.ORT]['sha256'],
                    'existing ONNX Runtime does not match the reference')
        prepare_dir(root, destination.parent)
        destination.mkdir()  # Exclusive even if another importer won the race.
        cleanup.callback(destination.rmdir)
        with ZipFile(payload) as bundle:
            for key in SNAPSHOT_FILES:
                path = destination/key
                prepare_dir(destination, path.parent, cleanup)
                with bundle.open(files[key].get('copy', key)) as data:
                    copy_new(data, path, cleanup)
                require(bench.digest(path) == files[key]['sha256'], 'restored file mismatch: '+key)
        (destination/bench.ENGINE).chmod(0o755)
        link = destination/'tools'
        link.symlink_to(os.path.relpath(root/'tools', destination), target_is_directory=True)
        cleanup.callback(link.unlink)
        if not runtime.exists():
            with (destination/bench.ORT).open('rb') as data:
                copy_new(data, runtime, cleanup)
        snapshot = bench.version(TAG)
        cleanup.pop_all()
        return snapshot


def main():
    cli = argparse.ArgumentParser(description=__doc__, epilog=(
        'Verifies both ZIPs and restores .local/bench/versions/hu100-v1 without running '
        'archive code. Installs the pinned ONNX Runtime if absent. No files are replaced. '
        'Building new candidates separately requires make setup and bash tools/compact.sh.'))
    cli.add_argument('portable', type=Path, nargs='?',
                     default=bench.ROOT/'.local/releases'/TAG/PORTABLE,
                     help='local portable ZIP (default: .local/releases/hu100-v1/hu100-v1-portable.zip)')
    args = cli.parse_args()
    try:
        snapshot = import_reference(args.portable)
    except (OSError, ValueError, KeyError, TypeError, BadZipFile) as exc:
        cli.error(str(exc))
    print(json.dumps(dict(version=snapshot['name'], mode=snapshot['mode'], rules=snapshot['rules'],
                          path=str(bench.VERSIONS/TAG), verified=True)))


if __name__ == '__main__':
    main()
