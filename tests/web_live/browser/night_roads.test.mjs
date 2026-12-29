import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseLamps, rasterLamps, streetPatch, patchesAround} from '../../../visualization/web/night_road_raster.js';

function region(points) {
  const data = new ArrayBuffer(40 + 4 * points.length), d = new DataView(data);
  d.setUint32(0, 0x4e4c3031);
  for(const [p,v] of [[4,1],[8,1],[12,points.length],[36,points.length]])d.setUint32(p,v,true);
  d.setFloat64(16,127,true);d.setFloat64(24,37.5,true);
  points.forEach(([x,y,code],i)=>d.setUint32(40+4*i,(x+2048)|((y+2048)<<12)|(code<<24),true));
  return data;
}
const pixel = (data,x,y)=>[...data.slice((y*512+x)*4,(y*512+x+1)*4)];
const energy = rgb=>rgb[0]+rgb[1]+rgb[2];

test('the two local OSM regions are indexed and malformed offsets are rejected before drawing',async()=>{
  for(const name of ['capital','ulsan']){
    const data = await readFile(new URL('../../../models/visual_assets/environment/street_lights/'+name+'.bin',import.meta.url));
    const map = parseLamps(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength));
    assert.ok(map.count>20000 && map.longitude>125 && map.latitude>34);
    assert.equal(map.offsets[map.rows*map.cols],map.count);
  }
  for(const tweak of [d=>d.setUint32(0,0),d=>d.setUint32(36,73,true),d=>d.setFloat64(24,NaN,true),d=>d.setUint32(4,0,true)]){
    const buf=region([[1,2,3]]);tweak(new DataView(buf));assert.throws(()=>parseLamps(buf));
  }
  assert.throws(()=>parseLamps(new ArrayBuffer(20)));
});

test('street emission has a core and falloff, a different bridge channel and zero between isolated sources',()=>{
  const data=rasterLamps(parseLamps(region([[101,121,2],[401,421,6]])),streetPatch('near',0,0));
  assert.equal(data.length,512*512*4);
  const core=pixel(data,52,62),bridge=pixel(data,202,212);
  assert.ok(energy(core)>energy(pixel(data,55,62)) && energy(pixel(data,55,62))>0);
  assert.deepEqual(pixel(data,10,100),[0,0,0,0]);
  assert.equal(core[2],0);assert.ok(bridge[2]>100);
  assert.ok(core[3]>0,'indirect light has a wider footprint');
});

test('gutter texels are identical across the origin and around negative toroidal slots',()=>{
  const map=parseLamps(region([[-1,15,1],[2,19,3],[-1019,19,2]]));
  for(const i of [-1,0]){
    const left=rasterLamps(map,streetPatch('near',i-1,0)),right=rasterLamps(map,streetPatch('near',i,0));
    for(let y=0;y<38;y++)for(let x=0;x<4;x++)assert.deepEqual(pixel(left,508+x,y),pixel(right,x,y));
  }
});

test('a turn in place streams nothing, crossing one inner block replaces only one strip',()=>{
  const a=patchesAround(105,115),b=patchesAround(200,120),c=patchesAround(1180,120);
  assert.equal(a.length,26);
  assert.deepEqual(a,b);
  const ids=new Set(a.map(p=>p.id));
  assert.equal(c.filter(p=>!ids.has(p.id)).length,3);
  for(const tiles of [a,c,patchesAround(-15255,-18945)]){
    assert.equal(new Set(tiles.map(p=>p.sx+','+p.sy)).size,26);
    assert.ok(tiles.every(p=>p.sx>=0 && p.sy>=0 && p.sx+512<=2048 && p.sy+512<=4096));
  }
});

import {NightRoads, regionAt, streetNight} from '../../../visualization/web/night_roads.js';

