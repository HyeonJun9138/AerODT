import test from 'node:test';
import assert from 'node:assert/strict';
import {fakeDocument, FakeElement} from './fake_dom.mjs';

const module = await import('../../../solutions/aam/integrated_operations/ui/planning/editor_location_hint.js').catch(() => ({}));
const A = {latitude:37.531234,longitude:126.931234};
const B = {latitude:37.601234,longitude:127.101234};
const pointer = {x:600,y:300};
function fixture() {
  assert.equal(typeof module.EditorLocationHint,'function','cursor location hint must exist');
  let now=0,serial=0; const timers=new Map(),requests=[];
  const document={...fakeDocument,body:new FakeElement('body'),hidden:false};
  const hint=new module.EditorLocationHint({document,viewport:()=>({width:800,height:500}),clock:()=>now,
    setTimer:(fn,delay)=>{timers.set(++serial,{fn,at:now+delay});return serial;},clearTimer:id=>timers.delete(id),
    lookup:(point,signal)=>new Promise(resolve=>requests.push({point,signal,resolve}))});
  const advance=async ms=>{now+=ms;for(const [id,t] of [...timers])if(t.at<=now){timers.delete(id);t.fn();}for(let i=0;i<5;i++)await Promise.resolve();};
  return {hint,document,requests,timers,advance};
}

test('the city appears synchronously while the dong loads, including a same-cell city crossing',async()=>{
  const f=fixture();
  f.hint.setCityIndex({lookup:p=>p.longitude<126.932?{id:'seoul',name:'서울특별시'}:{id:'other',name:'다른시'}});
  f.hint.update(A,pointer);
  assert.match(f.hint.place.textContent,/서울특별시 - 동 확인 중/);assert.equal(f.requests.length,0);
  await f.advance(500);
  f.hint.update({...A,longitude:126.9321},pointer);
  assert.match(f.hint.place.textContent,/다른시 - 동 확인 중/);
  f.requests[0].resolve('여의도동');await f.advance(0);
  assert.doesNotMatch(f.hint.place.textContent,/여의도동/);
  await f.advance(1500);f.requests[1].resolve('새동');await f.advance(0);
  assert.equal(f.hint.place.textContent,'다른시 - 새동');
});

test('city data may finish after entering the editor without hiding coordinates or reviving a closed hint',()=>{
  const f=fixture();f.hint.update(A,pointer);
  f.hint.setCityIndex({lookup:()=>({id:'a',name:'서울특별시'})});
  assert.match(f.hint.place.textContent,/서울특별시/);assert.match(f.hint.coordinates.textContent,/37.531234/);
  f.hint.hide();f.hint.setCityIndex(null);assert.equal(f.hint.root.hidden,true);
});
test('coordinates appear immediately and locality waits for a stationary pointer',async()=>{
  const f=fixture();f.hint.update(A,pointer);
  assert.equal(f.hint.root.hidden,false);
  assert.match(f.hint.root.textContent,/37.531234/);assert.match(f.hint.root.textContent,/126.931234/);
  assert.equal(f.requests.length,0);await f.advance(350);
  f.hint.update({...A,latitude:37.532},pointer);await f.advance(350);
  assert.equal(f.requests.length,0,'movement restarts the dwell');await f.advance(150);
  assert.equal(f.requests.length,1);f.requests[0].resolve('여의도동');await f.advance(0);
  assert.match(f.hint.root.textContent,/- 여의도동/);
  f.hint.update({...A,latitude:37.5313},pointer);assert.match(f.hint.root.textContent,/여의도동/);
  assert.equal(f.requests.length,1,'a cached locality needs no request');
});
test('one lookup is in flight, and an old locality never labels the new coordinates',async()=>{
  const f=fixture();f.hint.update(A,pointer);await f.advance(500);
  f.hint.update(B,pointer);await f.advance(2000);assert.equal(f.requests.length,1);
  f.requests[0].resolve('여의도동');await f.advance(0);
  assert.doesNotMatch(f.hint.root.textContent,/여의도동/);
  await f.advance(500);assert.equal(f.requests.length,2);
  assert.deepEqual(f.requests[1].point,B);f.requests[1].resolve('새 지역');await f.advance(0);
  assert.match(f.hint.root.textContent,/새 지역/);
});
test('leaving the map hides the hint, cancels work and ignores late responses',async()=>{
  const f=fixture();f.hint.update(A,pointer);await f.advance(500);
  f.hint.update(null);assert.equal(f.hint.root.hidden,true);assert.equal(f.requests[0].signal.aborted,true);
  f.requests[0].resolve('여의도동');await f.advance(2000);
  assert.equal(f.hint.root.hidden,true);assert.equal(f.requests.length,1);
  f.hint.destroy();assert.equal(f.document.body.children.length,0);
});
test('unavailable names retain coordinates, are cooled down and the card stays in bounds',async()=>{
  const f=fixture();f.hint.update(A,{x:798,y:3});await f.advance(500);
  f.requests[0].resolve(null);await f.advance(0);assert.match(f.hint.root.textContent,/동 확인 불가/);
  assert.match(f.hint.root.textContent,/37.531234/);
  f.hint.update({...A,longitude:126.9313},{x:798,y:499});await f.advance(2000);
  assert.equal(f.requests.length,1);
  assert.ok(Number.parseFloat(f.hint.root.style.left)<=800-240);
  assert.ok(Number.parseFloat(f.hint.root.style.top)<=500-56);
  f.document.hidden=true;f.hint.update(A,pointer);assert.equal(f.hint.root.hidden,true);
});

test('default browser timers keep their required global receiver',()=>{
  const originalSet=globalThis.setTimeout,originalClear=globalThis.clearTimeout;
  let scheduled=0,cleared=0;
  try{
    globalThis.setTimeout=function(){assert.equal(this,globalThis);scheduled++;return 1;};
    globalThis.clearTimeout=function(){assert.equal(this,globalThis);cleared++;};
    const hint=new module.EditorLocationHint({document:{...fakeDocument,body:new FakeElement('body')},
      viewport:()=>({width:800,height:500}),lookup:async()=>null});
    hint.update(A,pointer);hint.destroy();
    assert.equal(scheduled,1);assert.ok(cleared>=2);
  }finally{globalThis.setTimeout=originalSet;globalThis.clearTimeout=originalClear;}
});

test('the city boundaries are asked for once, when an editor first points at the map, and again after a failure',async()=>{
  const answers=[];
  const hint=new module.EditorLocationHint({document:{...fakeDocument,body:new FakeElement('body')},viewport:()=>({width:800,height:500}),
    setTimer:()=>1,clearTimer(){},lookup:async()=>null,
    loadCities:()=>new Promise((resolve,reject)=>answers.push({resolve,reject}))});
  assert.equal(answers.length,0,'nothing is read for a visitor who edits nothing');
  hint.update(null);assert.equal(answers.length,0);
  hint.update(A,pointer);hint.update(B,pointer);
  assert.equal(answers.length,1);assert.match(hint.place.textContent,/시 확인 중/);
  answers[0].reject(new Error('HTTP 500'));await new Promise(done=>setImmediate(done));
  assert.match(hint.place.textContent,/시 확인 불가/);
  hint.update(A,pointer);assert.equal(answers.length,1,'not at every move of the pointer');
  hint.hide();hint.update(A,pointer);assert.equal(answers.length,2);
  answers[1].resolve({lookup:()=>({id:'a',name:'서울특별시'})});await new Promise(done=>setImmediate(done));
  assert.match(hint.place.textContent,/서울특별시/);
  hint.hide();hint.update(B,pointer);assert.equal(answers.length,2);
  hint.destroy();
});
