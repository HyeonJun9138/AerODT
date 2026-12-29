import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CLOUD_FIELD_M,CLOUD_NOISE,CLOUD_NOISE_SMALL,cloudMap,detailNoise,shapeNoise} from '../../../visualization/web/cloud_noise.js';
import {DISC_GLSL,HEAPS_PAINT_GLSL,SHEET_PAINT_GLSL,SKY_DISC_DIP,SKY_DISC_POWER,discHeight} from '../../../visualization/web/cloud_shader.js';

const small=128,map=cloudMap(small);
// Mean step between neighbours inside the picture, and across the edge where it repeats.
function steps(data,size,channel,depth=1){
  let inside=0,n=0,seam=0,m=0;
  const at=(x,y,z)=>data[((z*size+y)*size+x)*4+channel];
  for(let z=0;z<depth;z++)for(let y=0;y<size;y++){
    for(let x=1;x<size;x++){inside+=Math.abs(at(x,y,z)-at(x-1,y,z));n++;}
    seam+=Math.abs(at(0,y,z)-at(size-1,y,z));m++;
  }
  return [inside/n,seam/m];
}
test('the grain repeats without a seam and is the same on every machine',()=>{
  const shape=shapeNoise(24),detail=detailNoise(24);
  assert.deepEqual(shapeNoise(24),shape);assert.deepEqual(cloudMap(small),map);
  for(let channel=0;channel<4;channel++){
    for(const [data,size,depth,name] of [[shape,24,24,'shape'],[map,small,1,'map'],...(channel<3?[[detail,24,24,'detail']]:[])]){
      const [inside,seam]=steps(data,size,channel,depth);
      assert.ok(seam<inside*1.6+2,`${name} ${channel}: ${seam} across the edge, ${inside} inside`);
    }
  }
  assert.equal(CLOUD_NOISE.shape**3*4<3.6e6,true,'3.5 MB on the card');
  assert.ok(CLOUD_NOISE_SMALL.shape**3*4<=1.1e6,'and 1 MB on a phone');
});
test('a cloud cover asked for is the cloud cover there is',()=>{
  // The deck and the fibres are ranked: above 1-c lies exactly c of the sheet.
  for(const channel of [1,2,3])for(const share of [.2,.6]){
    let above=0;for(let i=0;i<map.length;i+=4)if(map[i+channel]/255>1-share)above++;
    assert.ok(Math.abs(above/(map.length/4)-share)<.01);
  }
});
test('the disc holds the whole sky once, with the most room where the clouds are',()=>{
  // What skyDisc() does in the shader, and back.
  const rho=up=>Math.sqrt(Math.max(0,1-((up+SKY_DISC_DIP)/(1+SKY_DISC_DIP))**SKY_DISC_POWER));
  for(const up of [0,.02,.1,.4,.8,1])assert.ok(Math.abs(discHeight(rho(up))-up)<1e-9);
  assert.ok(rho(1)===0&&rho(0)>.95&&rho(0)<1,'the zenith in the middle, a rim to spare below the horizon');
  const width=(a,b)=>rho(Math.sin(a*Math.PI/180))-rho(Math.sin(b*Math.PI/180));
  assert.ok(width(0,10)>1.8*width(40,50));
  assert.match(DISC_GLSL,/vec2 skyDisc\(vec3 dir\)/);
  assert.doesNotMatch(DISC_GLSL,/atan|acos/,'no seam at any bearing');
});
for(const [name,glsl] of [['sheet',SHEET_PAINT_GLSL],['heaps',HEAPS_PAINT_GLSL]])test(`the painter of ${name} is bounded, reads its noise by level and takes no derivative`,()=>{
  const code=glsl.replace(/\/\/.*$/gm,'');
  assert.doesNotMatch(code,/(?:^|[^\w])(?:texture|dFdx|dFdy|fwidth)\(/,'a tile knows nothing of its neighbour');
  const loops=[...code.matchAll(/for\(int \w=0;\w<(\d+);/g)].map(m=>Number(m[1]));
  assert.ok(loops.length>=3&&Math.max(...loops)<=200&&!/while\(/.test(code));
  assert.ok(code.includes(`const float FIELD=${CLOUD_FIELD_M}.;`),'one field for the painter and for whoever places the eye on it');
  assert.equal(code.match(/void main\(\)/g).length,1);
  // Every uniform it declares is given by sky_dome.js, and it declares no more pictures than it needs.
  const dome=readFileSync(new URL('../../../visualization/web/sky_dome.js',import.meta.url),'utf8');
  for(const [,uniform] of code.matchAll(/uniform \w+ (u_\w+);/g))assert.ok(dome.includes(`${uniform}:`),uniform);
  assert.ok([...code.matchAll(/uniform sampler\w+ /g)].length<=4);
});