const C={
  Cartesian3:class {
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static fromDegrees(lon,lat){return new C.Cartesian3(lon,lat,0);}
    static subtract(p,q,r){r.x=p.x-q.x;r.y=p.y-q.y;r.z=p.z-q.z;return r;}
    static dot(a,b){return a.x*b.x+a.y*b.y+a.z*b.z;}
  },
  Transforms:{eastNorthUpToFixedFrame(){return [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];}},
  Matrix4:{multiplyByPointAsVector(m,p,v){return Object.assign(v,p);}},
  Material:{DefaultImageId:'blank'},Credit:class{constructor(html,onScreen){Object.assign(this,{html,onScreen});}},
};
const tick=(v=1)=>({look:{style:'realistic',time:v?'night':'noon'},tones:{daylight:1-v}});
function fakeStreet(){
  const messages=[],textures=[],credits=new Set();
  const blank={placeholder:true};
  const viewer={
    scene:{context:{defaultTexture:blank},requestRender(){},frameState:{creditDisplay:{addStaticCredit:k=>credits.add(k),removeStaticCredit:k=>credits.delete(k)}}},
    camera:{positionWC:new C.Cartesian3(127,37.5,206),viewMatrix:{},
      positionCartographic:{longitude:126.92*Math.PI/180,latitude:37.52*Math.PI/180,height:206}},
  };
  const workers=[];
  const map=new NightRoads(C,viewer,{
    createWorker:()=>{const w={postMessage:m=>messages.push(m),terminate(){this.ended=true;}};workers.push(w);return w;},
    createTexture:()=>{const tx={copies:[],destroy(){this.freed=(this.freed??0)+1;},copyFrom({xOffset,yOffset}){this.copies.push([xOffset,yOffset]);}};textures.push(tx);return tx;}
  });
  return {map,uniforms:map.uniforms,viewer,textures,workers,credits,messages};
}
test('only the cities with data, in the realistic UAM night or twilight, can request lights',()=>{
  assert.equal(regionAt(126.92,37.52),'capital');
  assert.equal(regionAt(129.32,35.55),'ulsan');
  assert.equal(regionAt(126.53,33.5),null);
  assert.equal(streetNight(),0);
  assert.equal(streetNight(tick(0)),0);assert.equal(streetNight(tick()),1);
  assert.equal(streetNight({look:{style:'classic',time:'night'},tones:{daylight:0}}),0);
  assert.ok(streetNight(tick(.6))>0 && streetNight(tick(.6))<1);
  const f=fakeStreet();
  f.map.update(1,true);f.map.setLight(tick(0));f.map.update(2,false);
  f.map.setLight(tick());f.map.update(3,true);
  assert.equal(f.workers.length,0);
  f.viewer.camera.positionCartographic.height=1200000;f.map.update(5,false);
  assert.equal(f.workers.length,0);
});
test('a second eye on the same scene is placed on the lamp field, and no patch is asked for or laid for it',()=>{
  // Found live 2026-12-17 (runs/20261217-night-rain-deck): the cockpit's camera view draws the map's scene once more
  // from a lens. Drawn with the operator's eye still bound, the lamp pools lay turned and shifted off their lamps.
  const f=fakeStreet(),{map,workers,uniforms,messages,viewer}=f;
  map.bind();
  assert.deepEqual([uniforms.streetEye.x,uniforms.streetEye.y],[0,0],'no lights yet: nothing to place');
  map.setLight(tick());map.update(1,false);
  workers[0].onmessage({data:{ready:true,longitude:126.85,latitude:37.55}});
  map.update(2,false);
  const asked=messages.length,seat=viewer.camera.positionWC;
  const own=[uniforms.streetEye.x,uniforms.streetEye.y];
  assert.ok(Math.abs(own[0]-.15)<1e-9&&Math.abs(own[1]+.05)<1e-9);
  // The lens: 40 east and 12 north of the seat, looking another way.
  viewer.camera.positionWC=new C.Cartesian3(seat.x+40,seat.y+12,seat.z);
  viewer.camera.viewMatrix={turned:true};
  // The river picture stays where it was laid; its place under the lens moves with the water's own numbers.
  uniforms.streetField.z=.002;
  const water={surface:{material:{uniforms:{eyeM:{x:140,y:62},fieldM:{x:-1000,y:-1000,z:.002}}}}};
  map.bind(water);
  assert.ok(Math.abs(uniforms.streetEye.x-own[0]-40)<1e-9&&Math.abs(uniforms.streetEye.y-own[1]-12)<1e-9);
  assert.ok(Math.abs(uniforms.streetField.x-2.28)<1e-9&&Math.abs(uniforms.streetField.y-2.124)<1e-9);
  assert.equal(messages.length,asked,'no patch is asked for from the lens');
  assert.equal(workers.length,1);
  viewer.camera.positionWC=seat;map.bind();
  assert.ok(Math.abs(uniforms.streetEye.x-own[0])<1e-12&&Math.abs(uniforms.streetEye.y-own[1])<1e-12,'the first eye is put back');
  map.destroy();map.bind();
});
test('only one patch can be in flight. A completed area keeps its texture and frees the worker by day',()=>{
  const f=fakeStreet(),{map,workers,textures,uniforms,messages,credits}=f;
  map.setLight(tick());map.update(1,false);map.update(2,false);
  assert.equal(workers.length,1);assert.equal(messages.length,1);
  assert.equal(messages.shift().region,'capital');
  const push=data=>workers[0].onmessage({data});
  push({ready:true,longitude:126.85,latitude:37.55});
  for(let i=0;i<30;i++){
    map.update(4+60*i,false);
    assert.equal(messages.length,1,'one transferable only');
    const {patch}=messages.shift();
    push({id:patch.id,pixels:new Uint8Array(512*512*4)});
  }
  map.update(2000,false);map.update(3000,false);
  assert.equal(messages.length,0);assert.equal(textures.length,1);assert.equal(textures[0].copies.length,30);
  assert.equal(uniforms.streetReady.x,4095);
  f.viewer.camera.positionCartographic.height=1460;
  map.update(3005,false);
  assert.equal(uniforms.streetReady.x,255,'discard road phases while retaining all city tiles');
  assert.equal(map.loaded.size,26);
  assert.equal(map.stageUniforms().u_streetMotion(),1);
  map.still=true;
  assert.equal(map.stageUniforms().u_streetMotion(),0);
  assert.ok(uniforms.streetEye.z>0);
  assert.equal(credits.size,1);assert.match([...credits][0].html,/openstreetmap.org\/copyright/);
  map.setLight(tick(0));map.update(3010,false);
  assert.equal(credits.size,0);assert.equal(workers[0].ended,true);
  assert.equal(map.stageUniforms().u_streetAtlas(),f.viewer.scene.context.defaultTexture);
  assert.equal(uniforms.streetEye.z,0);
  map.destroy();map.destroy();
  assert.equal(textures[0].freed,1);
});
test('a stale worker cannot paint another city, errors leave the ordinary globe intact',()=>{
  const {map,workers,viewer,uniforms,textures,credits}=fakeStreet();
  map.setLight(tick());map.update(0,false);
  const stale=workers[0].onmessage;
  Object.assign(viewer.camera.positionCartographic,{longitude:129.3*Math.PI/180,latitude:35.53*Math.PI/180});
  map.update(10,false);
  stale({data:{ready:true,longitude:126.85,latitude:37.55}});
  assert.equal(workers.length,2);assert.ok(workers[0].ended);
  workers[1].onmessage({data:{error:true}});
  map.update(30,false);
  assert.equal(textures.length,0);assert.equal(credits.size,0);
  assert.equal(uniforms.streetEye.z,0);assert.equal(workers.length,2);
  map.destroy();
});

