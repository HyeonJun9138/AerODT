import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {PointerDepth} from '../../../visualization/web/pointer_depth.js';

// A scene with as many frustums as there are packed depths, whose card answers when it is told to.
function scene(pixels=[[128,64,32,16]]){
 const read=[],deleted=[];let finished=false;
 const gl={SYNC_GPU_COMMANDS_COMPLETE:1,SYNC_STATUS:2,SIGNALED:3,fenceSync:()=>({}),deleteSync:sync=>deleted.push(sync),
  getSyncParameter:()=>finished?3:0};
 class PickDepth{constructor(index){this.index=index;this.framebuffer={index};}getDepth(){read.push(['waited',this.index]);return .5;}}
 const s={useDepthPicking:true,pickPositionSupported:true,drawingBufferWidth:2000,drawingBufferHeight:1000,
  frameState:{useLogDepth:true},opaqueFrustumNearOffset:.9999,
  canvas:{clientWidth:1000,clientHeight:500,getBoundingClientRect:()=>({left:100,top:50})},
  camera:{positionWC:{x:1,y:2,z:3},directionWC:{x:0,y:0,z:-1},upWC:{x:0,y:1,z:0},frustum:{fov:1},positionCartographic:{height:100}},
  defaultView:{frustumCommandsList:pixels.map((_,index)=>({near:index?1e4:.1,far:index?1e8:1e4})),pickDepths:pixels.map((_,index)=>new PickDepth(index))}};
 s.context={_gl:gl,readPixelsToPBO({x,y,framebuffer}){read.push(['asked',framebuffer.index,x,y]);
  return {getBufferData(out){out.set(pixels[framebuffer.index]);},destroy(){deleted.push(framebuffer.index);}};}};
 const clock={now:0},depth=new PointerDepth(s,{now:()=>clock.now});
 // One frame of the map: what the card finished, the engine's question if a drag begins, and the next reading.
 const frame=(x,y,{press=false,answer=true}={})=>{
  clock.now+=33;finished=answer;depth.arrive();
  const got=press?s.defaultView.pickDepths.map(p=>p.getDepth(s.context,(x-100)*2,1000-(y-50)*2)):null;
  depth.ask(x,y);return got;
 };
 return {s,read,deleted,clock,depth,frame};
}
// PickDepth.getDepth of the engine, for the same four bytes.
const engine=([r,g,b,a])=>{const v=[r,g,b,a].map(c=>c/255),k=[1,1/255,1/65025,1/16581375];return v[0]*k[0]+v[1]*k[1]+v[2]*k[2]+v[3]*k[3];};

