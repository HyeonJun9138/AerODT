import test from 'node:test';
import assert from 'node:assert/strict';
import {GraphicsTime} from '../../../visualization/web/graphics_time.js';

// A card that finishes a frame when told to, and complains as WebGL does about a clock started twice.
function card({clock=true,latency=2}={}) {
  const events=()=>{const list=[];return {list,addEventListener:fn=>{list.push(fn);return()=>list.splice(list.indexOf(fn),1);},raise(){for(const fn of [...list])fn();}};};
  const calls=[],gl={QUERY_RESULT:1,QUERY_RESULT_AVAILABLE:2,made:0,deleted:0,active:null,disjoint:false,
    getExtension:name=>clock&&name==='EXT_disjoint_timer_query_webgl2'?{TIME_ELAPSED_EXT:7,GPU_DISJOINT_EXT:8}:null,
    createQuery(){this.made++;return {id:this.made};},deleteQuery(){this.deleted++;},
    beginQuery(target,query){assert.equal(target,7);assert.equal(this.active,null,'one clock at a time');this.active=query;query.doneAt=Infinity;},
    endQuery(target){assert.equal(target,7);assert.ok(this.active,'a clock that runs');this.active.doneAt=frame+latency;this.active.ms=cost;this.active=null;calls.push(cost);},
    getQueryParameter(query,what){return what===2?frame>=query.doneAt:query.ms*1e6;},
    getQuery(target){assert.equal(target,7);return this.active;},
    getParameter(what){assert.equal(what,8);return this.disjoint;}};
  let frame=0,cost=10;
  const scene={context:{_gl:gl},preRender:events(),postRender:events()};
  return {gl,scene,calls,draw(ms=10){frame++;cost=ms;scene.preRender.raise();scene.postRender.raise();}};
}

test('a frame is read a few frames later and carries the mark it was drawn under',()=>{
  const d=card(),time=new GraphicsTime(d.scene);
  // The map decides on a frame after its clock has begun: the mark is this frame's, not the last one's.
  let next={scale:1};d.scene.preRender.addEventListener(()=>{time.mark=next;});
  d.draw(47);assert.equal(time.take(),null,'the card has not finished');assert.ok(!time.answered);
  next={scale:.7};d.draw(22);d.draw(23);
  assert.deepEqual(time.take(),{ms:47,mark:{scale:1}});assert.equal(time.answered,true);
  d.draw(24);d.draw(25);
  assert.deepEqual(time.take(),{ms:23,mark:{scale:.7}},'the newest of those that finished');
  assert.equal(time.take(),null,'each is given once');
});

test('no more than three frames wait for the card, and its queries are used again',()=>{
  const d=card({latency:10}),time=new GraphicsTime(d.scene);
  for(let k=0;k<9;k++){d.draw();time.take();}
  assert.equal(d.gl.made,3);assert.equal(d.calls.length,3);
  for(let k=0;k<60;k++){d.draw();time.take();}
  assert.equal(d.gl.made,3);assert.ok(d.calls.length>12);
  time.destroy();assert.equal(d.gl.deleted,3);assert.equal(d.scene.preRender.list.length+d.scene.postRender.list.length,0);
});

test('a change of the clock, a failed frame and a check page do not spoil it',()=>{
  const d=card({latency:1}),time=new GraphicsTime(d.scene);
  d.draw(30);d.draw(30);d.gl.disjoint=true;assert.equal(time.take(),null,'measured across a change of clock');
  d.gl.disjoint=false;d.draw(31);d.draw(31);assert.equal(time.take().ms,31);
  // A frame that threw raised no postRender: the next one starts its own clock.
  d.scene.preRender.raise();d.draw(32);d.draw(32);assert.equal(d.gl.active,null);assert.ok(time.take());
  time.held=true;const before=d.calls.length;d.draw();d.draw();assert.equal(d.calls.length,before);
});

test('while a check page runs its own clock on the same card nothing is read, and the callers go by the intervals',()=>{
  const d=card(),time=new GraphicsTime(d.scene);
  for(let k=0;k<5;k++){d.draw(60);time.take();}
  assert.equal(time.answered,true);
  const theirs=d.gl.active={id:'theirs'};for(let k=0;k<4;k++){d.draw(20);time.take();}
  assert.equal(d.gl.active,theirs,'theirs is not ended');assert.equal(time.take(),null);assert.equal(time.answered,false);
  d.gl.active=null;for(let k=0;k<4;k++)d.draw(21);
  assert.equal(time.take().ms,21);assert.equal(time.answered,true);
});

test('a clock that falls silent is no clock after three seconds of frames',()=>{
  const d=card(),time=new GraphicsTime(d.scene);
  for(let k=0;k<9;k++){d.draw(12);time.take();}
  // One that pauses now and then is still one.
  for(let pause=0;pause<3;pause++){
    time.held=true;for(let k=0;k<60;k++){d.draw(12);time.take();}assert.equal(time.answered,true);
    time.held=false;for(let k=0;k<6;k++){d.draw(12);time.take();}
  }
  time.held=true;for(let k=0;k<60;k++){d.draw(12);time.take();}
  for(let k=0;k<60;k++){d.draw(12);time.take();}assert.equal(time.answered,false);
  time.held=false;for(let k=0;k<4;k++){d.draw(12);time.take();}assert.equal(time.answered,true);
});

test('without the clock nothing is listened to and nothing is read',()=>{
  // One that is there and has nothing to say answers 0 for every frame.
  const empty=card(),mute=new GraphicsTime(empty.scene);
  for(let k=0;k<4;k++)empty.draw(0);
  assert.equal(mute.take(),null);assert.ok(!mute.answered);
  const d=card({clock:false}),time=new GraphicsTime(d.scene);
  assert.equal(d.scene.preRender.list.length,0);d.draw();assert.equal(time.take(),null);time.destroy();
  for(const scene of [{},{context:{}},{context:{_gl:{getExtension(){throw Error('lost');}}}}]){
    const none=new GraphicsTime(scene);assert.equal(none.take(),null);none.destroy();
  }
});
