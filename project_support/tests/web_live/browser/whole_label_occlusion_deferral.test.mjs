// The occlusion sweep is asked for in postRender but runs in the next task,
// so its depth reads wait for the GPU outside the frame's own task.
import test from 'node:test';
import assert from 'node:assert/strict';
import {WholeLabelOcclusion} from '../../../../digital_twin/visualization/web/whole_label_occlusion.js';

function fixture(){
 const reads=[];
 const scene={mode:3,pickPositionSupported:true,pickPosition:p=>{reads.push([p.x,p.y]);return {x:0,y:0,z:50};}};
 const viewer={scene,camera:{positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:1}},canvas:{clientWidth:800,clientHeight:600}};
 const C={Cartesian2:class{constructor(x,y){this.x=x;this.y=y;}},SceneTransforms:{worldToWindowCoordinates:()=>({x:400,y:300})},SceneMode:{SCENE2D:2}};
 const items=new Map([[0,{entity:{kind:'uam'},lod:'model',position:{x:0,y:0,z:100},labelRect:{width:40,height:16},label:{text:'UAM',show:true}}]]);
 const queued=[];
 const check=new WholeLabelOcclusion(C,viewer,items);
 check.defer=fn=>{queued.push(fn);return queued.length;};
 return {reads,items,item:items.get(0),check,queued,collection:null};
}

test('a scheduled sweep reads nothing until its task runs, then hides the blocked name',()=>{
 const f=fixture();
 f.check.schedule();
 assert.equal(f.reads.length,0,'postRender itself reads no depth');
 assert.equal(f.queued.length,1);
 f.check.schedule();f.check.schedule();
 assert.equal(f.queued.length,1,'one task at a time');
 f.queued[0]();
 assert.ok(f.reads.length>0);
 assert.equal(f.item.label.show,false);
 f.check.schedule();
 assert.equal(f.queued.length,2,'after it ran, the next frame may ask again');
});

test('depth checks never block on an unfinished frame, and motion and disposal retire GPU fences',()=>{
 const f=fixture(),deleted=[];let result=1,seq=0;
 const gl={TIMEOUT_EXPIRED:1,CONDITION_SATISFIED:2,fenceSync:()=>++seq,
   clientWaitSync:(sync,flags,timeout)=>{assert.equal(timeout,0);return result;},deleteSync:id=>deleted.push(id)};
 f.check.viewer.scene.context={_gl:gl};
 f.check.schedule();f.queued.shift()();assert.equal(f.reads.length,0);
 f.check.schedule({moving:true});assert.deepEqual(deleted,[1]);
 while(f.queued.length)f.queued.shift()();assert.equal(f.reads.length,0);
 f.check.schedule();f.queued.shift()();result=2;f.queued.shift()();
 assert.ok(f.reads.length);assert.deepEqual(deleted,[1,2]);
 f.check.schedule({moving:true});f.check.schedule();f.check.dispose();assert.deepEqual(deleted,[1,2,3]);
});

test('operator motion is answered at once and makes a queued sweep a no-op',()=>{
 const f=fixture();
 f.check.schedule();
 f.check.schedule({moving:true});
 assert.equal(f.check.pending,null);
 f.queued[0]();
 assert.equal(f.reads.length,0,'the stale task reads nothing');
 f.check.schedule({moving:()=>false});
 assert.equal(f.queued.length,2);
 f.queued[1]();
 assert.ok(f.reads.length>0,'a fresh task after the motion reads again');
});

test('a task that runs at once leaves nothing marked as queued, and a disposed check never reads',()=>{
 const f=fixture();
 f.check.defer=fn=>{fn();};
 f.check.schedule();
 assert.ok(f.reads.length>0);
 assert.equal(f.check.deferred,null);
 const g=fixture();
 g.check.schedule();
 g.check.dispose();
 g.queued[0]();
 assert.equal(g.reads.length,0);
 g.check.schedule();
 assert.equal(g.queued.length,1,'nothing more is queued once disposed');
});

test('the production scheduler is a macrotask, not the render task',()=>{
 const f=fixture();
 const fresh=new WholeLabelOcclusion(f.check.C,f.check.viewer,f.items);
 assert.equal(typeof fresh.defer,'function');
 let ran=false;
 const token=fresh.defer(()=>{ran=true;});
 assert.equal(ran,false,'not run synchronously');
 assert.ok(token!==undefined);
 return new Promise(resolve=>setTimeout(()=>{assert.equal(ran,true);resolve();},20));
});