test('land never receives water reflections and levels share an unused corner of the street atlas',()=>{
  const {map,workers,messages,textures}=fakeStreet();
  map.setLight(tick());map.update(0,false);
  const push=data=>workers[0].onmessage({data});
  messages.shift();push({ready:true,longitude:126.85,latitude:37.55});map.update(20,false);
  push({id:messages.shift().patch.id,pixels:new Uint8Array(512*512*4)});
  const field={image:{width:256,height:256},size:32000,west:-16000,south:-16000,base:25.5,span:25.5};
  const material={uniforms:{eastEC:new C.Cartesian3(1,0,0),northEC:new C.Cartesian3(0,1,0),
    fieldM:new C.Cartesian3(-16000,-16000,1/32000),eyeM:new C.Cartesian3(0,0,1)}};
  const water={surface:{material},laid:field};
  map.update(50,false,water);
  const u=map.stageUniforms();
  assert.equal(textures[0].copies.length,2);
  assert.deepEqual(textures[0].copies.at(-1),[1536,1024]);
  assert.deepEqual(u.u_streetField(),new C.Cartesian3(.5,.5,1/32000));
  assert.deepEqual(u.u_streetLevels(),new C.Cartesian3(25.5,25.5,256));
  material.uniforms.eyeM.x=320;
  map.update(60,false,water);
  assert.equal(textures[0].copies.length,2);
  assert.equal(u.u_streetField().x,.51);
  map.update(80,false,null);assert.equal(u.u_streetField().z,0);
  map.update(90,false,{...water,laid:{...field,image:{width:1024,height:1024}}});
  assert.equal(u.u_streetField().z,0);
  assert.equal(textures[0].copies.length,2);
  map.destroy();
});

test('every fixture has exactly one owner across the street and district grids, even west of the origin',()=>{
 const map=parseLamps(region([[-1,3,7],[0,0,2],[1015,1015,2],[1016,99,1],[500,403,0],[533,254,4],[80,60,3]]));
 const west=[],east=[],other=[],district=[],farWest=[],city=[];
 rasterLamps(map,streetPatch('near',-1,0),west);
 rasterLamps(map,streetPatch('near',0,0),east);
 rasterLamps(map,streetPatch('near',1,0),other);
 rasterLamps(map,streetPatch('district',0,0),district);
 rasterLamps(map,streetPatch('district',-1,0),farWest);
 rasterLamps(map,streetPatch('city',0,0),city);
 assert.deepEqual(west,[]);
 assert.deepEqual(east,[0,0,2,1015,1015,2,500,403,0]);
 assert.deepEqual(other,[1016,99,1]);
 assert.deepEqual(district,[533,254,4,80,60,3]);
 assert.deepEqual(farWest,[-1,3,7]);
 assert.deepEqual(city,[]);
});

