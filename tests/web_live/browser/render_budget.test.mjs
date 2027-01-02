import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {CameraRenderBudget,scenarioAnimationBudget} from '../../../visualization/web/render_budget.js';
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
test('an approach is motion but not cut for by itself; a cut buffer climbs back a step at a time',()=>{
 const b=new CameraRenderBudget(),c=camera();
 assert.equal(b.update(c,{now:0,frameMs:16,approaching:true}),1);assert.equal(b.moving,true);
 for(let now=33;now<=2000;now+=33)assert.equal(b.update(c,{now,frameMs:16,approaching:true}),1,'its frames are cheap');
 for(let now=2033;now<=2400;now+=33)b.update(c,{now,frameMs:40,approaching:true});
 assert.equal(b.scale,.85,'a slow one is adapted to like any other motion');
 // Cheap frames, so it climbs - but a step at a time, not a snap.
 assert.equal(b.update(c,{now:3101,frameMs:16}),.9);assert.equal(b.moving,false);
 let scale=.9;for(let now=3501;now<=4600;now+=400)scale=b.update(c,{now,frameMs:16});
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
 const {cockpitBudgetPose}=await import('../../../visualization/web/render_budget.js');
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
 const {cockpitBudgetPose}=await import('../../../visualization/web/render_budget.js');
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
// A display of known period whose frames cost `fixed` ms and, at the full buffer, `pixels` ms more. A frame is shown
// for whole refreshes, and no picture is drawn more often than about thirty times a second.
// With `clock` the card tells what it took, two frames later; `other` ms are the frame's that its clock does not see.
function display({fixed=0,pixels=0,period=1000/60,clock=false}){
 const b=new CameraRenderBudget(),c=camera(),paced=Math.round(1000/30/period),card=[];b.configure({minimumScale:.7,targetFps:30});
 const d={b,now:0,cuts:0,restores:0,scales:new Set(),smooth:null,
  frame({move=false,extra=0,other=0,...options}={}){
   const before=b.scale,ms=Math.max(paced,Math.ceil((fixed+pixels*before**2+extra+other)/period-1e-9))*period;
   d.now+=ms;d.smooth=d.smooth===null?ms:d.smooth*.75+ms*.25;if(move)c.positionWC.x++;
   if(clock)card.push({ms:options.card??fixed+pixels*before**2+extra,mark:{budget:b.mark}});
   const scale=b.update(c,{now:d.now,frameMs:d.smooth,lastMs:ms,displayMs:period,cpuMs:6,pixels:800000,
    ...(clock?{timed:card.length>2,graphics:card.length>2?card[card.length-3]:null}:{}),...options});
   if(scale<before)d.cuts++;if(scale>before)d.restores++;d.scales.add(scale);
  },
  run(seconds,options={}){
   d.cuts=d.restores=0;d.scales.clear();
   for(const end=d.now+seconds*1000;d.now<end;)d.frame(typeof options==='function'?options():options);
   return [d.cuts,d.restores];
  }};
 return d;
}
test('with the display period known one touch of the camera costs one cut and one restore',()=>{
 // Frames held by their pixels: three refreshes at the full buffer, two at the floor.
 const d=display({fixed:14,pixels:30}),counts=[];
 for(let touch=0;touch<4;touch++){
  const cut=d.run(3,{move:true}),rested=d.run(4);
  counts.push(cut[0]+rested[1]);
  assert.equal(cut[1]+rested[0],0,'nothing in between');assert.equal(d.b.scale,1);
 }
 assert.deepEqual(counts,[2,2,2,2],'straight to the floor, straight back');
 // Without the period the ladder is walked: 1-0.85-0.70, then six 0.05 steps.
 const c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});
 let now=0,scale=1;const walked=[];
 for(let touch=0;touch<4;touch++){
  let changes=0;
  const frame=(frameMs,move)=>{if(move)c.positionWC.x++;const next=b.update(c,{now,frameMs,cpuMs:6});if(next!==scale){changes++;scale=next;}now+=1000/60;};
  for(const end=now+2500;now<end;)frame(33,true);
  for(const end=now+4000;now<end;)frame(1000/60,false);
  walked.push(changes);
 }
 assert.deepEqual(walked,[8,8,8,8],'cpuMs alone changes nothing');assert.equal(scale,1);
});
// By its frame intervals a display can show 48.2 ms with 800,000 pixels and 48.4 with half of them (2026-12-28), and the
// buffer was still cut after seven seconds of rest, because 48 ms never met the condition for getting it back.
test('where fewer pixels shorten nothing they are given back within two seconds and not taken again',()=>{
 for(const period of [1000/144,1000/60,1000/32]){
  const d=display({fixed:48,period});
  while(d.b.scale===1&&d.now<10000)d.frame({move:true});
  assert.equal(d.b.scale,.7,'tried once');
  const cut=d.now;
  while(d.b.scale<1&&d.now<20000)d.frame({move:true});
  assert.ok(d.now-cut>=1000&&d.now-cut<2000,`given back in the same turn, after ${d.now-cut} ms`);
  for(let touch=0;touch<10;touch++){d.run(4,{move:true});assert.deepEqual([...d.scales],[1]);d.run(4);assert.deepEqual([...d.scales],[1]);}
 }
});
test('where they help a display that is slow at rest as well, both ways of drawing the same view confirm it once and the buffer then settles',()=>{
 // Four refreshes at the full buffer and three at the floor: neither is a picture thirty times a second.
 const d=display({fixed:14,pixels:50});
 assert.deepEqual(d.run(5,{move:true}),[1,0]);assert.equal(d.b.scale,.7);
 d.run(1.1);assert.deepEqual([...d.scales],[.7],'the view has to rest first');
 assert.deepEqual(d.run(4),[0,1],'then it is drawn both ways');assert.equal(d.b.worth,'still');assert.equal(d.b.scale,1);
 // Handing the pixels back after every touch only to take them again is the swing the restore condition is for.
 let changes=0;for(let touch=0;touch<8;touch++){d.run(.6,{move:true});changes+=d.cuts+d.restores;d.run(4);changes+=d.cuts+d.restores;}
 assert.equal(changes,1);assert.equal(d.b.scale,.7);
});
test('a turning view that got shorter frames for another reason does not leave the picture soft',()=>{
 const d=display({fixed:48});let heavy=true;
 while(d.b.scale===1)d.frame({move:true,extra:20});
 d.run(2,{move:true});assert.equal(d.b.worth,'moving','the first half of the turn looked at more');
 d.run(5);assert.equal(d.b.scale,1);assert.equal(d.b.worth,'none');
 d.run(5,{move:true});assert.deepEqual([...d.scales],[1]);
});
test('a movement during the comparison at rest puts it off instead of spoiling it',()=>{
 const d=display({fixed:14,pixels:50});d.run(5,{move:true});
 for(let k=0;k<4;k++){d.run(2.6);d.run(.4,{move:true});assert.equal(d.b.worth,'moving');}
 d.run(5);assert.equal(d.b.worth,'still');
});
// Built-in graphics on a 32 Hz display, measured 2026-12-29: 60 ms of drawing with all the pixels, 47 with half of
// them and half the samples. Both are shown for two refreshes, so by the intervals the gain is none.
test('the card\'s own clock sees a gain that whole refreshes hide, within a second, and is believed at rest',()=>{
 const scene={fixed:34,pixels:26,period:1000/32};
 const blind=display(scene);blind.run(12,{move:true});assert.equal(blind.b.worth,'none');assert.equal(blind.b.scale,1);
 const d=display({...scene,clock:true});
 while(d.b.scale===1&&d.now<10000)d.frame({move:true});
 assert.ok(d.now<1500,`cut after ${d.now} ms`);const cut=d.now;
 while(d.b.worth===null&&d.now<10000)d.frame({move:true});
 assert.equal(d.b.worth,'still');assert.ok(d.now-cut<1500,`known after ${d.now-cut} ms`);assert.equal(d.b.scale,.7);
 // Where the smaller picture does fit, one touch is one cut, the rest gives the pixels back, and nothing is drawn both ways.
 const quick=display({fixed:14,pixels:30,clock:true});
 for(let touch=0;touch<4;touch++){assert.deepEqual(quick.run(3,{move:true}),[1,0]);assert.deepEqual(quick.run(4),[0,1]);assert.equal(quick.b.worth,'still');}
});
test('by the card\'s clock a frame that is slow for another reason is not cut for, however long it lasts',()=>{
 // The picture takes 12 ms of the card; the frames wait for something else.
 const d=display({fixed:50,clock:true});
 assert.deepEqual(d.run(20,{move:true,card:12}),[0,0]);assert.equal(d.b.worth,null);
 // Nor where fewer pixels are known to help: this frame is not theirs.
 d.b.worth='still';assert.deepEqual(d.run(5,{move:true,card:12}),[0,0]);
 d.run(5,{move:true,card:48});assert.equal(d.b.scale,.7);
 // The card is late too, but the main thread is later: it is not the card the frame waits for.
 const both=display({fixed:50,clock:true});both.b.worth='still';
 assert.deepEqual(both.run(5,{move:true,card:36,cpuMs:44}),[0,0]);
});
test('a card that takes as long for half the pixels gives them back in the same turn, and is asked again after a pause',()=>{
 const d=display({fixed:48,clock:true});
 while(d.b.scale===1&&d.now<10000)d.frame({move:true});
 assert.equal(d.b.scale,.7);const cut=d.now;
 while(d.b.scale<1&&d.now<20000)d.frame({move:true});
 assert.ok(d.now-cut<1200,`given back after ${d.now-cut} ms`);assert.equal(d.b.helps,false);
 for(let touch=0;touch<5;touch++){d.run(3,{move:true});d.run(3);assert.deepEqual([...d.scales],[1]);}
 d.run(35);assert.deepEqual(d.run(5,{move:true}),[1,1],'another view a minute later is another question');
});
test('a card a little behind gives up a little, and the floor is for one that is not helped by that',()=>{
 // 36 ms with all the pixels, 29 with 85 % of the width.
 const d=display({fixed:10,pixels:26,clock:true});
 for(let touch=0;touch<3;touch++){d.run(4,{move:true});assert.deepEqual([...d.scales],[1,.85]);assert.deepEqual(d.run(4),[0,1]);}
 // 36.5 ms, but little of it is pixels: 33.9 at 85 %, 31.7 at the floor.
 const stubborn=display({fixed:27,pixels:9.5,clock:true});stubborn.run(.5);stubborn.b.worth='still';
 stubborn.run(6,{move:true});assert.deepEqual([...stubborn.scales],[1,.85,.7]);
});
// A view that takes `whole` ms of the card at its full size, half of them for its pixels.
const view=(d,whole,options={})=>()=>{const ms=whole*(1-.5*(1-d.b.scale**2));return {move:true,card:ms,extra:ms,...options};};
test('by the card\'s clock a view at rest gets every pixel back, whatever its frames wait for, and shows what the cut was worth',()=>{
 const d=display({clock:true});d.run(3,view(d,46));assert.equal(d.b.scale,.7);assert.equal(d.b.worth,'still');
 assert.ok(Math.abs(d.b.wholeMs-46)<.5,`${d.b.wholeMs} ms reckoned for the whole picture`);
 // The hand is still and the main thread is busy: no frame would ever be in time.
 assert.deepEqual(d.run(4,view(d,46,{move:false,other:40})),[0,1]);assert.equal(d.b.wholeMs,undefined);
 assert.deepEqual(d.run(3,view(d,46)),[1,0],'and the next turn is cut for at once');
 // Another place, where the triangles hold the card: seen at rest, small and whole, and not cut for in the next turns.
 const same=move=>({move,card:46,extra:46});
 d.run(2,same(true));d.run(4,same(false));assert.equal(d.b.worth,null);
 for(let turn=0;turn<3;turn++){d.run(4,same(true));assert.deepEqual([...d.scales],[1]);d.run(3,same(false));}
 // While something arrives the two pictures are not of the same view, and nothing is concluded.
 const loads=display({clock:true});loads.run(3,view(loads,46));let tiles=0;
 loads.run(4,()=>({card:46,extra:46,arrivals:[++tiles]}));assert.equal(loads.b.scale,1);assert.equal(loads.b.worth,'still');
});
test('a view that never rests gets its pixels back as soon as the whole picture would be in time, each time later in the same motion',()=>{
 const d=display({clock:true}),light=view(d,20),heavy=view(d,46);
 d.run(3,heavy);assert.equal(d.b.scale,.7);
 assert.deepEqual(d.run(20,heavy),[0,0],'46 ms are not in time');
 assert.deepEqual(d.run(2,light),[0,1]);
 assert.deepEqual(d.run(1.5,heavy),[1,0]);assert.deepEqual(d.run(2,light),[0,0],'not so soon again');assert.deepEqual(d.run(2,light),[0,1]);
 // The cockpit is handed the smaller picture of the chase before it.
 const seat=display({clock:true}),held=whole=>view(seat,whole,{holdResolution:true});
 seat.run(3,view(seat,46));assert.equal(seat.b.scale,.7);
 assert.deepEqual(seat.run(20,held(46)),[0,0],'where it would be late');assert.deepEqual(seat.run(2,held(20)),[0,1],'and where it would not');
 assert.deepEqual(seat.run(20,held(46)),[0,0],'a cockpit is never cut for');
});
test('pixels are the last thing to go: while the display has something else to give, a card a little behind is waited for',()=>{
 const cutAfter=(whole,spare)=>{const d=display({clock:true}),frame=view(d,whole,{spare});while(d.b.scale===1&&d.now<20000)d.frame(frame());return d.now;};
 assert.ok(cutAfter(37,false)<1200);assert.ok(cutAfter(50,true)<1200,'one that is far behind is not');
 const waited=cutAfter(37,true);assert.ok(waited>3000&&waited<4200,`${waited} ms`);
});
test('with the card\'s clock the display\'s period need not be known, and a slower pace gives the card more time',()=>{
 // Back from a hidden tab: the period is not read yet, and the main thread has much to catch up with.
 const quick=display({fixed:6,clock:true});quick.run(1,{move:true});
 assert.deepEqual(quick.run(6,{move:true,other:60,displayMs:undefined}),[0,0]);
 const blind=display({fixed:6});blind.run(1,{move:true});blind.run(6,{move:true,other:60,displayMs:undefined});
 assert.equal(blind.b.scale,.7,'by the intervals alone nothing else can be told');
 // 75 Hz: every third refresh, 40 ms.
 const calm=display({fixed:18,pixels:18,period:1000/75,clock:true});
 assert.deepEqual(calm.run(8,{move:true,paceMs:40}),[0,0]);
 assert.equal(calm.run(4,{move:true,paceMs:40,extra:10,card:46})[0],1);
});
test('what was learnt by the clock is not carried over to the intervals when the clock falls silent',()=>{
 const d=display({fixed:14,pixels:30,clock:true});d.run(3,{move:true});assert.equal(d.b.worth,'still');
 d.frame({move:true,timed:false,graphics:null});assert.equal(d.b.worth,null);
});
test('a quick card that something else holds up for seven pictures keeps every pixel',()=>{
 const d=display({fixed:6,clock:true});d.run(3,{move:true});
 d.scales.clear();for(let k=0;k<7;k++)d.frame({move:true,extra:54});
 for(const end=d.now+6000;d.now<end;)d.frame({move:true});
 assert.deepEqual([...d.scales],[1]);assert.equal(d.b.worth,null);
});
test('a cut that helps is kept although the view grows heavier while it is tried, and one that does not is given back',()=>{
 // From the river, 25 ms, into the city, 60 ms, within two seconds. Half of it goes with the pixels, or nothing does.
 const into=share=>{
  const d=display({clock:true});d.run(2,{move:true,card:25,extra:25});const from=d.now;
  d.run(8,()=>{const ms=Math.min(60,25+(d.now-from)*.0175)*(1-share+share*d.b.scale**2);return {move:true,card:ms,extra:ms};});
  return d;
 };
 const helped=into(.5);assert.equal(helped.b.scale,.7);assert.equal(helped.b.worth,'still');
 assert.ok(helped.cuts===2&&helped.restores===1,'once more whole, to be sure');
 const useless=into(0);assert.equal(useless.b.scale,1);assert.equal(useless.b.helps,false);assert.equal(useless.cuts,1);
});
test('a turn that brings in tiles all the time is cut for by the card\'s clock',()=>{
 let tiles=0;const loads=()=>({move:true,arrivals:[++tiles,0,0,undefined]});
 const d=display({fixed:14,pixels:30,clock:true});
 assert.deepEqual(d.run(3,loads),[1,0]);assert.equal(d.b.worth,'still');
 const blind=display({fixed:14,pixels:30});assert.deepEqual(blind.run(3,loads),[0,0]);
});
test('a reading from before a change of size, samples or place in the trial is not counted with those after it',()=>{
 const b=new CameraRenderBudget(),c=camera();b.configure({minimumScale:.7,targetFps:30});
 let now=0;const frame=(options={})=>{now+=62.5;c.positionWC.x++;b.update(c,{now,frameMs:62.5,lastMs:62.5,displayMs:31.25,cpuMs:6,pixels:800000,samples:2,timed:true,...options});};
 for(let k=0;k<6;k++)frame();
 const old=b.mark;assert.equal(old.settled&&old.moving,true);
 frame({graphics:{ms:60,mark:{budget:old}}});assert.equal(b.full.count,1);
 frame({samples:1});assert.equal(b.full.count,0,'one sample a pixel instead of two');
 frame({samples:1,graphics:{ms:60,mark:{budget:old}}});assert.equal(b.full.count,0);
 assert.equal(b.mark.settled,false,'nor the frames that carry the change');
 frame({samples:1,graphics:{ms:60,mark:{budget:b.mark}}});assert.equal(b.full.count,0);
 for(let k=0;k<4;k++)frame({samples:1});assert.equal(b.mark.settled,true);
 const whole=b.mark;b.resize(.7,now);frame({samples:1,graphics:{ms:60,mark:{budget:whole}}});
 assert.equal(b.cardMs,undefined,'nor what the card took for the whole picture, once it is smaller');
});
// A first turn over a new place: every tile that arrives makes its frame long at any size of the picture.
test('frames in which something arrived are no slow drawing: they start no cut and decide no trial',()=>{
 let tiles=0;const arriving={move:true,extra:40};
 const loads=()=>({...arriving,arrivals:[++tiles,0,0,undefined]});
 const d=display({fixed:20});
 assert.deepEqual(d.run(12,loads),[0,0],'60 ms a frame, all of it loading');
 assert.deepEqual(d.run(6,()=>({move:true,arrivals:[tiles,0,0,undefined]})),[0,0],'and drawing alone is quick');
 // Every third frame brings something: the two that follow it are the one that first draws it, and a clean one.
 const mixed=display({fixed:48});let k=0;
 mixed.run(20,()=>k++%3?{move:true,arrivals:[tiles]}:{move:true,extra:60,arrivals:[++tiles]});
 assert.equal(mixed.b.worth,'none','judged by the clean ones');assert.equal(mixed.b.scale,1);
 // Something still on its way that costs this frame nothing is no arrival.
 const waiting=display({fixed:14,pixels:30});waiting.run(4,{move:true,arrivals:[12,3,0,undefined]});
 assert.equal(waiting.b.scale,.7);
 // Where pixels are known to matter a view that loads is given them up as well, as it always was.
 waiting.run(4);assert.equal(waiting.b.scale,1);
 waiting.run(1,loads);assert.equal(waiting.b.scale,.7);
});
test('short touches that never show enough frames end in a pause, not in a resize per touch',()=>{
 const d=display({fixed:14,pixels:30});let cuts=0;
 const touch=()=>{d.run(.25,{move:true});cuts+=d.cuts;d.run(2);cuts+=d.cuts;assert.equal(d.b.scale,1,'the pixels are back at every rest');};
 for(let k=0;k<20;k++)touch();
 assert.equal(cuts,3);assert.equal(d.b.worth,null,'nothing is known, so nothing is decided');
 for(let k=0;k<30;k++)touch();
 assert.ok(cuts>3,'and it is tried again later');
 d.run(61);d.run(4,{move:true});assert.equal(d.b.worth,'moving','a longer turn settles it');
});
test('what a cut is worth is kept for the view size it was found at and for those it must hold at too',()=>{
 const at=pixels=>({move:true,pixels});
 const useless=display({fixed:48});useless.run(8,at(800000));assert.equal(useless.b.worth,'none');
 assert.deepEqual(useless.run(5,at(500000)),[0,0],'fewer pixels to give bring no more');
 assert.deepEqual(useless.run(8,at(800000)),[0,0]);
 assert.deepEqual(useless.run(8,at(2000000)),[1,1],'a much larger window is a new question');
 const useful=display({fixed:14,pixels:50});useful.run(5,at(2000000));assert.equal(useful.b.worth,'moving');
 useful.run(1,at(2400000));assert.equal(useful.b.worth,'moving');
 useful.frame(at(900000));assert.equal(useful.b.worth,null,'a much smaller one as well');
 // A programmatic cut forgets the old camera, not the display.
 useless.b.snap();assert.equal(useless.b.worth,'none');
});
test('a view whose buffer does not follow its motion is not measured or cut',()=>{
 const d=display({fixed:14,pixels:50});
 assert.deepEqual(d.run(8,{move:true,pixels:0}),[0,0]);assert.equal(d.b.moving,true);assert.equal(d.b.worth,null);
});
test('with the display period known a frame bound by its main-thread work is not cut',()=>{
 const d=display({fixed:14,pixels:30});
 assert.deepEqual(d.run(3,{move:true,cpuMs:30}),[0,0],'fewer pixels do not make the CPU faster');
 assert.equal(d.b.moving,true);
 assert.deepEqual(d.run(3,{move:true,cpuMs:8}),[1,0],'the same slow frames with the GPU as the bottleneck are cut, once, to the floor');
 assert.equal(d.b.scale,.7);
});
test('with the display period known an approach is not cut for by itself',()=>{
 const quick=display({fixed:20});
 assert.deepEqual(quick.run(4,{approaching:true}),[0,0]);assert.equal(quick.b.moving,true);
 // What it is slow with is mostly what it brings in, and that is not drawing.
 let tiles=0;const loading=display({fixed:14,pixels:30});
 assert.deepEqual(loading.run(4,()=>({approaching:true,extra:50,arrivals:[++tiles]})),[0,0]);
 const slow=display({fixed:14,pixels:30});
 assert.deepEqual(slow.run(4,{approaching:true}),[1,0],'slow drawing is cut there as in any other motion');
});
test('a cut that has shown nothing is not kept by the cockpit for frames that cannot pay',()=>{
 for(const worth of [null,'still']){
  const d=display({fixed:48});d.b.worth=worth;d.b.scale=.7;
  d.run(1.9,{holdResolution:true});assert.equal(d.b.scale,.7,'not during the seat change');
  d.run(1,{holdResolution:true});assert.equal(d.b.scale,worth?.7:1);
 }
});
test('with the display period known a held cockpit buffer comes back on a 32 Hz display',()=>{
 const P=31.25,c=camera(),b=new CameraRenderBudget();b.configure({minimumScale:.7,targetFps:60});b.scale=.85;
 const inside=(now,extra={})=>b.update(c,{now,frameMs:P,relative:true,viewPose:[0,0,1,1,0,0,0,0,1],holdResolution:true,...extra});
 inside(0);inside(2100);assert.equal(b.scale,.85,'31 ms is over the fixed 26 ms');
 inside(2200,{displayMs:P});assert.equal(b.scale,1);
});

