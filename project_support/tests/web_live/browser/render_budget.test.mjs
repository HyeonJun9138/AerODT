import test from 'node:test';
import assert from 'node:assert/strict';
import {CameraRenderBudget,scenarioAnimationBudget} from '../../../../digital_twin/visualization/web/render_budget.js';
test('scheduled playback sheds secondary animation in stages and restores it on pause or exit',()=>{
 const budget=(clockRate,scenarioStream=true)=>scenarioAnimationBudget({clockRate,scenarioStream});
 const normal=budget(1);
 assert.equal(normal.actuatorMs,0);assert.equal(normal.passengerMs,0);
 for(const field of ['actuatorMs','lampMs','passengerMs']){
   assert.ok(normal[field]<budget(4)[field] && budget(4)[field]<budget(6)[field] && budget(6)[field]<budget(8)[field]);
 }
 assert.equal(budget(2),normal);assert.equal(budget(0),normal);assert.equal(budget(10,false),normal);
 assert.equal(scenarioAnimationBudget({scenarioStream:true,clockRate:1},true),budget(4));
 assert.equal(scenarioAnimationBudget({scenarioStream:true,clockRate:0},true),normal);
 assert.equal(scenarioAnimationBudget({scenarioStream:false,clockRate:1},true),normal);
});
test('cockpit translation does not lower clarity when head pose is unchanged',()=>{const b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});const c={positionWC:{x:0,y:0,z:0},directionWC:{x:1,y:0,z:0},upWC:{x:0,y:0,z:1}};for(let now=0;now<3000;now+=33){c.positionWC.x+=1;b.update(c,{now,frameMs:33,viewPose:[0,0,0,0,-.2,70,0,0,1]});}assert.equal(b.scale,1);assert.equal(b.moving,false);});

const camera=()=>({positionWC:{x:1,y:2,z:3},directionWC:{x:0,y:0,z:-1},upWC:{x:0,y:1,z:0}});
test('a released drag keeps the drawing buffer steady until its visible glide has ended',()=>{
 const b=new CameraRenderBudget(),c=camera();
 b.configure({minimumScale:.7,targetFps:60});b.update(c,{now:0,frameMs:16});
 c.positionWC.x++;b.update(c,{now:100,frameMs:40});
 c.positionWC.x++;assert.equal(b.update(c,{now:800,frameMs:40}),.85);
 for(let now=1000;now<=2200;now+=100){
   assert.equal(b.update(c,{now,frameMs:16,gliding:true}),.85);
   assert.equal(b.moving,true);
 }
 assert.equal(b.update(c,{now:2250,frameMs:16}),.85);
 assert.equal(b.moving,false,'ground refinement can resume as soon as the visible glide ends');
 assert.equal(b.update(c,{now:2700,frameMs:16}),.85);
 assert.ok(b.update(c,{now:3000,frameMs:16})>.85);
});
test('lens and orthographic zoom engage motion without camera translation',()=>{
 for(const key of ['fov','width','left','right','top','bottom']){
  const b=new CameraRenderBudget(),c=camera();c.frustum={[key]:1};
  for(let now=0;now<=1500;now+=50){c.frustum[key]+=.001;b.update(c,{now,frameMs:60});}
  assert.equal(b.moving,true,key);assert.equal(b.scale,.7,key);
  b.update(c,{now:2000,frameMs:16});assert.equal(b.moving,false,key);
 }
});
test('projection roundoff and first projection observation do not start motion',()=>{
 const b=new CameraRenderBudget(),c=camera();c.frustum={fov:1};
 for(let now=0;now<1000;now+=50){c.frustum.fov+=1e-8;b.update(c,{now,frameMs:60});}
 assert.equal(b.moving,false);assert.equal(b.scale,1);
});
test('motion budget reduces pixels only for sustained moving-camera load and restores crisp idle view',()=>{
 const b=new CameraRenderBudget(),c=camera();
 for(let now=0;now<=3000;now+=50){c.positionWC.x++;b.update(c,{now,frameMs:50});}
 assert.equal(b.scale,.7);assert.ok(b.scale*b.scale<.5,'half the moving-view pixels, not half the geometry');
 assert.equal(b.update(c,{now:3400,frameMs:50}),.7);
 // Still 50 ms a frame. Handing the whole buffer back the moment the camera
 // settles is what made this oscillate: the next touch of the camera took it
 // straight off again, so the buffer swung instead of settling.
 assert.equal(b.update(c,{now:3800,frameMs:50}),.7,'a display that still cannot pay does not get it back');
 assert.equal(b.update(c,{now:9000,frameMs:50}),.7,'and it does not get it back by waiting, either');
 // Once frames are cheap it climbs back, a step at a time.
 let scale=.7;for(let now=9400;now<=12000;now+=400)scale=b.update(c,{now,frameMs:14});
 assert.equal(scale,1,'and it does come all the way back');
});
test('fast motion, stationary GPU load and long scheduling gaps never blur the map',()=>{
 for(const kind of ['fast','idle','gap']){
  const b=new CameraRenderBudget(),c=camera();
  for(let now=0;now<6000;now+=100){if(kind!=='idle')c.positionWC.x++;b.update(c,{now,frameMs:kind==='gap'?1000:kind==='fast'?16:60});}
  assert.equal(b.scale,1,kind);
 }
});
test('isolated compilation stalls and coordinate roundoff do not trigger buffer resizing',()=>{
 const b=new CameraRenderBudget(),c=camera();
 for(let now=0;now<6000;now+=100){c.positionWC.x+=.00001;b.update(c,{now,frameMs:60});}
 assert.equal(b.scale,1);
 c.positionWC.x+=100;b.update(c,{now:6200,frameMs:70});
 assert.equal(b.update(c,{now:6300,frameMs:16}),1);
});
test('entry/morph disables adaptation and returns native resolution',()=>{
 const b=new CameraRenderBudget(),c=camera();
 for(let now=0;now<4000;now+=100){c.directionWC.x+=.001;b.update(c,{now,frameMs:50});}
 assert.equal(b.scale,.7);
 assert.equal(b.update(c,{now:4100,frameMs:50,enabled:false}),1);
});