// ---- while the map's camera follows an aircraft --------------------------------
// Each sweep is a depth readback that waits for the GPU. While following, sweeps
// are at least FOLLOW_SWEEP_MS apart with no task queued between them, and a
// name already checked waits FOLLOW_RECHECK_MS; a new name is not held back.
function followFixture(count=3){
 let time=0;const queued=[];
 const C={Cartesian2:class{constructor(x,y){this.x=x;this.y=y;}},SceneMode:{SCENE2D:2},
  SceneTransforms:{worldToWindowCoordinates:(scene,p)=>({x:100+p.x,y:300})}};
 const scene={mode:3,pickPositionSupported:true,pickPosition:()=>undefined};
 const viewer={scene,camera:{positionWC:{x:0,y:0,z:0},directionWC:{x:0,y:0,z:1}},canvas:{clientWidth:800,clientHeight:600}};
 const items=new Map();
 const check=new WholeLabelOcclusion(C,viewer,items);
 check.now=()=>time;check.clock=()=>time;check.defer=fn=>{queued.push(fn);return queued.length;};
 // A name is put on an aircraft the way EntityScene puts one: and says so.
 const name=i=>{items.set(i,{entity:{kind:'uam'},lod:'model',position:{x:i*150,y:0,z:100},labelRect:{width:40,height:16},label:{text:'UAM',show:true}});check.labelAdded();};
 for(let i=0;i<count;i++)name(i);
 const sweeps=[];let tasks=0;
 // One display frame: postRender asks, the queued task runs after it.
 const frame=(ms=16)=>{
  time+=ms;const before=check.lastSweep;check.schedule();
  const run=queued.splice(0);tasks+=run.length;for(const task of run)task();
  if(check.lastSweep!==before&&Number.isFinite(check.lastSweep))sweeps.push(check.lastSweep);
 };
 return {check,items,frame,name,sweeps,get tasks(){return tasks;},get time(){return time;}};
}

// Every check time of every name over `frames` frames of `ms`.
function watch(f,frames,ms=16){
 const checks=new Map([...f.items].map(([key,item])=>[key,[item.occlusionAt]]));
 for(let i=0;i<frames;i++){
  f.frame(ms);
  for(const [key,item] of f.items)if(item.occlusionAt!==checks.get(key).at(-1))checks.get(key).push(item.occlusionAt);
 }
 return checks;
}

test('while following, a name is checked once a second, and a sweep that finds none due waits 500 ms',()=>{
 const f=followFixture(3);f.check.setCameraFollowing(true);
 // The names are new: each is checked once at the ordinary pace first.
 for(let i=0;i<40&&!f.check.quiet();i++)f.frame();
 assert.ok([...f.items.values()].every(item=>Number.isFinite(item.occlusionAt)),'every name checked once');
 assert.equal(f.check.quiet(),true);assert.ok(f.time<=400,`quiet after ${f.time} ms`);
 const sweeps0=f.sweeps.length,tasks0=f.tasks;
 const checks=watch(f,625);
 const sweeps=f.sweeps.slice(sweeps0);
 // At the ordinary pace that is a sweep every ~100 ms and a task every frame (about 90 and 625 in 10 s).
 assert.ok(sweeps.length<=40,`${sweeps.length} sweeps in 10 s`);
 assert.ok(f.tasks-tasks0<=200,`${f.tasks-tasks0} tasks in 10 s`);
 for(const times of checks.values()){
  assert.ok(times.length>=7,'every name is still checked');
  for(let i=1;i<times.length;i++){
   assert.ok(times[i]-times[i-1]>=1000,'and checked again no sooner than a second later');
   assert.ok(times[i]-times[i-1]<=1600,`nor much later: ${times[i]-times[i-1]} ms`);
  }
 }
});

test('while following, a screen of names comes round as fast as at the ordinary pace',()=>{
 // A sweep near a deck reads about one name; at a fixed 500 ms between sweeps twelve
 // names would each wait six seconds, floating through a building all that time.
 const f=followFixture(12);f.check.setCameraFollowing(true);
 for(let i=0;i<200&&!f.check.quiet();i++)f.frame();
 const checks=watch(f,625);
 for(const times of checks.values()){
  assert.ok(times.length>=6,`every name is checked: ${times.length}`);
  for(let i=1;i<times.length;i++)assert.ok(times[i]-times[i-1]<=1800,`a name waits ${times[i]-times[i-1]} ms`);
 }
});

test('a new name while following is checked at the ordinary pace, then the quiet pace resumes',()=>{
 const f=followFixture(3);f.check.setCameraFollowing(true);
 for(let i=0;i<200;i++)f.frame();
 assert.equal(f.check.quiet(),true);
 const added=f.time;f.name(3);
 assert.equal(f.check.quiet(),false,'a name waits for its first check');
 for(let i=0;i<16;i++)f.frame();
 const first=f.items.get(3).occlusionAt;
 assert.ok(Number.isFinite(first)&&first-added<=250,`the new name was checked ${first-added} ms after it appeared`);
 for(let i=0;i<20&&!f.check.quiet();i++)f.frame();
 assert.equal(f.check.quiet(),true,'and once it has been checked the quiet pace resumes');
 const checks=watch(f,200);
 for(const times of checks.values())for(let i=1;i<times.length;i++)assert.ok(times[i]-times[i-1]>=1000);
});

test('leaving the follow restores the ordinary pace at once, and operator motion is still answered at once',()=>{
 const f=followFixture(3);f.check.setCameraFollowing(true);
 for(let i=0;i<200;i++)f.frame();
 f.check.setCameraFollowing(false);
 const from=f.sweeps.length,tasks=f.tasks;for(let i=0;i<62;i++)f.frame();
 assert.equal(f.tasks-tasks,62,'a task every frame, as before');
 const sweeps=f.sweeps.slice(from);
 assert.ok(sweeps.length>=8,`${sweeps.length} sweeps in one second`);
 f.check.setCameraFollowing(true);for(let i=0;i<40;i++)f.frame();
 f.check.schedule({moving:true});
 assert.equal(f.check.pending,null);assert.equal(f.check.lastSweep,-Infinity);
 const before=f.sweeps.length;f.frame();
 assert.equal(f.sweeps.length,before+1,'the first still frame after motion sweeps at once');
});
