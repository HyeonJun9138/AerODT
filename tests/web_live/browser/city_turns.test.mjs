import test from 'node:test';
import assert from 'node:assert/strict';
import {CityTurns,CITY_TURNS} from '../../../visualization/web/city_turns.js';
import {tileVisibilityClock} from '../../../visualization/web/building_arrival.js';

class Cartesian4 {constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}}
class CullingVolume {constructor(planes){this.planes=planes;}}
const C={VERSION:'1.143.0',Cartesian4,CullingVolume,Cesium3DTilePass:{RENDER:0,PICK:1}};
// A picture 60 degrees wide and high, its eye at (x,y,0) looking along +x turned by `yaw`.
const HALF=Math.PI/6;
function picture(frameNumber,{x=0,y=0,yaw=0}={}) {
  const d={x:Math.cos(yaw),y:Math.sin(yaw),z:0},left={x:-Math.sin(yaw),y:Math.cos(yaw),z:0},up={x:0,y:0,z:1},eye={x,y,z:0};
  const side=(n,k)=>{const a={x:d.x*Math.sin(HALF)+k*n.x*Math.cos(HALF),y:d.y*Math.sin(HALF)+k*n.y*Math.cos(HALF),z:d.z*Math.sin(HALF)+k*n.z*Math.cos(HALF)};
    return new Cartesian4(a.x,a.y,a.z,-(a.x*x+a.y*y));};
  const planes=[side(left,-1),side(left,1),side(up,1),side(up,-1),new Cartesian4(d.x,d.y,0,-(d.x*x+d.y*y)-1),new Cartesian4(-d.x,-d.y,0,d.x*x+d.y*y+9000)];
  return {frameNumber,mode:3,context:{drawingBufferWidth:800,drawingBufferHeight:800},cullingVolume:new CullingVolume(planes),
    camera:null,positionWC:eye,directionWC:d,upWC:up};
}
function city({blocks=[{x:300,y:0}]}={}) {
  const camera={frustum:{sseDenominator:1.1}},seen=[],freed=[];
  const cacheProto={unloadTiles(){freed.push(set._updatedVisibilityFrame);}};
  const tiles=blocks.map(b=>({...b,contentReady:true,_touchedFrame:-1,_selectedFrame:-1}));
  const own={selectTiles(tileset,frame){
    // Cesium empties the lists, asks every block and touches what it wants.
    tileset._requestedTiles.length=0;tileset._selectedTiles.length=0;
    seen.push(frame.cullingVolume);
    for(const t of tiles){
      const inside=frame.cullingVolume.planes.every(p=>p.x*t.x+p.y*t.y+p.w>=0);
      if(!inside)continue;
      t._distanceToCamera=Math.hypot(t.x-frame.camera.positionWC.x,t.y-frame.camera.positionWC.y);
      t._touchedFrame=t._selectedFrame=frame.frameNumber;tileset._selectedTiles.push(t);
    }
    tileset._requestedTiles.push('new');
  }};
  const set={getTraversal(){return own;},_cache:Object.create(cacheProto),_selectedTiles:[],_requestedTiles:[],_requestedTilesInFlight:[],
    _selectedTilesToStyle:[],_updatedVisibilityFrame:10,_statistics:{visited:0,numberOfAttemptedRequests:0},
    _statisticsLast:{visited:491,numberOfAttemptedRequests:3},memoryAdjustedScreenSpaceError:16,root:{},_pass:0};
  const turns=new CityTurns(C,set);
  const pass=(frame,{pass:kind=0,isRender=true}={})=>{
    Object.assign(camera,{positionWC:frame.positionWC,directionWC:frame.directionWC,upWC:frame.upWC});frame.camera=camera;
    set._pass=kind;set._updatedVisibilityFrame++;const own=frame.cullingVolume;
    set.getTraversal({isRender}).selectTiles(set,frame);
    assert.equal(frame.cullingVolume,own,'the picture keeps its own edges');
    set._cache.unloadTiles(set,()=>{});
  };
  return {set,turns,pass,seen,freed,tiles};
}
const busy=turns=>{for(let i=0;i<60;i++)turns.load(30,1000/30);};

test('with time to spare every picture walks the city, with its own edges',()=>{
  const {turns,pass,seen}=city();
  for(let i=0;i<60;i++)turns.load(12,1000/30);
  const frames=[1,2,3,4].map(n=>picture(n));frames.forEach(f=>pass(f));
  assert.equal(turns.on,false);assert.equal(turns.walks,4);assert.equal(turns.served,0);
  assert.deepEqual(seen,frames.map(f=>f.cullingVolume));
});

test('when pictures are full a walk serves two of them, and all goes on as if it had just been made',()=>{
  const {set,turns,pass,freed,tiles}=city();busy(turns);assert.equal(turns.on,true);
  pass(picture(1));                                          // the first has nothing to go by
  const loading={_touchedFrame:2},given={_touchedFrame:1};
  pass(picture(2));set._requestedTilesInFlight.push(loading,given);
  const walked=set._updatedVisibilityFrame,frees=freed.length;
  pass(picture(3));
  assert.equal(turns.served,1);assert.equal(set._updatedVisibilityFrame,walked,'the same walk');
  assert.deepEqual(set._selectedTiles,tiles);assert.equal(tiles[0]._selectedFrame,3);assert.equal(set._requestedTiles.length,0);
  assert.equal(loading._touchedFrame,3,'still wanted');assert.equal(given._touchedFrame,1,'not wanted by the walk either');
  assert.equal(freed.length,frees,'nothing goes from memory for not having been looked at');
  assert.equal(set._statistics.numberOfAttemptedRequests,3);
  for(let n=4;n<24;n++)pass(picture(n));
  assert.equal(turns.served,11);assert.equal(turns.walks,12,'never twice in a row');
});

