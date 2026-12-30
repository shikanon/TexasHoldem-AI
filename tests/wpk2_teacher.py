"""Independent controlled simulation. No GPU, accounts or match logs."""
import json
from pathlib import Path
import subprocess
import tempfile
import struct
import math


with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    assets = work/'parents'
    subprocess.run(['python3','-B','tools/wpk9_v2/recipe.py',assets,'--frozen',
                    'b7p', 's7p', 's5'],check=True,stdout=subprocess.PIPE)
    previous = None
    for jobs in [1,2]:
        out = work/str(jobs)
        summary = json.loads(subprocess.run(['build/wpk2_teacher',out,'884103','28','2',str(jobs),'0',
                                           assets/'b7p.wpk',assets/'s7p.wpk',assets/'s5.wpk'],
                                          text=True,check=True,capture_output=True).stdout)
        assert summary['deals']==56
        assert sum(v['adopted'] for v in summary['shards'])>0
        for j,stats in enumerate(summary['shards']):
            assert not stats['limited']
            data=(out/f'part-{j}.bin').read_bytes()
            assert len(data)==stats['rows']*560
            if previous:
                assert data==(previous/f'part-{j}.bin').read_bytes()
            for row in struct.iter_unpack('<140f',data):
                target,legal,base,score=row[112:118],row[118:124],row[124:130],row[130:136]
                street,room,searched,enum=row[136:]
                assert room==0 and street in range(4) and enum<=searched
                assert all(math.isfinite(x) for x in row)
                assert abs(sum(target)-1)<1e-5 and abs(sum(base)-1)<1e-5
                assert all(0<=target[k]<=legal[k] and 0<=base[k]<=legal[k] for k in range(6))
                if not searched:
                    assert target==base
        previous=out
print('PASS deterministic, single-view teacher queries, legal masks and skipped decisions')
