import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {FAR_LEVELS,FAR_PATCH,farPatch,farPatches,readFarLights} from '../../../visualization/web/far_lights_raster.js';
import {DISTRICT_CEILING_M,FarLights} from '../../../visualization/web/far_lights.js';
import {CLOUDS_ABOVE_GLSL,openingAt,overPieces,overSide} from '../../../visualization/web/clouds_above.js';
import {LAMPS_GLSL,OVERVIEW_GLSL} from '../../../visualization/web/overview_air.js';
import {OVERVIEW_HEIGHTS,overviewShare} from '../../../visualization/web/overview_share.js';
import {atmosphereShader} from '../../../visualization/web/atmosphere_pass.js';
import {domeLayout} from '../../../visualization/web/sky_dome.js';

const assets=new URL('../../../models/visual_assets/environment/night_lights/',import.meta.url);
const ATLAS={width:2048,height:4096},CITY_ROWS=1024;
const read=async name=>{const b=await readFile(new URL(`far_${name}.bin`,assets));return readFarLights(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength));};

test('each far level has its own room in the night atlas, beside the lamps of the city',()=>{
  const taken=new Map(),land=farPatches('land'),front=farPatches('front');
  for(const p of [...land,...front]){
    assert.ok(p.x>=0&&p.x+FAR_PATCH<=ATLAS.width&&p.y>=CITY_ROWS&&p.y+FAR_PATCH<=ATLAS.height,`${p.level} ${p.column} ${p.row}`);
    const key=`${p.x/FAR_PATCH},${p.y/FAR_PATCH}`;
    assert.ok(!taken.has(key),`${key} is taken by ${taken.get(key)}`);taken.set(key,p.level);
  }
  assert.equal(land.length,1+4+9);assert.equal(front.length,9);
  assert.equal(land[0].level,'wide','the far towns come first');
  assert.ok(front.every(p=>p.level==='front'&&p.y<FAR_LEVELS.near.y),'the land before the city lies in the room of the district');
});

test('the light of a square is parted into warm and white and keeps its measure',async()=>{
  const map=await read('capital');
  const patch=farPatch(map,{level:'near',column:1,row:1}),{light}=map.near,texels=FAR_LEVELS.near.texels;
  let most=0,sum=0;
  for(let j=0;j<FAR_PATCH;j+=7)for(let i=0;i<FAR_PATCH;i+=7){
    const o=(j*FAR_PATCH+i)*4,whole=(light[(j+FAR_PATCH)*texels+i+FAR_PATCH]/255)**2,parts=(patch[o]/255)**2+(patch[o+1]/255)**2;
    most=Math.max(most,Math.abs(whole-parts));sum+=whole;
  }
  assert.ok(most<.012,`${most}`);
  assert.ok(sum>50,'the middle of the region is a city');
  const south=farPatch(map,{level:'front',column:1,row:2});
  assert.ok(south.some(v=>v>40),'and so is the land before it');
});