test('a block coming in at the edge is there in time, however the view turns, or the picture walks for itself',()=>{
  for(const perPicture of [.002,.01,.02,.05]){
    // Blocks all round, one every half degree.
    const blocks=Array.from({length:720},(_,i)=>({x:400*Math.cos(i*Math.PI/360),y:400*Math.sin(i*Math.PI/360)}));
    const {set,turns,pass}=city({blocks});busy(turns);
    for(let n=1;n<40;n++){
      const frame=picture(n,{yaw:n*perPicture,x:n*.4});pass(frame);
      const drawn=new Set(set._selectedTiles);
      for(const tile of blocks.map((_,i)=>i))void tile;
      for(const t of set._selectedTiles)assert.ok(t.contentReady);
      const missing=[...allOf(set,blocks)].filter(t=>frame.cullingVolume.planes.every(p=>p.x*t.x+p.y*t.y+p.w>=0)&&![...drawn].some(d=>d.x===t.x&&d.y===t.y));
      assert.equal(missing.length,0,`${perPicture} rad a picture, picture ${n}`);
    }
    assert.equal(turns.served>0,perPicture<=.02,`${perPicture}: ${turns.served}`);
  }
});
function allOf(_,blocks){return blocks;}

test('flying straight on lets blocks go and is served; moving sideways past near houses is not',()=>{
  const near=[{x:60,y:0}];
  const ahead=city({blocks:near});busy(ahead.turns);for(let n=1;n<20;n++)ahead.pass(picture(n,{x:n*2}));
  assert.ok(ahead.turns.served>=8);
  const across=city({blocks:near});busy(across.turns);for(let n=1;n<20;n++)across.pass(picture(n,{y:n*6}));
  assert.equal(across.turns.served,0);
});

test('a pick, a block gone from memory, another size, another fineness or a moved city ask for a new walk',()=>{
  const changes={
    pick:({pass})=>pass(picture(3),{pass:1,isRender:false}),
    gone:({tiles})=>{tiles[0].contentReady=false;},
    fineness:({set})=>{set.memoryAdjustedScreenSpaceError=20;},
    moved:({set})=>{set._modelMatrixChanged=true;},
  };
  for(const [name,change] of Object.entries(changes)){
    const c=city();busy(c.turns);c.pass(picture(1));c.pass(picture(2));change(c);c.pass(picture(3));
    assert.equal(c.turns.served,0,name);
  }
  const c=city();busy(c.turns);c.pass(picture(1));c.pass(picture(2));
  const larger=picture(3);larger.context.drawingBufferWidth=900;c.pass(larger);assert.equal(c.turns.served,0);
  const late=city();busy(late.turns);late.pass(picture(1));late.pass(picture(2));late.pass(picture(5));assert.equal(late.turns.served,0,'a picture between them');
});

test('fades run by the clock of each picture, walked or not',()=>{
  let now=100;const {set,turns,pass}=city(),clock=tileVisibilityClock(set,()=>now);busy(turns);
  pass(picture(1));pass(picture(2));assert.equal(clock(),100);now=131;assert.equal(clock(),100,'one time for a picture');
  pass(picture(3));assert.equal(turns.kept,true);assert.equal(clock(),131);
});

test('another engine is left as it is',()=>{
  const set={getTraversal(){},_cache:{unloadTiles(){}}},before=set.getTraversal;
  assert.equal(new CityTurns({...C,VERSION:'1.150.0'},set).usable,false);assert.equal(set.getTraversal,before);
  assert.ok(CITY_TURNS.until<CITY_TURNS.from);
});

test('tiles that arrived are finished in the picture without a walk, and at the usual pace where no walk serves two',()=>{
  const {turns,pass}=city();assert.equal(turns.room,1);
  busy(turns);assert.equal(turns.room,1,'before the first walk');
  pass(picture(1));pass(picture(2));assert.equal(turns.room,2,'the next one has no walk');
  pass(picture(3));assert.equal(turns.kept,true);assert.equal(turns.room,0,'the next one walks');
  // Turning so fast that every picture walks: nothing is put off for good.
  for(let n=4;n<9;n++){pass(picture(n,{yaw:n*.3}));if(n>4)assert.equal(turns.room,1);}
});

test('a city that is hidden holds nothing up: what waits for its walk goes on',()=>{
  const {turns,pass}=city();busy(turns);
  for(const n of [1,2,3])pass(picture(n));
  assert.equal(turns.room,0);
  turns.load(30);assert.equal(turns.room,0,'the picture between is the ordinary case');
  turns.load(30);assert.equal(turns.room,1,'a picture has gone by that did not ask for the city');
  pass(picture(6));assert.equal(turns.kept,false);
});
