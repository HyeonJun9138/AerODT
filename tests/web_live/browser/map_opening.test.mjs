import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MapOpening,SETTLE_MS,SETTLE_SHARE,SOFT_END_MS,UNVEIL} from '../../../visualization/web/map_opening.js';
import {unveiled} from '../../../visualization/web/overview_share.js';

class V{
  constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  static clone(v){return new V(v.x,v.y,v.z);}
  static add(a,b){return new V(a.x+b.x,a.y+b.y,a.z+b.z);}
  static multiplyByScalar(v,s){return new V(v.x*s,v.y*s,v.z*s);}
  static equalsEpsilon(a,b,_relative,absolute){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)<=absolute;}
}
function harness(){
  let frames=0;
  const camera={positionWC:new V(0,0,6391000),directionWC:new V(.94,0,-.342),upWC:new V(.342,0,.94),positionCartographic:{height:20000},
    setView({destination,orientation}){this.positionWC=V.clone(destination);this.directionWC=orientation.direction;this.upWC=orientation.up;}};
  const scene={requestRender(){frames++;}},opening=new MapOpening({Cartesian3:V},{camera,scene});
  let now=1000;
  return {camera,scene,opening,get frames(){return frames;},run(ms,step=33){for(const end=now+ms;now<end;){now+=step;opening.step(now);}},
    away:()=>Math.hypot(camera.positionWC.x,camera.positionWC.z-6391000)};
}

test('the covered picture stands a few per cent back and without its network, and nothing moves until the cover goes',()=>{
  const h=harness();h.opening.stage();
  assert.ok(Math.abs(h.away()/(20000/.342)-SETTLE_SHARE)<.001);
  assert.deepEqual(h.scene.aerodtUnveil,{routes:0,ports:0,names:0});
  const back=h.away();h.run(500);assert.equal(h.away(),back);
  assert.equal(h.opening.settling,false);
});

test('the camera comes to rest where the view was, the routes first, then the vertiports, then the names, within two seconds',()=>{
  const h=harness();h.opening.stage();h.opening.play();h.run(33);
  assert.equal(h.opening.settling,true);
  let last=h.away(),steps=[];
  for(let k=0;k<12;k++){h.run(132);steps.push(last-h.away());last=h.away();}
  assert.ok(steps.every((s,i)=>s>=0&&(!i||s<=steps[i-1]+1e-6)),'slower and slower');
  const g=harness();g.opening.stage();g.opening.play();g.run(264);
  assert.ok(unveiled(g.scene,'routes')>0&&unveiled(g.scene,'names')===0);
  g.run(396);assert.ok(unveiled(g.scene,'routes')>unveiled(g.scene,'ports')&&unveiled(g.scene,'ports')>0);
  assert.ok(Math.max(SETTLE_MS,...Object.values(UNVEIL).map(([from,long])=>from+long))<=2000);
  g.run(1500);assert.equal(g.scene.aerodtUnveil,undefined);assert.equal(unveiled(g.scene,'names'),1);
  assert.equal(g.away(),0);assert.equal(g.opening.phase,'idle');
});

test('a hand has the camera at once, and what is not there yet comes quickly instead of all at once',()=>{
  const h=harness();h.opening.stage();h.opening.play();h.run(400);
  const at=h.away(),names=unveiled(h.scene,'names');assert.ok(at>0&&names===0);
  h.opening.letGo();assert.equal(h.opening.settling,false);
  h.run(99);assert.equal(h.away(),at,'the camera is theirs');
  assert.ok(unveiled(h.scene,'names')>0&&unveiled(h.scene,'names')<1);
  h.run(SOFT_END_MS);assert.equal(h.scene.aerodtUnveil,undefined);
  // Whoever else moves the camera has taken it over as well.
  const g=harness();g.opening.stage();g.opening.play();g.run(300);g.camera.positionWC=new V(5,6,7e6);g.run(33);
  assert.deepEqual({...g.camera.positionWC},{x:5,y:6,z:7e6});assert.equal(g.opening.settling,false);
});

test('a frame that took long carries the show on by one step only',()=>{
  const h=harness();h.opening.stage();h.opening.play();h.run(33);const before=h.away();
  h.opening.step(9000);assert.ok(before-h.away()<before*.12);
});

test('the map opens at the view it is made ready for: no flight, no far Earth, and no second show on an open map',()=>{
  const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
  const globe=read('visualization/web/globe.js'),app=read('platform/web/app.js');
  assert.match(globe,/this\.opening=new MapOpening\(C,v\);\s*v\.camera\.setView\(this\.overviewPose\(\)\);/);
  assert.doesNotMatch(globe,/entry_flight|ENTRY\./);
  const mode=app.slice(app.indexOf('const openMode=async'),app.indexOf('const selectDronePlace='));
  assert.match(mode,/opening=!entered/);
  assert.match(mode,/if\(region\)await globe\.stageOpening\(\{show:opening&&!reducedMotion/);
  assert.match(mode,/finally\{hourLook=null;cover\.close\(\);globe\.coverMap\(-1\);globe\.playOpening\(\);releaseMap\(\);\}/);
  assert.ok(mode.indexOf("appSidebar?.show({surface:'map'")<mode.indexOf('await readyMap('),'the map has its shape before its first view is waited for');
});