test('a drag that begins under a resting pointer is answered without waiting for the card, in every frustum',()=>{
 const pixels=[[255,255,255,255],[128,64,32,16]],m=scene(pixels);
 m.frame(400,200);m.frame(400,200);
 assert.deepEqual(m.read,[['asked',0,600,700],['asked',1,600,700]],'the pixel the engine will ask for');
 m.frame(400,200);
 assert.deepEqual(m.frame(400,200,{press:true}),pixels.map(engine));
 assert.equal(m.read.filter(([kind])=>kind==='waited').length,0);
 assert.equal(m.deleted.length,3,'both buffers and the fence are given back');
});
test('another pixel, a moved camera, an old reading or a resized picture is read as it always was',()=>{
 const ready=()=>{const m=scene();for(let k=0;k<3;k++)m.frame(400,200);return m;};
 const ask=m=>m.s.defaultView.pickDepths[0].getDepth(m.s.context,600,700);
 {const m=ready();assert.notEqual(ask(m),.5);assert.equal(m.s.defaultView.pickDepths[0].getDepth(m.s.context,602,700),.5);}
 {const m=ready();m.s.camera.positionWC.x+=.5;assert.equal(ask(m),.5);}
 {const m=ready();m.s.camera.directionWC.x+=.005;assert.equal(ask(m),.5);}
 {const m=ready();m.s.camera.frustum.fov=.9;assert.equal(ask(m),.5);}
 {const m=ready();m.s.drawingBufferWidth=1700;assert.equal(ask(m),.5);}
 {const m=ready();m.s.defaultView.frustumCommandsList.push({near:1e4,far:1e8});assert.equal(ask(m),.5);}
 // Traffic goes on under the pointer: a reading that is not renewed for a while is of another picture.
 {const m=ready();for(let k=0;k<25;k++)m.frame(400,200,{answer:false});assert.equal(ask(m),.5);}
 // A map that draws nothing new still shows the picture that was read.
 {const m=ready();m.clock.now+=60000;assert.notEqual(ask(m),.5);}
});
test('a depth keeps its distance when the planes of the picture have changed since',()=>{
 const metres=(depth,{near,far})=>2**(depth*Math.log2(far-near+1))-1+near;
 const m=scene([[200,10,20,30]]);const [first]=m.s.defaultView.frustumCommandsList;Object.assign(first,{near:.1,far:1e5});
 for(let k=0;k<3;k++)m.frame(400,200);
 const before=metres(engine([200,10,20,30]),first);assert.ok(before>100&&before<1e5);
 for(const planes of [{near:.1,far:8e4},{near:60,far:2e5}]){
  Object.assign(first,planes);const [depth]=m.s.defaultView.pickDepths.map(p=>p.getDepth(m.s.context,600,700));
  assert.ok(Math.abs(metres(depth,planes)-before)<before*1e-6,`${metres(depth,planes)} m, not ${before} m`);
 }
 // Outside the picture's planes, or packed another way, the engine reads for itself.
 Object.assign(first,{near:.1,far:before/2});assert.equal(m.s.defaultView.pickDepths[0].getDepth(m.s.context,600,700),.5);
 const flat=scene([[200,10,20,30]]);flat.s.frameState.useLogDepth=false;for(let k=0;k<3;k++)flat.frame(400,200);
 const ask=()=>flat.s.defaultView.pickDepths[0].getDepth(flat.s.context,600,700);assert.equal(ask(),engine([200,10,20,30]));
 flat.s.defaultView.frustumCommandsList[0].far*=.9;assert.equal(ask(),.5);
 // Nothing drawn there stays nothing, whatever the planes.
 const sky=scene([[255,255,255,255]]);for(let k=0;k<3;k++)sky.frame(400,200);sky.s.defaultView.frustumCommandsList[0].far*=.5;
 assert.ok(sky.s.defaultView.pickDepths[0].getDepth(sky.s.context,600,700)>=1);
});
test('the picture comes back to its full size, and the pixel is read again at once',()=>{
 const m=scene();for(let k=0;k<3;k++)m.frame(400,200);
 const asked=()=>m.read.filter(([kind])=>kind==='asked').length;
 m.s.drawingBufferWidth=1600;m.s.drawingBufferHeight=800;const before=asked();m.frame(400,200);assert.equal(asked(),before+1);
});
test('nothing is read while the view moves, off the map, or while a reading is on its way; at rest it is renewed',()=>{
 const m=scene();
 for(let k=0;k<10;k++){m.s.camera.positionWC.x+=1;m.frame(400,200);}
 for(let k=0;k<10;k++)m.frame(undefined,undefined);
 for(let k=0;k<10;k++)m.frame(20,200);
 assert.equal(m.read.length,0);
 for(let k=0;k<10;k++)m.frame(400,200,{answer:false});
 assert.equal(m.read.length,1);
 m.read.length=0;for(let k=0;k<60;k++)m.frame(400,200);
 assert.ok(m.read.length>=10&&m.read.length<=20,`${m.read.length} readings in two seconds`);
 m.s.useDepthPicking=false;m.read.length=0;for(let k=0;k<60;k++)m.frame(400,200);assert.equal(m.read.length,0);
});
test('a view gliding to its stop is still enough, and a reading the view has left behind is given back unread',()=>{
 const m=scene();let turn=.02;
 for(let k=0;k<30;k++){m.s.camera.directionWC.x+=turn;turn*=.84;m.frame(400,200);}
 assert.ok(m.read.length>0);assert.ok(turn>1e-5,'the view is still gliding');
 assert.notEqual(m.frame(400,200,{press:true})[0],.5);
 const taken=scene();let out=0;
 const own=taken.s.context.readPixelsToPBO;taken.s.context.readPixelsToPBO=function(...a){const buffer=own.apply(this,a),get=buffer.getBufferData;buffer.getBufferData=pixel=>{out++;get(pixel);};return buffer;};
 taken.frame(400,200);taken.frame(400,200);assert.equal(taken.read.length,1);
 taken.s.camera.directionWC.x+=.05;taken.frame(400,200);
 assert.equal(out,0);assert.equal(taken.deleted.length,2);
});
test('a reading that never comes is dropped, and the engine has its own reading back at the end',()=>{
 const m=scene();for(let k=0;k<80;k++)m.frame(400,200,{answer:false});
 assert.equal(m.read.length,2,'asked again after the first was given up');assert.equal(m.deleted.length,2);
 m.depth.destroy();assert.equal(m.deleted.length,4);
 assert.equal(Object.hasOwn(m.s.defaultView.pickDepths[0],'getDepth'),false);
});
test('the map takes the reading before the engine reads the mouse, asks after the frame is drawn, and a phone does neither',()=>{
 const globe=readFileSync(new URL('../../../visualization/web/globe.js',import.meta.url),'utf8');
 assert.match(globe,/this\.pointerDepth=this\.handheld\?null:new PointerDepth\(v\.scene\);/);
 assert.match(globe,/glide\.restore\(this\.camera\);pointer\?\.arrive\(\);return initializeFrame\.apply\(this,args\);/);
 assert.match(globe,/this\.pointerDepth\?\.ask\(this\.pointerDragged\|\|this\.tracking\|\|this\.flightAnchor\?undefined:this\.pointerClientX,this\.pointerClientY\);/);
 assert.match(globe,/this\.pointerDepth\?\.destroy\(\);/);
});