test('an instant camera cut resets the motion budget without forgetting the target display or the user floor',()=>{
 const b=new CameraRenderBudget(),c=camera();
 b.configure({targetFps:30,minimumScale:.85});b.worth='moving';
 for(let now=-300;now<=80;now+=20){c.positionWC.x++;b.update(c,{now,frameMs:50,displayMs:16});}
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
test('the map gives the budget and the display resolution what a trial is judged by',()=>{
 const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 const frame=globe.slice(globe.indexOf('\n  frame() {'));
 assert.match(frame,/lastMs:this\.timing\.lastMs,pixels:this\.displayResolution\?\.motionPixels,arrivals:\[this\.pendingTiles,\s*city\?\.numberOfPendingRequests,city\?\.numberOfTilesProcessing,city\?\.numberOfTilesTotal,this\.vertiportLayer\?\.lastDeckFrame\]/);
 // A flight, a change of map or a recording is no view at rest, whatever the camera budget says of a hand on it. A
 // cockpit, whose attitude never stands still and whose pixels this budget holds, is judged by its frames as they come.
 // What of the ground and the city is still on its way: frames that come late because of it are waited out.
 assert.match(frame,/const loading=\(this\.pendingTiles\?\?0\)\+\(city\?\.numberOfPendingRequests\?\?0\)\+\(city\?\.numberOfTilesProcessing\?\?0\);/);
 assert.match(frame,/lastMs:this\.timing\.lastMs,arrived:this\.renderBudget\?\.arrived,\s*loading,\s*moving:moving&&!this\.cockpit\?\.active,scripted:Boolean\(this\.travelling\|\|this\.entryActive\|\|this\.opening\?\.settling\|\|this\.transitioning\|\|this\.recorder\|\|handover\|\|v\.scene\.aerodtSparing\)/);
 assert.match(frame,/const handover=!!this\.heldPicture\?\.watch;/);
 assert.match(frame,/holdResolution:Boolean\(handover\|\|this\.cockpit/);
 assert.ok(frame.indexOf('this.renderBudget?.update(')<frame.indexOf('this.displayResolution.observe('),'the budget knows of this frame first');
 // The card's own time goes to both, and the frame about to be drawn is marked once its size is settled. Not on a phone.
 assert.match(globe,/this\.graphicsTime=this\.handheld\?null:new GraphicsTime\(v\.scene\);/);
 assert.match(frame,/const graphics=this\.graphicsTime\?\.take\(\)\?\?null,timed=this\.graphicsTime\?\.answered===true;/);
 assert.match(frame,/cpuMs:info\.cpuMs,graphics,timed,samples:v\.scene\.msaaSamples,/);assert.match(frame,/recentMs:this\.timing\.recentMs,now,graphics,timed,/);
 assert.ok(frame.indexOf('this.displayResolution.applyMotion(')<frame.indexOf('this.graphicsTime.mark={budget:this.renderBudget?.mark,display:this.displayResolution?.mark}'));
});
