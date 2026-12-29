import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pickGround,clearanceHeight,lookBelowFirst,SurfaceReadiness} from '../../../visualization/web/camera_surface.js';
test('camera range uses rendered terrain before ellipsoid fallback',()=>{
 const terrain={x:1},ellipsoid={x:2};let fallbacks=0;
 const camera={getPickRay:()=>({ray:true}),pickEllipsoid:()=>{fallbacks++;return ellipsoid;}};
 const scene={globe:{pick:()=>terrain}};
 assert.equal(pickGround(camera,scene,{},{}),terrain);assert.equal(fallbacks,0);
 scene.globe.pick=()=>undefined;assert.equal(pickGround(camera,scene,{},{}),ellipsoid);
});
test('camera ground clearance never confuses DEM height with sea level',()=>{
 assert.equal(clearanceHeight(105,100),120);assert.equal(clearanceHeight(200,100),200);
 assert.equal(clearanceHeight(-450,-430),-410);assert.equal(clearanceHeight(10,undefined),20);
});
test('buildings wait for initial terrain; nearby tile refinement does not flash; relocation gates again',()=>{
 const gate=new SurfaceReadiness();
 assert.equal(gate.update(false,true,{x:0,y:0,z:0},3000),false);
 assert.equal(gate.update(true,false,{x:0,y:0,z:0},3000),false);
 assert.equal(gate.update(true,true,{x:0,y:0,z:0},3000),true);
 assert.equal(gate.update(true,false,{x:10,y:0,z:0},300),true);
 assert.equal(gate.update(true,false,{x:100000,y:0,z:0},300),false);
 assert.equal(gate.update(true,true,{x:100000,y:0,z:0},300),true);
});

test('a pursuit across a city keeps the local surface; a distant jump waits again',()=>{
 const gate=new SurfaceReadiness();
 assert.equal(gate.update(true,true,{x:0,y:0,z:0},600),true);
 // 250 m/s for a minute, tiles never all finished while the camera moved.
 assert.equal(gate.update(true,false,{x:15000,y:0,z:0},600),true);
 assert.equal(gate.update(true,false,{x:25000,y:0,z:0},600),false,'beyond the region the terrain is unknown');
 assert.equal(gate.update(true,false,{x:0,y:0,z:0},30000),false,'altitude releases buildings regardless');
});

// The engine's own way of keeping the camera off the ground (CesiumJS 1.143: Scene.initializeFrame and render,
// ScreenSpaceCameraController), with z for the height: a mountain of 600 m in the west, a valley of 40 m in the east.
// A picture reads the input first, then sees whether the camera has moved, and only then is the camera set by the map.
const GROUND=p=>p.x<1000?600:40;
const engine=()=>{
 const scene={camera:{positionWC:{x:0,y:0,z:3000}},_globeHeightDirty:true,_globeHeight:undefined,last:0,looks:0,drawn:null,
  initializeFrame(){
   if(this._globeHeightDirty){this._globeHeight=GROUND(this.camera.positionWC);this._globeHeightDirty=false;this.looks++;}
   const p=this.camera.positionWC,change=this._globeHeight-this.last,steady=Math.abs(change/this.last)<=.1;
   if(steady&&p.z<this._globeHeight+20)p.z=this._globeHeight+20;
   this.last=steady?this._globeHeight:this.last+change*.1;
   return 'begun';
  },
  render(){const p=this.camera.positionWC,d=this.drawn;if(!d||p.x!==d.x||p.y!==d.y||p.z!==d.z){this._globeHeightDirty=true;this.drawn={...p};}}};
 const pictures=(count,set)=>{for(let k=0;k<count;k++){scene.initializeFrame();scene.render();set?.(scene.camera,k);}};
 return {scene,pictures};
};
test('after a cut the camera is kept off the ground where it is, not off the ground it has left',()=>{
 const cut=(prepare,z)=>{
  const {scene,pictures}=engine();prepare(scene);pictures(90);
  pictures(1,camera=>{camera.positionWC={x:9000,y:0,z};});pictures(120);
  return scene.camera.positionWC.z;
 };
 assert.equal(cut(()=>{},230),620,'left alone the engine lifts it over the mountain it came from');
 assert.equal(cut(lookBelowFirst,230),230,'to an aircraft lower than that mountain');
 assert.equal(cut(lookBelowFirst,45),60,'and it is still kept off the ground there');
});
test('the ground under a moving camera is looked up once a picture, under one that stands not again',()=>{
 for(const prepare of [()=>{},lookBelowFirst]){
  const {scene,pictures}=engine();prepare(scene);pictures(10);
  const looks=scene.looks;pictures(50);assert.equal(scene.looks,looks);
  pictures(50,camera=>{camera.positionWC={...camera.positionWC,x:camera.positionWC.x+5};});
  assert.ok(scene.looks-looks<=51,`${scene.looks-looks} looks in 50 pictures`);
 }
});
test('the map has the engine look before it reads the input, with the camera back at its goal',async()=>{
 const {scene}=engine();lookBelowFirst(scene);assert.equal(scene.initializeFrame(),'begun');
 lookBelowFirst({});lookBelowFirst(undefined);
 // Each wrapper runs before the one that was there: the camera goes back to its goal, then the ground is looked up.
 const source=(await readFile(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8')).replaceAll('\r\n','\n');
 const look=source.indexOf('\n    lookBelowFirst(v.scene);\n'),restore=source.indexOf('glide.restore(this.camera);pointer?.arrive();return initializeFrame');
 assert.ok(look>0&&restore>look);
});
