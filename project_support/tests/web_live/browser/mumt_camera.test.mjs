// The MUMT maps' camera (digital_twin/visualization/web/mumt_camera.js): a click glides from the
// view as it is, never turning or jumping in its first frame, and hands over to the entity view
// at the end. Checked on a flat world (east-north-up is the world's own frame) with a small
// stand-in for the few Cesium pieces the glide uses.
import test from 'node:test';
import assert from 'node:assert/strict';
import {GLIDE_MAX_MS,GLIDE_MIN_MS,GLIDE_PER_TENFOLD_MS,GLIDE_STEP_MAX_MS,MumtCamera,glideMs} from '../../../../digital_twin/visualization/web/mumt_camera.js';

function Cartesian3(x=0,y=0,z=0){this.x=x;this.y=y;this.z=z;}
const out=(r,x,y,z)=>{r??=new Cartesian3();r.x=x;r.y=y;r.z=z;return r;};
Object.assign(Cartesian3,{
  clone:(a,r)=>out(r,a.x,a.y,a.z),add:(a,b,r)=>out(r,a.x+b.x,a.y+b.y,a.z+b.z),subtract:(a,b,r)=>out(r,a.x-b.x,a.y-b.y,a.z-b.z),
  multiplyByScalar:(a,s,r)=>out(r,a.x*s,a.y*s,a.z*s),magnitude:a=>Math.hypot(a.x,a.y,a.z),dot:(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z,
  normalize:(a,r)=>{const m=Math.hypot(a.x,a.y,a.z);return out(r,a.x/m,a.y/m,a.z/m);},
  lerp:(a,b,t,r)=>out(r,a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,a.z+(b.z-a.z)*t),
  cross:(a,b,r)=>out(r,a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x),UNIT_Z:new Cartesian3(0,0,1),
});
function Matrix4(){}
Object.assign(Matrix4,{IDENTITY:{},inverseTransformation:frame=>frame,multiplyByPointAsVector:(_frame,v,r)=>Cartesian3.clone(v,r),
  multiplyByPoint:(frame,p,r)=>Cartesian3.subtract(p,frame.origin,r)});
Cartesian3.fromDegrees=(lon,lat,height=0)=>new Cartesian3(lon*1e5,lat*1e5,height);
function HeadingPitchRange(heading,pitch,range){Object.assign(this,{heading,pitch,range});}
const C={Cartesian3,Matrix4,HeadingPitchRange,EasingFunction:{CUBIC_IN_OUT:'cubic'},
  BoundingSphere:{fromPoints:points=>({center:points[0],radius:Math.max(1,...points.map(p=>Cartesian3.magnitude(Cartesian3.subtract(p,points[0]))))})},
  Transforms:{eastNorthUpToFixedFrame:origin=>({origin})},Ellipsoid:{WGS84:{geodeticSurfaceNormal:(_p,r)=>out(r,0,0,1)}}};
function viewer(position,direction,up){
  const camera={positionWC:position,directionWC:direction,upWC:up,heading:0,views:[],
    cancelFlight(){},lookAtTransform(){},
    setView({destination,orientation}){this.positionWC=Cartesian3.clone(destination);this.directionWC=Cartesian3.clone(orientation.direction);
      this.upWC=Cartesian3.clone(orientation.up);this.views.push({position:this.positionWC,direction:this.directionWC});}};
  return {camera,trackedEntity:undefined,scene:{requestRender(){}},isDestroyed:()=>false};
}
const angle=(a,b)=>Math.acos(Math.max(-1,Math.min(1,Cartesian3.dot(a,b)/(Cartesian3.magnitude(a)*Cartesian3.magnitude(b)))))*180/Math.PI;

test('a glide takes longer the further it zooms, within bounds',()=>{
  assert.equal(glideMs(100,100),GLIDE_MIN_MS);
  assert.equal(glideMs(50000,108),Math.round(GLIDE_MIN_MS+GLIDE_PER_TENFOLD_MS*Math.log10(50000/108)));
  assert.ok(glideMs(2000,100)<glideMs(50000,100));
  assert.equal(glideMs(5e9,10),GLIDE_MAX_MS);
});

test('following glides from the view as it is: no turn or jump at first, behind the aircraft at the end',()=>{
  const view=viewer(new Cartesian3(0,-30000,25000),new Cartesian3(0,0,-1),new Cartesian3(0,1,0));
  const camera=new MumtCamera(C,view);
  let at=new Cartesian3(0,0,6000);
  const entity={},behind=new Cartesian3(0,-100,30);
  camera.follow(entity,()=>at,behind);
  const glide=camera.glide,started=glide.started;
  assert.ok(camera.approaching&&glide.ms>GLIDE_MIN_MS,'a 300-fold zoom takes its time');
  // A fast aircraft heading east, a frame every 16 ms.
  let previous=null,largestTurn=0,firstMove=null;
  for(let ms=0;ms<=glide.ms+16;ms+=16){
    at=new Cartesian3(ms*.25,0,6000);
    camera.step(started+ms);
    const now=view.camera.views.at(-1);
    if(previous){largestTurn=Math.max(largestTurn,angle(previous.direction,now.direction));firstMove??=Cartesian3.magnitude(Cartesian3.subtract(now.position,previous.position));}
    else{
      assert.ok(Cartesian3.magnitude(Cartesian3.subtract(now.position,new Cartesian3(0,-30000,25000)))<1,'starts where the view was');
      assert.ok(angle(now.direction,new Cartesian3(0,0,-1))<.01,'and looking the way it looked');
    }
    previous=now;
  }
  // The old approach turned onto the aircraft in one frame (7 to 16° on the pages).
  assert.ok(largestTurn<2,`turns gently, ${largestTurn.toFixed(2)}° at most in a frame`);
  assert.ok(firstMove<20,`moves off slowly, ${firstMove.toFixed(1)} m in the second frame`);
  const end=view.camera.views.at(-1);
  assert.ok(Cartesian3.magnitude(Cartesian3.subtract(end.position,Cartesian3.add(at,behind)))<1,'ends behind and above the aircraft');
  assert.ok(angle(end.direction,Cartesian3.subtract(at,end.position))<.01,'looking at it');
  assert.equal(view.trackedEntity,entity,'and Cesium\'s entity view takes over');
  assert.equal(entity.viewFrom,behind);
  assert.equal(camera.approaching,false);
});

test('a stalled frame slows a glide for a moment instead of making it jump',()=>{
  const view=viewer(new Cartesian3(0,-30000,25000),new Cartesian3(0,0,-1),new Cartesian3(0,1,0));
  const camera=new MumtCamera(C,view),at=new Cartesian3(0,0,6000);
  camera.follow({},()=>at,new Cartesian3(0,-100,30));
  const glide=camera.glide;
  for(let ms=0;ms<=glide.ms/2;ms+=16)camera.step(glide.started+ms);
  const before=Cartesian3.clone(view.camera.positionWC),elapsed=glide.elapsed;
  camera.step(glide.started+glide.ms/2+400);
  assert.equal(glide.elapsed-elapsed,GLIDE_STEP_MAX_MS,'a 400 ms frame counts as 40 ms of the glide');
  const moved=Cartesian3.magnitude(Cartesian3.subtract(view.camera.positionWC,before));
  // Mid-glide is its quickest part; 400 ms of it would close three quarters of the way.
  assert.ok(moved/Cartesian3.magnitude(Cartesian3.subtract(before,at))<.35,'so the view moves on only a frame or two\'s worth');
});

test('taking the camera during a glide stops it where it is and follows from there',()=>{
  const view=viewer(new Cartesian3(0,-20000,15000),new Cartesian3(0,0,-1),new Cartesian3(0,1,0));
  const camera=new MumtCamera(C,view),entity={},at=new Cartesian3(0,0,3000);
  camera.follow(entity,()=>at,new Cartesian3(0,-90,28));
  camera.step(camera.glide.started+camera.glide.ms/2);
  const held=Cartesian3.clone(view.camera.positionWC);
  camera.noteUser();
  assert.equal(camera.approaching,false);
  assert.equal(view.trackedEntity,entity);
  assert.ok(Cartesian3.magnitude(Cartesian3.subtract(Cartesian3.add(at,entity.viewFrom),held))<1,'from the place it had reached');
});

// The pages' map cover (planning/map_cover.js) sets the view while it is up with a flight of no
// duration and lets go of a follow first; both must leave the camera ready when the cover lifts.
test('a flight of no duration is a cut, and letting go of a follow moves nothing',()=>{
  const view=viewer(new Cartesian3(0,-30000,25000),new Cartesian3(0,0,-1),new Cartesian3(0,1,0));
  const flights=[];
  Object.assign(view.camera,{frustum:{fov:Math.PI/3,fovy:.63},flyToBoundingSphere:(_sphere,options)=>flights.push(options.duration)});
  const camera=new MumtCamera(C,view);
  assert.equal(camera.frame([{latitude:38,longitude:127.5},{latitude:38.2,longitude:127.7}],{duration:0,pitch:-Math.PI/2,fit:true}),true);
  assert.deepEqual(flights,[0],'handed to Cesium with no duration, which moves the camera at once');
  // A glide under way, then let go: it stops where it is, tracking ends, and the camera is not moved.
  const entity={};
  camera.follow(entity,()=>new Cartesian3(0,0,6000),new Cartesian3(0,-100,30));
  const views=view.camera.views.length;
  camera.follow(null);
  assert.equal(camera.approaching,false);
  assert.equal(view.trackedEntity,undefined);
  assert.equal(view.camera.views.length,views,'no camera move');
  assert.deepEqual(flights,[0],'and no flight');
});

test('a site is glided to and stays; under reduced motion it is a cut',()=>{
  const view=viewer(new Cartesian3(5000,-40000,30000),new Cartesian3(0,.6,-.8),new Cartesian3(0,.8,.6));
  const camera=new MumtCamera(C,view),site=new Cartesian3(0,0,400);
  camera.visit(site,{pitch:-.55,range:9000});
  const glide=camera.glide,ranges=[];
  for(let ms=0;ms<=glide.ms;ms+=16){camera.step(glide.started+ms);ranges.push(Cartesian3.magnitude(Cartesian3.subtract(view.camera.positionWC,site)));}
  camera.step(glide.started+glide.ms);
  // The distance closes evenly in proportion: its biggest proportional step is mid-way, never a rush at the end.
  const steps=ranges.slice(1).map((r,i)=>Math.abs(Math.log(r/ranges[i])));
  const at=steps.indexOf(Math.max(...steps))/steps.length;
  assert.ok(at>.35&&at<.65,`the quickest closing is ${Math.round(at*100)}% of the way through`);
  assert.ok(steps.slice(-5).every(step=>step<Math.max(...steps)/4),'and the last frames barely close');
  const end=view.camera.views.at(-1);
  assert.ok(Math.abs(Cartesian3.magnitude(Cartesian3.subtract(end.position,site))-9000)<1,'9 km from the site');
  assert.equal(view.trackedEntity,undefined,'nothing is followed');
  const still=viewer(new Cartesian3(5000,-40000,30000),new Cartesian3(0,.6,-.8),new Cartesian3(0,.8,.6));
  const cut=new MumtCamera(C,still,{reduced:()=>true});
  cut.visit(site,{pitch:-.55,range:9000});
  assert.equal(cut.approaching,false);
  assert.equal(still.camera.views.length,1,'one move, straight there');
});