test('the lamps of the land come in above the overview and give their room back below it',()=>{
  const workers=[],atlas={copies:[],copyFrom(o){this.copies.push(o);}},scene={requestRender(){}};
  const lights=new FarLights(scene,{createWorker:()=>{const w={sent:[],postMessage(m){this.sent.push(m);},terminate(){this.gone=true;}};workers.push(w);return w;}});
  const give=(worker,part,now)=>{for(const patch of farPatches(part)){worker.onmessage({data:{patch,pixels:new Uint8Array(4)}});lights.update(now,'capital',14000,()=>atlas);}worker.onmessage({data:{done:true}});};
  lights.update(0,'capital',OVERVIEW_HEIGHTS[0]+20,()=>atlas);
  assert.equal(workers.length,0,'not before the camera has clearly gone above it');
  lights.update(0,'capital',14000,()=>atlas);
  assert.deepEqual(workers[0].sent,[{region:'capital',part:'land'}]);
  give(workers[0],'land',0);
  lights.update(1000,'capital',14000,()=>atlas);assert.equal(lights.level,0,'it comes in softly');
  lights.update(1450,'capital',14000,()=>atlas);assert.ok(lights.level>.3&&lights.level<.7);
  assert.deepEqual(workers[1].sent,[{region:'capital',part:'front'}],'then the land before the city');
  give(workers[1],'front',1460);
  lights.update(2000,'capital',14000,()=>atlas);lights.update(4000,'capital',14000,()=>atlas);
  assert.equal(lights.level,1);assert.equal(lights.near,1);assert.equal(atlas.copies.length,23);
  lights.update(4100,'capital',DISTRICT_CEILING_M+300,()=>atlas);assert.equal(lights.near,0,'gone before its room is wanted');
  lights.update(4200,'capital',DISTRICT_CEILING_M-1,()=>atlas);assert.equal(lights.level,1);
  lights.update(4300,'capital',OVERVIEW_HEIGHTS[0]-100,()=>atlas);assert.equal(lights.level,0);
  assert.equal(overviewShare(OVERVIEW_HEIGHTS[0]-100),0,'nothing of it was shown there');
  assert.equal(lights.pending,false);
  // Under the cover of a map that opens there is nobody to come in softly for: the map waits, and then they are there.
  scene.aerodtCovered=true;
  lights.update(5000,'capital',14000,()=>atlas);assert.equal(lights.pending,true);
  give(workers.at(-1),'land',5000);lights.update(5016,'capital',14000,()=>atlas);
  assert.equal(lights.level,1);assert.equal(lights.pending,true,'the land before the city is still on its way');
  give(workers.at(-1),'front',5032);lights.update(5048,'capital',14000,()=>atlas);
  assert.equal(lights.near,1);assert.equal(lights.pending,false);
});

test('the square of cloud from above fills its slot, and its rim carries on round the edge',()=>{
  for(const [disc,hand] of [[1024,true],[1536,false],[2560,false]]){
    const layout=domeLayout(disc,hand),side=overSide('heaps');
    for(const slot of [0,1]){
      const pieces=overPieces(layout,slot,side),area=pieces.reduce((sum,p)=>sum+p.size**2,0);
      assert.equal(area,disc**2+layout.shade**2+layout.small**2);
      for(const p of pieces){
        assert.ok(p.x>=slot*disc&&p.x+p.size<=(slot+1)*disc&&p.y+p.size<=layout.height);
        assert.ok(Math.abs(p.step/p.size-p.grain)<1e-9);
      }
      const whole=pieces.filter(p=>p.y<disc),cell=side/(disc-2);
      assert.ok(Math.abs(Math.min(...whole.map(p=>p.left))+cell)<1e-6);
      assert.ok(Math.abs(Math.max(...whole.map(p=>p.left+p.step))-side-cell)<1e-6);
    }
    const [x,y]=layout.table;
    assert.ok(!overPieces(layout,0,side).some(p=>x<p.x+p.size&&p.x<x+48&&y<p.y+p.size&&p.y<y+33),'the colours of the sky stay where they are');
  }
});

test('clouds make room over the routes the map is there for',()=>{
  const rad=Math.PI/180,seoul=openingAt({longitude:126.86*rad,latitude:37.545*rad}),ulsan=openingAt({longitude:129.3*rad,latitude:35.4*rad});
  assert.ok(Math.hypot(seoul.x,seoul.y)<1);
  assert.ok(Math.hypot(ulsan.x,ulsan.y)<20000);
  const south=openingAt({longitude:126.93*rad,latitude:37.13*rad});
  assert.ok(south.y>45000&&south.y<47500,'it lies north of an eye in the south');
});

test('both programs of the air hold the view from above, and it may be read below a branch',()=>{
  const whole=atmosphereShader({groundDepth:true,streets:true}),plain=atmosphereShader({groundDepth:true,above:true});
  for(const text of [whole,plain]){assert.ok(text.includes(OVERVIEW_GLSL));assert.match(text,/#define FROM_ABOVE/);}
  assert.doesNotMatch(OVERVIEW_GLSL,/\btexture\(|dFd[xy]|fwidth/);
  assert.doesNotMatch(whole.replace(OVERVIEW_GLSL,''),/uniform vec4 u_over\b/);
  assert.ok(plain.includes(LAMPS_GLSL)&&!whole.includes(LAMPS_GLSL),'the city brings its lamps itself');
  assert.doesNotMatch(atmosphereShader({groundDepth:true}),/#define FROM_ABOVE|uniform vec4 u_overview/,'a place without streets has neither');
  assert.match(CLOUDS_ABOVE_GLSL,/uniform vec4 u_over;/);
});