import {lampFoot, lampMesh, StreetFixtures} from '../../../visualization/web/street_fixtures.js';
import {residentHeight} from '../../../visualization/web/resident_terrain.js';
test('the deepest resident heightmap serves lights without picking triangles or creating child tiles',()=>{
 class Heights{constructor(h){this.h=h;}interpolateHeight(rect,x,y){return this.h+x+y;}}
 const tile=(h,west)=>({rectangle:{west,east:1,south:0,north:1},data:{renderedMesh:{},terrainData:new Heights(h)}});
 const a=tile(12,0),b=tile(15,.5);a._northeastChild=b;
 const scene={_surface:{_levelZeroTiles:[a]},getHeight:()=>99};
 const C={HeightmapTerrainData:Heights,Rectangle:{contains:(r,p)=>p.longitude>=r.west&&p.longitude<=r.east}};
 const p={longitude:.75,latitude:.5};
 assert.equal(residentHeight(C,scene,p),16.25);
 b.data.renderedMesh=null;assert.equal(residentHeight(C,scene,p),13.25);
 a.data.terrainData={};assert.equal(residentHeight(C,scene,p),99);
 a.data.terrainData=new Heights(NaN);assert.equal(residentHeight(C,scene,p),99);
 assert.equal(residentHeight(C,{getHeight:()=>7},p),7);
});
function testGround(){
 const g={heights:new Float32Array([26,26,38,38,26,26,38,38,26,26,38,38,26,26,38,38]),
   cellM:100,cells:4,west:0,south:0,pixels:new Uint8Array(64),base:25,span:25.5,
   frame:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]};
 for(let y=0;y<4;y++)for(let x=0;x<2;x++)g.pixels.set([10,255,16,255],4*(x+y*4));
 return g;
}
test('lamp bases reuse one DEM survey, skip holes and estimate a bridge deck only over the river',()=>{
 const g=testGround();
 assert.equal(lampFoot(g,50,50,0,6),48);
 assert.equal(lampFoot(g,50,50,0,2),26);
 assert.equal(lampFoot(g,200,150,0,1),32);
 assert.equal(lampFoot(g,260,80,0,6),38);
 assert.equal(lampFoot(g,-110,200,0,6),null);
 g.heights[1]=NaN;
 assert.equal(lampFoot(g,100,50,0,6),null);
});
test('the mesh batches a slim post and shielded lamp per road position with no object left in the UI',()=>{
 const fake={Cartographic:{fromCartesian:({x,y,z})=>({longitude:x,latitude:y,height:z})},
   Cartesian3:class{static fromRadians(x,y,z,ell,target){return Object.assign(target,{x,y,z})}}};
 const frame={origin:{x:0,y:0,z:0},east:{x:1,y:0,z:0},north:{x:0,y:1,z:0}};
 const mesh=lampMesh(fake,frame,testGround(),[50,95,6,270,150,2,500,20,1]);
 assert.equal(mesh.count,2);
 assert.equal(mesh.positions.length,2*8*3);assert.equal(mesh.indices.length,2*12);
 assert.ok(mesh.indices.every(n=>n<16));assert.ok(mesh.vertices.every(Number.isFinite));
 assert.equal(mesh.positions[2],48);assert.equal(mesh.positions[8*3+2],38);
 assert.ok(mesh.positions[4*3+2]>54);
});
test('a loaded terrain triangle seats the street lamp, keeping bridge clearance and fallback heights',()=>{
 const C={Cartographic:{fromCartesian:({x,y})=>({longitude:x,latitude:y})},
   Cartesian3:class{static fromRadians(x,y,z,ell,target){return Object.assign(target,{x,y,z})}}};
 const city={origin:{x:0,y:0,z:0},east:{x:1,y:0,z:0},north:{x:0,y:1,z:0}};
 const terrain={getHeight:p=>p.longitude===270?32.4:undefined};
 const mesh=lampMesh(C,city,testGround(),[50,95,6,270,150,2,260,80,1],terrain);
 assert.equal(mesh.positions[2],48);
 assert.equal(mesh.positions[26],32.4);
 assert.equal(mesh.positions[50],38);
});
test('slow terrain fallback is sliced, cancelled on departure and never exposes a half-built lamp block',()=>{
 const C={Cartographic:{fromCartesian:({x,y})=>({longitude:x,latitude:y})},
   Cartesian3:class{static fromRadians(x,y,z,ell,target){return Object.assign(target,{x,y,z})}}};
 const city={origin:{x:0,y:0,z:0},east:{x:1,y:0,z:0},north:{x:0,y:1,z:0}};
 let reads=0,frames=0;const scene={globe:{getHeight(){reads++;return 11;}},requestRender(){frames++;}};
 const pool=new StreetFixtures(C,scene),grid=testGround();
 pool.clock=()=>reads*3;
 pool.set('slow',[50,95,2,270,150,2,260,80,1]);
 pool.update(0,grid,1,city);
 assert.equal(reads,1);assert.ok(frames);assert.ok(!pool.cells.get('slow').mesh);
 pool.update(16,grid,1,city);assert.equal(reads,2);
 pool.keep(new Set());pool.update(32,grid,1,city);assert.equal(reads,2);
});
test('a moving terrain survey keeps the same lit posts until the underlying frame changes',()=>{
 const levels=[],gone=[];
 let created=0;
 const pool=new StreetFixtures({}, {},()=>{created++;return {
   count:1,setLevel(n){levels.push(n);},destroy(){gone.push(1);}
 };});
 const a=testGround(),data=new Int32Array([150,150,2]);
 pool.set('main',data);
 pool.update(0,a,.9);pool.update(500,a,.9);
 const next={...a,west:-100};
 pool.update(530,next,.9);
 assert.equal(levels.at(-1),.9,'no dark frame when the survey moves');
 assert.equal(created,1,'retain fully surveyed posts');assert.equal(gone.length,0);
 assert.equal(pool.cells.get('main').grid,next,'release the old terrain arrays');
 pool.update(600,{...next,frame:[...next.frame]},.9);
 assert.equal(created,2);assert.equal(gone.length,1);
 pool.update(610,null,0);assert.equal(gone.length,2);
});
test('an incomplete cell can fill survey holes without restarting lit fixtures at zero',()=>{
 let count=0;
 const pool=new StreetFixtures({}, {},()=>({count:++count,setLevel(n){this.level=n;},destroy(){}}));
 const grid=testGround();pool.set('partial',new Int32Array([150,150,2,220,150,3]));
 pool.update(0,grid,1);pool.update(500,grid,1);
 pool.update(530,{...grid,west:100},.8);
 assert.equal(count,2);assert.equal(pool.cells.get('partial').mesh.level,.8);
});