test('rest after a scripted arrival never causes a delayed downscale and upscale',()=>{
 const b=new CameraRenderBudget(),c=camera();
 for(let now=0;now<=4300;now+=33){c.positionWC.x+=100;b.update(c,{now,frameMs:33,enabled:false});}
 for(let now=4300;now<=5500;now+=33){
  assert.equal(b.update(c,{now,frameMs:40}),1,'arrival layer work must keep its settled buffer');
  assert.equal(b.moving,false,'only actual operator movement starts a new navigation budget');
 }
 for(let now=5600;now<6100;now+=33){c.positionWC.x++;b.update(c,{now,frameMs:40});}
 assert.equal(b.moving,true);assert.equal(b.scale,.85,'subsequent real navigation still adapts');
});
test('approaching prepares the pixel budget immediately; idle restores native resolution',()=>{
 const b=new CameraRenderBudget(),c=camera();
 assert.equal(b.update(c,{now:0,frameMs:16,approaching:true}),.85);assert.equal(b.moving,true);
 // Cheap frames, so it climbs - but a step at a time, not a snap.
 assert.equal(b.update(c,{now:701,frameMs:16}),.9);assert.equal(b.moving,false);
 let scale=.9;for(let now=1101;now<=2200;now+=400)scale=b.update(c,{now,frameMs:16});
 assert.equal(scale,1);
});

test('the buffer settles instead of swinging when the camera is touched now and then',()=>{
 // Reported as the image going well, then not, then well again. Simulated
 // against this class before the restore was made gradual: a nudge every two
 // seconds swung the buffer 1.00-0.85-1.00 ten times in twelve seconds and
 // averaged 12.5 fps, against 15.9 fps for the same scene when the camera never
 // stopped and the buffer simply stayed down. Snapping back to full the instant
 // the camera settled put the whole cost on again every time.
 const b=new CameraRenderBudget(),c=camera();b.configure({minimumScale:.7,targetFps:30});
 let now=0,scale=1,flips=0,previous=1,direction=0;
 while(now<12000){
  // A frame costs less when the buffer is smaller; half of it is fixed.
  const frameMs=83*(.5+.5*scale*scale);
  now+=frameMs;
  if(now%2000<150)c.positionWC.x++;
  scale=b.update(c,{now,frameMs,relative:true});
  const step=Math.sign(scale-previous);
  if(step!==0&&direction!==0&&step!==direction)flips++;
  if(step!==0)direction=step;
  previous=scale;
 }
 assert.ok(flips<=1,`the buffer changed direction ${flips} times; it must settle, not oscillate`);
 assert.equal(scale,.7,'and it settles at the floor it was heading for');
});
test('tracking world translation is not mistaken for operator navigation',()=>{
 const b=new CameraRenderBudget(),c=camera();
 Object.assign(c,{position:{x:0,y:0,z:600},direction:{x:0,y:0,z:-1},up:{x:0,y:1,z:0}});
 for(let now=0;now<3000;now+=33){c.positionWC.x+=100;b.update(c,{now,frameMs:33,relative:true});}
 assert.equal(b.scale,1);assert.equal(b.moving,false);
 for(let now=3000;now<=3300;now+=33){c.position.x++;b.update(c,{now,frameMs:33,relative:true});}
 assert.equal(b.scale,.85,'actual orbit responds in hundreds of milliseconds, not several seconds');
 assert.equal(b.moving,true);
});

