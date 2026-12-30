"""Self-contained public forecast regression. No PHH files are read."""
import math
from pathlib import Path
import subprocess

exe=Path(__file__).resolve().parents[1]/'build/wpk2_predict'
def line(index=0,mask=511,shift=0,alt=False):
    end='2 0 '+' '.join('%s -1'%k for k in [3,4,5,6,7,8,0,1]) if alt else ' '.join(
        '%s -1'%k for k in [2,3,4,5,6,7,8,0])
    return f'{index} 0 {mask} {shift} 3 6 '+'600 '*9+end
def run(rows):
    text=subprocess.check_output([exe],input='\n'.join(rows)+'\n',text=True)
    return [[float(z) for z in x.split()] for x in text.splitlines()]
def same(a,b):
    assert math.isclose(a,b,abs_tol=1e-8), (a,b)
if __name__=='__main__':
    first=[line(mask=0)]+[line()]*9
    raw=run(first)[0]
    assert raw[:6]==[0,10,0,0,0,0] and len(raw)==28
    after=run(first+[line()])[0]
    assert after[:5]==[0,11,0,8,8]
    same(after[6],after[11])
    same(after[8],-8*math.log(4.55/7))
    same(after[10],after[8])
    n=sum(.976**i for i in range(10))
    same(after[9],-8*math.log((4.55+n)/(7+n)))
    same(after[7],(7*after[6]+after[8])/8)
    group=run(first+[line(),line(mask=0),line()])[0]
    assert group[2]==0 and group[3:]==after[3:]
    broken=line().rsplit(' ',2)[0]
    group=run(first+[broken,line()])[0]
    assert group[:5]==[0,11,1,0,0]
    only=run(first+[line(mask=1<<2)])[0]
    assert only[:5]==[0,11,0,1,0]
    group=run(first+[line(),line(index=1,mask=0)])
    assert group[0]==after and group[1][:5]==[1,1,0,0,0]
    many=run([line(mask=0)]+[line()]*27)[0]
    assert many[4]==120 and many[16]==24
    # Moving the button adds the unobserved BB to the next prediction.
    many=run([line(mask=0)]+[line()]*9+[line(shift=1)])[0]
    assert many[:5]==[0,11,0,8,8]
    same(many[6],(7*after[6]+after[8])/8)
    print('PASS chronological observation, decay, matched seats, rotation, reset, bins, illegal public line')

