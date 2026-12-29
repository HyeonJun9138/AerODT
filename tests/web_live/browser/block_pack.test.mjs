import test from 'node:test';
import assert from 'node:assert/strict';
import {halved,packLevel,packPicture,upsideDown} from '../../../visualization/web/block_pack.js';

// What a graphics card reads out of the blocks.
function unpack(blocks,size){
  const out=new Float32Array(size*size*4),across=Math.max(1,size>>2),view=new DataView(blocks.buffer,blocks.byteOffset);
  for(let v=0;v<across;v++)for(let u=0;u<across;u++){
    const o=(v*across+u)*16,a0=blocks[o],a1=blocks[o+1];
    let bits=0n;for(let i=5;i>=0;i--)bits=bits<<8n|BigInt(blocks[o+2+i]);
    const w0=view.getUint16(o+8,true),w1=view.getUint16(o+10,true),codes=view.getUint32(o+12,true);
    const wide=w=>[(w>>11)*255/31,(w>>5&63)*255/63,(w&31)*255/31],c0=wide(w0),c1=wide(w1);
    for(let i=0;i<16;i++){
      const x=u*4+(i&3),y=v*4+(i>>2);if(x>=size||y>=size)continue;
      const k=codes>>>2*i&3,t=k===0?0:k===1?1:(k-1)/3,at=(y*size+x)*4;
      for(let c=0;c<3;c++)out[at+c]=c0[c]+(c1[c]-c0[c])*t;
      const code=Number(bits>>BigInt(3*i)&7n);
      out[at+3]=a0>a1?code===0?a0:code===1?a1:((8-code)*a0+(code-1)*a1)/7:code===0?a0:code===1?a1:code<6?((6-code)*a0+(code-1)*a1)/5:code===6?0:255;
    }
  }
  return out;
}
// A green pitch with white lines over open ground, softly edged, as places_paint.js draws one.
function pitch(size){
  const pixels=new Uint8Array(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const at=(y*size+x)*4,edge=Math.min(x-size*.2,size*.8-x,y-size*.2,size*.8-y),line=Math.max(0,1-Math.abs(edge-6)/1.2,1-Math.abs(x+y*.3-size*.6)/1.1);
    const share=Math.min(1,line*(edge>5?1:0));
    [92,122,66].forEach((v,k)=>{pixels[at+k]=v+(224-v)*share+((x*7+y*13)%5);});
    pixels[at+3]=Math.max(0,Math.min(1,edge/3+.5))*235;
  }
  return pixels;
}

test('a painted square comes out of its blocks as it went in',()=>{
  const size=128,pixels=pitch(size),read=unpack(packLevel(pixels,size),size);
  let colour=0,cover=0,count=0;
  for(let i=0;i<size*size;i++){
    cover=Math.max(cover,Math.abs(read[4*i+3]-pixels[4*i+3]));
    if(pixels[4*i+3]<200)continue;
    count++;for(let k=0;k<3;k++)colour+=(read[4*i+k]-pixels[4*i+k])**2/3;
  }
  assert.ok(Math.sqrt(colour/count)<4,'colour off by '+Math.sqrt(colour/count));
  assert.ok(cover<=20,'cover off by '+cover);
});

test('plain blocks keep their colour, and open ground stays open',()=>{
  const plain=new Uint8Array(64);for(let i=0;i<16;i++)plain.set([180,178,172,255],4*i);
  const read=unpack(packLevel(plain,4),4);
  [180,178,172,255].forEach((v,k)=>assert.ok(Math.abs(read[k]-v)<=4));
  assert.ok(unpack(packLevel(new Uint8Array(64),4),4).every(v=>v===0));
});

test('every level down to one pixel, a third more than the first',()=>{
  const levels=packPicture(pitch(64),64);
  assert.deepEqual(levels.map(l=>l.length),[4096,1024,256,64,16,16,16]);
  const half=halved(Uint8Array.from([0,0,0,0,4,4,4,4,8,8,8,8,12,12,12,12]),2);
  assert.deepEqual([...half],[6,6,6,6]);
});

test('rows are turned over where they lie',()=>{
  assert.deepEqual([...upsideDown(Uint32Array.of(1,2,3,4,5,6),2)],[5,6,3,4,1,2]);
});