// Aircraft yaw must count even with a completely still head; translation must not.
test('cockpit body yaw engages streaming budget without head input or resolution preference changes',async()=>{
 const {cockpitBudgetPose}=await import('../../../../digital_twin/visualization/web/render_budget.js');
 const b=new CameraRenderBudget(),c=camera();c.frustum={fov:1.2};
 for(let now=0;now<2000;now+=50){
  const yaw=now*.00021;c.directionWC={x:Math.cos(yaw),y:Math.sin(yaw),z:0};
  c.upWC={x:0,y:0,z:1};c.positionWC.x+=2;
  b.update(c,{now,frameMs:60,relative:true,viewPose:cockpitBudgetPose(c)});
 }
 assert.equal(b.moving,true);assert.equal(b.scale,.7);
 const stable=new CameraRenderBudget();
 for(let now=0;now<2000;now+=50){c.positionWC.x+=2;stable.update(c,{now,frameMs:60,relative:true,viewPose:cockpitBudgetPose(c)});}
 assert.equal(stable.moving,false);assert.equal(stable.scale,1);
});
// A cockpit is main-thread bound (measured 2026-09-19 on a 3080: nearly every
// frame a long task), so cutting its pixels bought nothing, and each step of
// the ladder reallocated every framebuffer: a hitch on the way down and six on
// the way back up, after every turn. Motion is still reported, for the
// streaming budgets that do help while the view changes.
test('a cockpit holding its resolution still reports body yaw as motion and never steps the buffer',async()=>{
 const {cockpitBudgetPose}=await import('../../../../digital_twin/visualization/web/render_budget.js');
 const b=new CameraRenderBudget(),c=camera();c.frustum={fov:1.2};b.configure({minimumScale:.7,targetFps:60});
 const scales=new Set();
 for(let now=0;now<4000;now+=50){
  const yaw=now*.00021;c.directionWC={x:Math.cos(yaw),y:Math.sin(yaw),z:0};c.upWC={x:0,y:0,z:1};c.positionWC.x+=2;
  scales.add(b.update(c,{now,frameMs:60,relative:true,viewPose:cockpitBudgetPose(c),holdResolution:true}));
 }
 assert.equal(b.moving,true);assert.deepEqual([...scales],[1]);
 // Reallocating the OIT buffer is synchronous. Keep the old size during a
 // seat change, then regain full resolution once in a settled, affordable view.
 const cut=new CameraRenderBudget(),still=camera();cut.configure({minimumScale:.7,targetFps:60});
 for(let now=0;now<=300;now+=33){still.positionWC.x+=100;cut.update(still,{now,frameMs:60});}
 assert.equal(cut.scale,.85,'the map cut the buffer for a slow orbit');
 const inside=(now,frameMs,changingSeat=false)=>cut.update(still,{now,frameMs,relative:true,viewPose:cockpitBudgetPose(still),holdResolution:true,changingSeat});
 assert.equal(inside(400,60),.85);
 assert.equal(inside(2900,60),.85,'an overloaded view keeps its current buffer');
 assert.equal(inside(3000,16,true),.85,'a new seat starts another quiet interval');
 assert.equal(inside(3500,16),.85);
 assert.equal(inside(5500,16),1);
 for(let now=5600;now<=6350;now+=33){still.positionWC.x+=100;cut.update(still,{now,frameMs:60});}
 assert.equal(cut.scale,.85);
});

