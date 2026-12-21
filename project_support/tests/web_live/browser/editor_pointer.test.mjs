import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../../../../digital_twin/visualization/web/globe.js',import.meta.url),'utf8');
function fixture(){
  const body=source.match(/  updateEditorPointer\(now\) \{([\s\S]*?)\n  \}/)?.[1];
  assert.ok(body,'the globe must expose an editor-only ground pointer');
  const calls=[];let picks=0;
  const globe={viewer:{canvas:{getBoundingClientRect:()=>({left:10,top:20})}},
    onEditorPointer:(...args)=>calls.push(args),groundAt:()=>{picks++;return {latitude:37.5,longitude:127};}};
  return {globe,calls,picks:()=>picks,update:new Function('now',body).bind(globe)};
}
test('ground cursor updates only during editing and samples without GPU picking',()=>{
  const f=fixture();f.globe.hoverPointer={x:300,y:200};f.update(0);assert.equal(f.picks(),0);
  f.globe.vertiportEditor={};f.update(1);assert.equal(f.picks(),1);
  assert.deepEqual(f.calls[0][1],{x:310,y:220});
  f.update(15);assert.equal(f.picks(),1,'stationary samples are throttled');
  f.globe.hoverPointer={x:320,y:210};f.update(34);assert.equal(f.picks(),2);
  f.globe.vertiportEditor=null;f.globe.routeEditor={};f.update(200);assert.equal(f.picks(),3);
  f.globe.routeEditor=null;f.update(201);assert.deepEqual(f.calls.at(-1),[null]);
  f.update(250);assert.equal(f.calls.length,4,'hidden state is not emitted every frame');
});
test('pointer leave, cockpit and camera entry hide the location immediately',()=>{
  for(const block of ['hoverPointer','cockpit','entryActive']){
    const f=fixture();f.globe.routeEditor={};f.globe.hoverPointer={x:30,y:40};f.update(1);
    f.globe[block]=block==='hoverPointer'?null:block==='cockpit'?{active:true}:true;
    f.update(2);assert.deepEqual(f.calls.at(-1),[null]);assert.equal(f.picks(),1);
  }
});
