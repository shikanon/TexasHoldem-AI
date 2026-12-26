#!/usr/bin/env python3
"""Wrap an existing verified ZIP with its offline restore tool and version card."""
import argparse
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

import version_archive as va


def package(tag, reports):
    payload,inventory=va.destinations(tag)
    card=inventory.parent
    meta=json.loads(inventory.read_bytes())
    spec=json.loads((card/'release.json').read_bytes())
    va.require(spec['id']==meta['name']==tag and spec['inventory_sha256']==va.fingerprint(inventory)
               and spec['archive_sha256']==meta['sha256'],'wrong release identity')
    va.read_bundle(payload,meta)
    files=[inventory,card/'release.json',card/'README.md',card.parent/'README.md',
           va.ROOT/'tools/version_archive.py']
    for name in reports:
        va.require(name==Path(name).name and Path(name).suffix in ('.md','.json'),'expected report filename')
        files.append(va.safe_file(va.ROOT,'reports/'+name))
    va.require(len(set(files))==len(files),'duplicate report')
    out=payload.with_name(tag+'-portable.zip')
    note=f"""# {tag} 离线恢复

在 Mac 上解压外层包后，在本目录运行。Python 3.10 或更新版本即可；
仅在另行重编译时需要开发工具。目标目录 restored 必须尚不存在。

```bash
python3 -B tools/version_archive.py verify {tag} --archive payload/{tag}.zip
python3 -B tools/version_archive.py restore {tag} restored --archive payload/{tag}.zip
cd restored
build/hu analyze --model candidate/river-compact.onnx --mode {spec['mode']} --hand AhKd --seed 111
```

归档引擎面向 {meta['system']} {meta['machine']}。不要单独解压内部 ZIP，恢复程序会重建去重文件和执行权限。
版本说明见 versions/{tag}/README.md。附带报告供回顾，部分仓库相对链接只在完整仓库中有效。
没有打包外部 CFR 权重、Python 虚拟环境、Slumbot 服务器或账户。恢复基础引擎不需要它们。

内部 ZIP 的 SHA-256 为 `{spec['archive_sha256']}`。
"""
    with ZipFile(out,'x') as z:
        z.write(payload,'payload/'+payload.name,compress_type=ZIP_STORED)
        z.writestr('RESTORE.md',note,compress_type=ZIP_DEFLATED)
        for path in files:
            z.write(path,str(path.relative_to(va.ROOT)),compress_type=ZIP_DEFLATED)
    with ZipFile(out) as z, z.open('payload/'+payload.name) as f:
        va.require(va.digest(f)==spec['archive_sha256'] and z.testzip() is None,'bundle verification failed')
    checksum=va.fingerprint(out)
    with out.with_suffix('.zip.sha256').open('x') as s:
        print(checksum, ' '+out.name,file=s)
    print(out,checksum)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('name')
    parser.add_argument('--report',action='append',default=[])
    args=parser.parse_args()
    package(args.name,args.report)
