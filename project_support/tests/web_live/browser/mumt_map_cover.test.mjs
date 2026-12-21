// The MUMT pages' map cover (2026-11-20 user request: the map pieced itself together as its tiles
// came in late): it says what is being prepared, stays until the view is drawn and at least a
// moment, never longer than the cap, fades, comes back for a new load; the map tells when its view
// is drawn; the three pages put it up when they open and when a scenario or mission is read in.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {COVER_FADE_MS,COVER_LEAST_MS,COVER_MOST_MS,COVER_WORDS,MapCover,waitUntil}
  from '../../../../user_application/web/domains/mumt/planning/map_cover.js';
import {MumtScene} from '../../../../digital_twin/visualization/web/mumt_scene.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));

// A clock the test moves by hand, with the timers on it.
function clock(){
  let time=0;const queue=[];
  return {
    now:()=>time,
    setTimer:(fn,ms)=>{const timer={fn,at:time+Math.max(0,ms)};queue.push(timer);return timer;},
    clearTimer:timer=>{const k=queue.indexOf(timer);if(k>=0)queue.splice(k,1);},
    async advance(ms){
      const end=time+ms;
      for(;;){
        await flush();
        queue.sort((a,b)=>a.at-b.at);
        const next=queue[0];
        if(!next||next.at>end)break;
        queue.shift();time=next.at;next.fn();
      }
      time=end;await flush();
    },
  };
}

class Node{
  constructor(tag){this.tag=tag;this.children=[];this.attributes={};this.hidden=false;this.textContent='';this.className='';
    const names=new Set();this.classList={add:n=>names.add(n),remove:n=>names.delete(n),contains:n=>names.has(n)};}
  setAttribute(k,v){this.attributes[k]=String(v);}
  append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}}
  remove(){if(this.parent)this.parent.children=this.parent.children.filter(c=>c!==this);}
}
const doc=()=>({createElement:tag=>new Node(tag),head:null});

function cover(options={}){
  const time=clock(),host=new Node('div');
  const made=new MapCover({document:doc(),host,now:time.now,setTimer:time.setTimer,clearTimer:time.clearTimer,...options});
  return {made,host,time};
}

test('it says what is being prepared and covers until the view is drawn, then fades away', async()=>{
  const {made,host,time}=cover();
  assert.equal(host.children[0],made.node);
  assert.equal(made.node.hidden,true);
  made.show(COVER_WORDS.map);
  assert.equal(made.node.hidden,false);assert.equal(made.label.textContent,'지도를 준비 중입니다');
  assert.equal(made.node.attributes.role,'status');
  let drawn;const ready=new Promise(resolve=>{drawn=resolve;});
  const lifted=made.lift(ready);
  await time.advance(COVER_LEAST_MS+500);
  assert.equal(made.up,true,'not before the view is drawn');
  drawn(true);
  await time.advance(1);
  assert.equal(made.node.classList.contains('is-leaving'),true,'fading once drawn');
  assert.equal(await lifted,true);
  await time.advance(COVER_FADE_MS);
  assert.equal(made.node.hidden,true);
});

test('a quick load still shows it a moment, so it does not flash', async()=>{
  const {made,time}=cover();
  made.show(COVER_WORDS.scenario);
  void made.lift(Promise.resolve(true));
  await time.advance(COVER_LEAST_MS-50);
  assert.equal(made.up,true);
  await time.advance(60);
  assert.equal(made.node.classList.contains('is-leaving'),true);
});

test('nothing holds it longer than the cap: what is missing comes in on the open map', async()=>{
  const {made,time}=cover();
  made.show(COVER_WORDS.mission);
  const lifted=made.lift(new Promise(()=>{}));
  await time.advance(COVER_MOST_MS-10);
  assert.equal(made.up,true);
  await time.advance(20);
  assert.equal(await lifted,false);
  assert.equal(made.node.classList.contains('is-leaving'),true);
});

test('a new load while it fades keeps it up with the new words', async()=>{
  const {made,time}=cover();
  made.show(COVER_WORDS.map);
  void made.lift(true);
  await time.advance(COVER_LEAST_MS+1);
  assert.equal(made.node.classList.contains('is-leaving'),true);
  made.show(COVER_WORDS.scenario);
  await time.advance(COVER_FADE_MS*2);
  assert.equal(made.node.hidden,false);assert.equal(made.up,true);
  assert.equal(made.label.textContent,'시나리오를 준비 중입니다');
});