// With the display's refresh period known (`displayMs`), slow means slow for
// that display. The fixed 26 ms counted every 31 ms frame of a 32 Hz display as
// slow: the buffer went to 70% on the first touch and never came back.
test('with the display period known a 32 Hz display keeps its full buffer, and a cut one comes back at rest',()=>{
 const P=31.25,c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});
 for(let now=0;now<3000;now+=P){c.positionWC.x++;assert.equal(b.update(c,{now,frameMs:P,displayMs:P,cpuMs:8}),1);}
 const legacy=new CameraRenderBudget();legacy.configure({minimumScale:.7,targetFps:60});
 for(let now=0;now<3000;now+=P){c.positionWC.x++;legacy.update(c,{now,frameMs:P});}
 assert.equal(legacy.scale,.7,'without the period every 31 ms frame is slow');
 for(let now=3000;now<9000;now+=P)legacy.update(c,{now,frameMs:P});
 assert.equal(legacy.scale,.7,'and the buffer never comes back');
 const cut=new CameraRenderBudget();cut.configure({minimumScale:.7,targetFps:60});
 cut.update(c,{now:-P,frameMs:P,displayMs:P,cpuMs:8});cut.scale=.7;
 let restored=null;
 for(let now=0;now<3000;now+=P){if(now<500)c.positionWC.x++;if(cut.update(c,{now,frameMs:P,displayMs:P,cpuMs:8})===1&&restored===null)restored=now;}
 assert.equal(restored,1687.5,'one step back to full, 1.2 s after the last movement at 468.75 ms');
});
test('with the display period known one touch of the camera costs one cut and one restore',()=>{
 // 60 Hz and GPU-bound: frames miss vsync while the camera moves, cheap at rest.
 for(const paced of [false,true]){
  const P=1000/60,c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});
  let now=0,scale=1,changes=0;const counts=[];
  const frame=(frameMs,move)=>{if(move)c.positionWC.x++;const next=b.update(c,{now,frameMs,cpuMs:6,...(paced?{displayMs:P}:{})});if(next!==scale){changes++;scale=next;}};
  for(let touch=0;touch<4;touch++){
   const before=changes;
   for(const end=now+2500;now<end;now+=P)frame(33,true);
   for(const end=now+4000;now<end;now+=P)frame(P,false);
   counts.push(changes-before);
  }
  if(paced)assert.deepEqual(counts,[2,2,2,2],'straight to the floor, straight back');
  else assert.deepEqual(counts,[8,8,8,8],'without the period (cpuMs alone changes nothing): 1-0.85-0.70, then six 0.05 steps');
  assert.equal(scale,1);
 }
});
test('with the display period known a frame bound by its main-thread work is not cut',()=>{
 const P=1000/60,c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});
 for(let now=0;now<3000;now+=P){c.positionWC.x++;b.update(c,{now,frameMs:40,displayMs:P,cpuMs:30});}
 assert.equal(b.moving,true);assert.equal(b.scale,1,'fewer pixels do not make the CPU faster');
 for(let now=3000;now<6000;now+=P){c.positionWC.x++;b.update(c,{now,frameMs:40,displayMs:P,cpuMs:8});}
 assert.equal(b.scale,.7,'the same slow frames with the GPU as the bottleneck are cut, once, to the floor');
});
test('with the display period known the approach is prepared with the same single cut',()=>{
 const P=1000/60,c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});
 assert.equal(b.update(c,{now:0,frameMs:P,approaching:true,displayMs:P,cpuMs:5}),.7);
 assert.equal(b.update(c,{now:1100,frameMs:P,displayMs:P,cpuMs:5}),.7,'not before the view has rested 1.2 s');
 assert.equal(b.update(c,{now:1250,frameMs:P,displayMs:P,cpuMs:5}),1);
 const busy=new CameraRenderBudget();busy.configure({minimumScale:.7,targetFps:60});
 for(let now=0;now<100;now+=P)busy.update(c,{now,frameMs:P,displayMs:P,cpuMs:14});
 assert.equal(busy.update(c,{now:100,frameMs:P,approaching:true,displayMs:P,cpuMs:14}),1,'a CPU-bound view keeps its buffer');
});
test('with the display period known a held cockpit buffer comes back on a 32 Hz display',()=>{
 const P=31.25,c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});b.scale=.85;
 const inside=(now,extra={})=>b.update(c,{now,frameMs:P,relative:true,viewPose:[0,0,1,1,0,0,0,0,1],holdResolution:true,...extra});
 inside(0);inside(2100);assert.equal(b.scale,.85,'31 ms is over the fixed 26 ms');
 inside(2200,{displayMs:P});assert.equal(b.scale,1);
});

test('an instant camera cut resets the motion budget without forgetting the target display or the user floor',()=>{
 const b=new CameraRenderBudget(),c=camera();
 b.configure({targetFps:30,minimumScale:.85});
 b.update(c,{now:0,frameMs:50});
 b.update(c,{now:80,frameMs:50,displayMs:16,approaching:true});
 assert.equal(b.scale,.85);
 b.snap();
 c.positionWC.z=120000;
 assert.equal(b.update(c,{now:110,frameMs:166,displayMs:16}),1);
 assert.equal(b.moving,false);
 assert.equal(b.minimumScale,.85);
 assert.equal(b.pacedInterval(16),1000/30);
 c.positionWC.z-=100;
 b.update(c,{now:155,frameMs:45,displayMs:16});
 assert.equal(b.moving,true,'ordinary controls continue to work');
});