test('one near block can enter per frame, survey changes, departure and daylight release its material once',()=>{
 const shown=[],gone=[];
 const pool=new StreetFixtures({}, {}, (data,grid)=>{shown.push([data,grid]);return {setLevel(n){this.level=n},destroy(){gone.push(data)}}});
 const r=testGround(),data=new Int32Array([10,10,6]);
 pool.set('a',data);pool.set('b',data);pool.set('empty',new Int32Array());
 pool.update(0,null,.65);assert.equal(shown.length,0,'no guessed altitude before data');
 pool.update(20,r,.65);assert.equal(shown.length,1);
 pool.update(55,r,.65);assert.equal(shown.length,2);
 pool.update(90,r,.75);assert.equal(shown.length,2);
 pool.keep(new Set(['b']));assert.equal(gone.length,1);
 pool.update(120,{...r},.9);assert.equal(gone.length,2);
 assert.equal(shown.length,3);
 pool.clear();pool.clear();assert.equal(gone.length,3);
});

test('a daylight river reuses the water field without opening a worker or allocating a city atlas',()=>{
  const f=fakeStreet(),map=f.map,freed=[],uploads=[];
  map.createDay=image=>({image,destroy(){freed.push(image)},copyFrom({source}){uploads.push(source)}});
  const image={width:256,height:256};
  const material={uniforms:{eastEC:new C.Cartesian3(1,0,0),northEC:new C.Cartesian3(0,1,0),
    fieldM:new C.Cartesian3(-16000,-16000,1/32000),eyeM:new C.Cartesian3(0,0,1)}};
  const survey={surface:{material},laid:{image,base:10,span:25.5}};
  map.setLight(tick(0));map.update(1,false,survey);map.update(2,false,survey);
  assert.equal(map.stageUniforms().u_streetAtlas().image,image);
  assert.equal(map.uniforms.streetLevels.z,256);assert.equal(map.uniforms.streetEye.z,0);
  assert.equal(f.workers.length,0);assert.equal(f.textures.length,0);
  survey.laid.image={...image};map.update(3,false,survey);assert.equal(uploads.length,1);
  map.update(4,true,survey);assert.equal(freed.length,1);
  map.update(5,false,survey);map.setLight(null);
  assert.equal(freed.length,2);
  assert.equal(map.uniforms.streetField.z,0);
  map.destroy();
});