test('with motion reduced it simply goes', async()=>{
  const {made,time}=cover({reduced:()=>true});
  made.show(COVER_WORDS.map);
  void made.lift(true);
  await time.advance(COVER_LEAST_MS+1);
  assert.equal(made.node.hidden,true);
});

test('waitUntil asks until it holds, and gives up at the cap', async()=>{
  const time=clock();let n=0;
  const held=waitUntil(()=>++n>=3,{mostMs:1000,stepMs:100,setTimer:time.setTimer,now:time.now});
  await time.advance(300);
  assert.equal(await held,true);
  const never=waitUntil(()=>false,{mostMs:500,stepMs:100,setTimer:time.setTimer,now:time.now});
  await time.advance(600);
  assert.equal(await never,false);
});

// A map whose tiles are still coming in: whenDrawn waits for the imagery and ground first, then
// for the tiles to be in and to stay in.
function scene({tilesLoaded=false,sources=Promise.resolve()}={}){
  const hearers=[];let renders=0;
  const globe={tilesLoaded,tileLoadProgressEvent:{addEventListener:fn=>{hearers.push(fn);return()=>hearers.splice(hearers.indexOf(fn),1);}}};
  const made=new MumtScene({},null);
  made.viewer={scene:{globe,requestRender:()=>{renders++;}}};
  made.sources=sources;
  return {made,globe,hearers,renders:()=>renders};
}

test('the map is drawn once the imagery and ground are in and every tile has stayed in', async()=>{
  const {made,globe,hearers,renders}=scene();
  const heard=[];
  const drawn=made.whenDrawn({timeoutMs:3000,settleMs:150,onProgress:count=>heard.push(count)});
  hearers.forEach(fn=>fn(42));
  await new Promise(resolve=>setTimeout(resolve,250));
  globe.tilesLoaded=true;
  const started=performance.now();
  assert.equal(await drawn,true);
  assert.ok(performance.now()-started>=120,'and stayed in a moment');
  assert.deepEqual(heard,[42]);
  assert.ok(renders()>2,'frames are asked for while it waits');
  assert.equal(hearers.length,0,'and it stops listening');
});

test('the map does not count as drawn before its imagery and ground are in, nor once closed', async()=>{
  let release;
  const {made}=scene({tilesLoaded:true,sources:new Promise(resolve=>{release=resolve;})});
  const early=made.whenDrawn({timeoutMs:400,settleMs:50});
  assert.equal(await early,false,'tiles in but the sources not yet: false at the cap');
  release();
  assert.equal(await made.whenDrawn({timeoutMs:1000,settleMs:50}),true);
  made.closed=true;
  assert.equal(await made.whenDrawn({timeoutMs:1000,settleMs:50}),false);
});

test('the three MUMT pages cover the map when they open and when a scenario or mission is read in', async()=>{
  const read=path=>readFile(new URL(`../../../../${path}`,import.meta.url),'utf8');
  const air=await read('user_application/web/domains/mumt/air/air_studio.js');
  const run=await read('user_application/web/domains/mumt/execution/mumt_execution_studio.js');
  const plan=await read('user_application/web/domains/mumt/planning/mumt_planning_studio.js');
  for(const page of [air,run,plan]){
    assert.match(page,/import \{[^}]*MapCover[^}]*\} from '\.\.?\/(planning\/)?map_cover\.js'/);
    assert.match(page,/cover\.show\(COVER_WORDS\.map\)/);
    assert.match(page,/cover\.lift\([^)]*whenDrawn\(\)/);
  }
  assert.match(air,/cover\.show\(COVER_WORDS\.scenario\)/);
  assert.match(run,/cover\.show\(COVER_WORDS\.mission\)/);
  assert.match(plan,/cover\.show\(COVER_WORDS\.mission\)/);
  // Under the cover the view is set, not flown to.
  assert.match(air,/if\(this\.covering\)return;/);assert.match(air,/overview\(\{duration:0\}\)/);
  assert.match(run,/if\(this\.covering\)return;/);assert.match(run,/fitPlan\(0\)/);
  assert.match(plan,/fit\(this\.flow\.points\(\),\{duration:0\}\)/);
});
