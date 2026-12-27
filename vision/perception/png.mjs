// Allow only bounded, non-interlaced 8-bit RGB(A) PNGs. Never evaluate browser
// code to read a pixel. PNGs from recordings receive the same integrity checks.
import {inflateSync,crc32} from 'node:zlib'

function invalid(){ throw Error('invalid PNG') }
export function decode(bytes,expectedWidth=1440,expectedHeight=900) {
  const b=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes)
  if(b.length<45||b.length>16*1024*1024||b.readBigUInt64BE()!==0x89504e470d0a1a0an)invalid()
  const w=b.readUInt32BE(16),h=b.readUInt32BE(20),n=b[25]===2?3:b[25]===6?4:0
  if(!n||w!==expectedWidth||h!==expectedHeight||w*h>6_000_000||b[24]!==8||b[26]||b[27]||b[28])invalid()
  let p=8,end=false
  const chunks=[]
  while(p+12<=b.length) {
    const len=b.readUInt32BE(p),kind=b.toString('ascii',p+4,p+8)
    if(end||p+12+len>b.length||crc32(b.subarray(p+4,p+8+len))!==b.readUInt32BE(p+8+len)) invalid()
    if(p===8&&(kind!=='IHDR'||len!==13))invalid()
    if(kind==='IDAT')chunks.push(b.subarray(p+8,p+8+len))
    if(kind==='IEND')end=true
    p+=len+12
  }
  if(!end||p!==b.length||!chunks.length)invalid()
  const pitch=w*n+1
  const data=inflateSync(chunks.length===1?chunks[0]:Buffer.concat(chunks),{maxOutputLength:pitch*h})
  if(data.length!==pitch*h)invalid()
  for(let i=0;i<h;i++) {
    let j=i*pitch+1
    const end=j+pitch-1,mode=data[j-1]
    if(!mode)continue
    if(mode>4)invalid()
    if(mode===1 || (!i&&mode===4)){
      for(j+=n;j<end;j++)data[j]+=data[j-n]
    }else if(mode===2) {
      if(i)for(;j<end;j++)data[j]+=data[j-pitch]
    }else {
      for(let x=0;j<end;x++,j++){
        const a=x<n?0:data[j-n],b=i?data[j-pitch]:0
        if(mode===3){data[j]+=(a+b)>>1;continue}
        const c=x<n?0:data[j-pitch-n]
        const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c)
        data[j]+=pa<=pb&&pa<=pc?a:pb<=pc?b:c
      }
    }
  }
  if(n===4)for(let y=0;y<h;y++)for(let j=y*pitch+4;j<(y+1)*pitch;j+=4)
    if(data[j]!==255)throw Error('transparent frame')
  return {data,w,h,pitch,n}
}