import {readLightPaths,lightBlocks,paintLightPaths} from '../../../visualization/web/road_light_paths.js';
import {RoadPavement,pavementBlocks,roadOffset,PAVEMENT_GLSL} from '../../../visualization/web/road_pavement.js';
import {paintPavement} from '../../../visualization/web/road_pavement_worker.js';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';
function lightData(lines){
  const b=new ArrayBuffer(52+12*lines.length),d=new DataView(b);
  d.setUint32(0,0x524c3031);d.setUint32(4,2,true);d.setUint32(8,2,true);d.setUint32(12,lines.length,true);
  d.setFloat64(16,127,true);d.setFloat64(24,37.5,true);d.setUint32(48,lines.length,true);
  for(const [i,l] of lines.entries())for(const [j,v] of l.entries()){
    if(j<4)d.setInt16(52+12*i+j*2,v*4,true);
    else d.setUint16(52+12*i+j*2,j===4?v*256:v,true);
  }
  return b;
}
test('the arterial light field occupies four free slots of the same atlas, including at the origin and west of it',()=>{
  for(const [x,y] of [[0,0],[17022,-2500],[-7360,-2294]]){
    const roads=lightBlocks(x,y);
    assert.equal(roads.length,4);
    const slots=[...patchesAround(x,y),...roads,{sx:1536,sy:1024}];
    assert.equal(new Set(slots.map(p=>p.sx+','+p.sy)).size,31);
    assert.ok(roads.every(p=>p.sx===1536&&p.sy>=1536&&p.sy+512<=4096));
    for(const dx of [-1500,1500])for(const dy of [-1500,1500])
      assert.ok(roads.some(p=>x+dx>=p.west+12&&x+dx<p.west+3060&&y+dy>=p.south+12&&y+dy<p.south+3060));
  }
  assert.deepEqual(lightBlocks(0,0),lightBlocks(1000,600));
  assert.equal(lightBlocks(1730,0).filter(p=>lightBlocks(0,0).some(q=>q.id===p.id)).length,2);
});
test('light follows the correct side of an arterial and has continuous phase across a rolling texture edge',()=>{
  const roads=lightBlocks(0,0);
  const west=roads.find(p=>p.west< -20&&p.south===-12),east=roads.find(p=>p.west===-12&&p.south===-12);
  const map=readLightPaths(lightData([[-100,90,123,90,145,132],[94,60,-32,60,0,226]]));
  const left=paintLightPaths(map,west),right=paintLightPaths(map,east);
  assert.ok(pixel(right,7,16)[0]>191,'eastbound on south side');
  assert.ok(pixel(right,7,17)[0]<65,'westbound on north side');
  assert.ok(pixel(right,7,11)[0]<65&&pixel(right,7,12)[0]<65,'westbound on both sides of a one-way road');
  assert.deepEqual(pixel(right,90,16),[128,128,128,128]);
  for(let y=7;y<22;y++)for(let x=0;x<4;x++)assert.deepEqual(pixel(left,x+508,y),pixel(right,x,y));
});
test('road data agree with the street origin and are optional when missing or damaged',async()=>{
 for(const name of ['capital','ulsan']){
    const bytes=await readFile(new URL('../../../models/visual_assets/environment/street_lights/'+name+'_roads.bin',import.meta.url));
    const data=readLightPaths(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
    assert.ok(data.count>20000);assert.equal(regionAt(data.longitude,data.latitude),name);
 }
 for(const tweak of [d=>d.setUint32(0,0),d=>d.setUint32(48,3,true),d=>d.setFloat64(24,NaN,true)]){
    const b=lightData([[0,0,10,23,53,131]]);
    tweak(new DataView(b));assert.throws(()=>readLightPaths(b));
 }
 assert.throws(()=>readLightPaths(new ArrayBuffer(11)));
});

test('pavement follows road widths through a junction, skips raised spans and agrees on both sides of the origin',()=>{
  const blocks=pavementBlocks(0,0);
  assert.equal(new Set(blocks.map(b=>b.slot)).size,16);
  const east=blocks.find(p=>p.id==='0/0'),west=blocks.find(p=>p.id==='-1/0');
  const code=(32<<8)|2;
  const map=readLightPaths(lightData([[-95,91,99,91,0,code],[31,65,31,95,0,code],[55,121,155,121,0,code|16]]));
  const a=paintPavement(map,east),b=paintPavement(map,west);
  const at=(x,y)=>a[((y+3)/2)*512+(x+3)/2];
  assert.equal(at(31,91),255,'one unbroken surface at the crossing');
  assert.equal(at(61,91),255);
  assert.equal(at(61,95),128,'4 m from centre is the road edge');
  assert.equal(at(61,99),0);
  assert.equal(at(61,121),0,'no asphalt beneath a bridge');
  for(let j=0;j<512;j++)for(let i=0;i<4;i++)assert.equal(a[j*512+i],b[j*512+508+i]);
  assert.match(PAVEMENT_GLSL,/czm_unpackDepth\(textureLod\(u_groundDepth/);
  assert.match(PAVEMENT_GLSL,/survey.x>\.04/);
});

test('a narrow motorway divider stays closed without removing broad islands or joining dead ends',()=>{
  const east=pavementBlocks(0,0).find(p=>p.id==='0/0'),code=(32<<8)|2;
  const lines=[[1,40,151,40,0,code],[1,50,151,50,0,code],[1,66,151,66,0,code],
    [1,111,71,111,0,code],[83,111,151,111,0,code]];
  const field=paintPavement(readLightPaths(lightData(lines)),east);
  const at=(x,y)=>field[(y+3)/2*512+(x+3)/2];
  assert.ok(at(45,45)>155);
  assert.ok(at(45,57)<40);
  assert.ok(at(77,111)<115);
  assert.deepEqual(paintPavement(readLightPaths(lightData(lines.reverse())),east),field);
});

test('only mapped bridge approaches stop flush at both abutments, leaving the road below open',()=>{
  const patch=pavementBlocks(0,0).find(p=>p.id==='0/0'),code=(56<<8)|4;
  const lines=[[1,41,41,41,0,code],[81,41,121,41,0,code],[61,1,61,81,0,code],
    [41,41,81,41,0,code|16]];
  const pixels=paintPavement(readLightPaths(lightData(lines)),patch);
  const at=(x,y)=>pixels[((y+3)/2)*512+(x+3)/2];
  assert.equal(at(41,41),128);
  assert.equal(at(81,41),128);
  assert.equal(at(45,41),0);
  assert.equal(at(77,41),0);
  assert.equal(at(61,41),255);
  assert.ok(at(125,41)>128,'ordinary dead end retains its round cap');
  assert.deepEqual(paintPavement(readLightPaths(lightData(lines.reverse())),patch),pixels);
});

test('the pavement atlas has real mapped roads near Seoul vertiports in the OSM tangent frame',async()=>{
  const bytes=await readFile(new URL('../../../models/visual_assets/environment/street_lights/capital_pavement.bin',import.meta.url));
  const map=readLightPaths(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength));
  for(const [lon,lat] of [[126.9258,37.525],[126.979,37.566],[127.1026,37.5125],[127.04,37.516]]){
    const point=new C.Cartesian3(...siteFrame(lon,lat).point),p={};
    roadOffset(point,p);
    const [block]=pavementBlocks(p.x,p.y);
    const image=paintPavement(map,block);
    const fraction=image.reduce((sum,value)=>sum+(value>128),0)/image.length;
    assert.ok(fraction>.015&&fraction<.5,'reasonable paved fraction '+fraction+' near '+lon);
  }
});

test('a single pavement worker covers daylight and night, rejects stale slots, and releases everything on departure',async()=>{
  const {viewer}=fakeStreet(),frame=siteFrame(126.85,37.55);
  const at=x=>new C.Cartesian3(...frame.point.map((v,i)=>v+frame.east[i]*x));
  viewer.camera.positionWC=at(25);
  let free=0,uploads=0,credits=0;
  const queue=[],workers=[];
  const pavement=new RoadPavement(C,viewer,()=>{credits++;return ()=>credits--;},{
    createWorker:()=>{
      const worker={postMessage:p=>queue.push(p),terminate(){this.ended=true;}};
      workers.push(worker);return worker;
    },
    createField:()=>({destroy(){free++;},copyFrom(){uploads++;}}),
    stone:async()=>({destroy(){free++;}}),
  });
  const update=()=>pavement.update(true);
  pavement.update(false);assert.equal(workers.length,0);
  update();update();
  const complete=()=>{
    assert.equal(queue.length,1);
    workers.at(-1).onmessage({data:{id:queue.shift().id,pixels:new Uint8Array(512*512)}});
  };
  for(let i=0;i<16;i++){complete();update();}
  await Promise.resolve();
  assert.equal(credits,1);assert.equal(uploads,16);
  assert.equal(pavement.uniforms.u_roadEye().z,65535);
  viewer.camera.positionWC=at(1141);update();
  assert.equal(pavement.eye.z.toString(2).replaceAll('0','').length,12,'only the new strip is empty');
  complete();viewer.camera.positionWC=at(12123);update();
  assert.equal(uploads,16,'no stale upload');
  assert.equal(pavement.eye.z,0);
  const old=workers[0];
  pavement.update(false);pavement.update(false);
  assert.equal(free,2);assert.equal(credits,0);assert.ok(old.ended);
  old.onmessage({data:{id:queue.shift().id,pixels:new Uint8Array(512*512)}});
  update();assert.equal(uploads,16);
  workers.at(-1).onerror({});update();
  assert.equal(workers.length,2,'failure never triggers a per-frame retry');
});

test('range delivery and full downloads paint identical roads around all capital sites', async () => {
  const {PavementSource}=await import('../../../visualization/web/road_pavement_worker.js');
  const file=await readFile(new URL('../../../models/visual_assets/environment/street_lights/capital_pavement.bin',import.meta.url));
  const full=readLightPaths(file.buffer.slice(file.byteOffset,file.byteOffset+file.byteLength));
  const {vertiports}=JSON.parse(await readFile(new URL('../../../data/simulation/examples/seoul_uam/vertiports.json',import.meta.url)));
  const sites=vertiports.filter(v=>v.group==='수도권');
  assert.equal(sites.length,18);
  let bytes=0,requests=0;
  const source=new PavementSource(async(url,{headers})=>{
    const [,lo,hi]=headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
    if(lo)assert.equal(headers['If-Range'],'"roads"');
    requests++;
    bytes+=hi-lo+1;
    return new Response(file.subarray(lo,hi+1),{status:206,headers:{ETag:'"roads"','Content-Range':'bytes '+lo+'-'+hi+'/'+file.length}});
  });
  for(const site of sites){
    const p={},[x,y,z]=siteFrame(site.longitude,site.latitude).point;
    roadOffset({x,y,z},p);
    const before=bytes;
    const blocks=pavementBlocks(p.x,p.y);
    for(const block of blocks){
      const map=await source.around(block);
      assert.ok(map.cells.size<=12);
      assert.deepEqual(paintPavement(map,block),paintPavement(full,block),site.id+' '+block.id);
    }
    assert.ok(bytes-before<file.length*.25);
    const previous=requests;
    for(const block of blocks)await source.around(block);
    assert.equal(requests,previous,'resident patches are not re-fetched');
  }
});

test('a full HTTP response or a changed ETag switches the road worker to a single coherent map',async()=>{
  const {PavementSource}=await import('../../../visualization/web/road_pavement_worker.js');
  const file=await readFile(new URL('../../../models/visual_assets/environment/street_lights/capital_pavement.bin',import.meta.url));
  const [patch]=pavementBlocks(0,0);
  for(const ranged of [true,false]){
    let full=0;
    const source=new PavementSource(async(url,options)=>{
      if(!ranged||!options){full++;return new Response(file);}
      const [,lo,hi]=options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
      return new Response(file.subarray(lo,hi+1),{status:206,headers:{ETag:lo?'"new"':'"old"','Content-Range':'bytes '+lo+'-'+hi+'/'+file.length}});
    });
    const map=await source.around(patch);
    assert.ok(map.segments);
    assert.equal(await source.around(patch),map);
    assert.equal(full,1);
  }
});

test('the default pavement request keeps the browser worker as its fetch receiver',async()=>{
  const {PavementSource}=await import('../../../visualization/web/road_pavement_worker.js');
  const file=await readFile(new URL('../../../models/visual_assets/environment/street_lights/capital_pavement.bin',import.meta.url));
  const original=globalThis.fetch;
  try{
    globalThis.fetch=function(){
      assert.equal(this,globalThis);
      return Promise.resolve(new Response(file));
    };
    const map=await new PavementSource().around(pavementBlocks(0,0)[0]);
    assert.ok(map.segments.length);
  }finally{globalThis.fetch=original;}
});

test('the flat map keeps the lamps of the region for the way back',()=>{
  const let_go=[],map=Object.assign(Object.create(NightRoads.prototype),{C:{},viewer:{camera:{positionCartographic:{longitude:2.2,latitude:.65,height:16000}}},
    uniforms:{},level:1,region:'capital',origin:{},patches:[{id:1}],loaded:new Set([1]),pavement:{update() {}},
    fixtures:{update:(now,grid,strength)=>let_go.push([grid,strength])},release() {let_go.push('released');}});
  map.update(1,true);
  assert.deepEqual(let_go,[[null,0]]);assert.equal(map.arriving,false);assert.equal(map.region,'capital');
});

test('a dark view says that its lamps are still on their way, a day and a place without any do not',()=>{
  const at=state=>Object.assign(Object.create(NightRoads.prototype),{level:1,region:'seoul',origin:{},patches:[{id:1}],loaded:new Set([1])},state).arriving;
  assert.equal(at({origin:null}),true);
  assert.equal(at({loaded:new Set()}),true);
  assert.equal(at({far:{pending:true}}),true);
  for(const there of [{},{level:0,origin:null},{region:null,origin:null},{failed:'seoul',origin:null},{far:{pending:false}}])assert.equal(at(there),false);
});
