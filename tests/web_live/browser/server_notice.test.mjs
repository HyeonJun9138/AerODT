// A server that comes back (2026-12-26): after an announced restart the page has always said so. After a crash or a computer
// started again it said nothing: the sign-in was gone, each press failed with a reason of its own, and on the home, a modal
// window, even the announced notice stood beneath it and could not be pressed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// A page of its own for each test: the file imports nothing, so its text is loaded as a new module.
const source=readFileSync(new URL('../../../platform/web/shell/server_notice.js',import.meta.url),'utf8');
let pages=0;
const settle=async()=>{for(let n=0;n<12;n++)await Promise.resolve();};

async function page(t,{home=true}={}){
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const part=()=>({hidden:false,textContent:'',href:''});
  const parts={},listeners={},sockets=[],asked=[];
  const holder=name=>({name,append(node){node.parentNode=this;},closest(){return name==='body'?null:this;}});
  const body=holder('body'),dialog=holder('home');
  const box={...part(),setAttribute(){},contains:()=>false,querySelector:name=>parts[name]??=part(),remove(){this.parentNode=null;}};
  const world={front:dialog,health:200,session:200,box,parts,sockets,asked,body,dialog,listeners};
  const history={addEventListener(){},querySelector:()=>part(),close(){}};
  const values={
    document:{body,getElementById:id=>home?{'home-updates':{},'release-history':history}[id]??null:null,
      createElement:()=>box,querySelectorAll:()=>[],elementFromPoint:()=>world.front},
    window:{innerWidth:1440,addEventListener:(type,run)=>{listeners[type]=run;}},
    location:{protocol:'http:',href:'http://127.0.0.1:8766/'},
    WebSocket:class{constructor(){sockets.push(this);}close(){}},
    fetch:async url=>{asked.push(url);return {status:url==='/healthz'?world.health:world.session,headers:new Map()};},
  };
  const before=Object.fromEntries(Object.keys(values).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const [key,value] of Object.entries(values))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  t.after(()=>{for(const key of Object.keys(values))if(before[key])Object.defineProperty(globalThis,key,before[key]);else delete globalThis[key];});
  await import('data:text/javascript,'+encodeURIComponent(source+'\n// page '+ ++pages));
  listeners.pageshow();
  world.says=state=>sockets.at(-1).onmessage({data:JSON.stringify({version:'0.8.1',state,remaining_ms:9000,updates:[]})});
  world.returns=async()=>{sockets.at(-1).onclose();t.mock.timers.tick(1000);await settle();world.says('ready');await settle();};
  world.says('ready');await settle();
  return world;
}

test('a server that comes back without the sign-in asks for a new one, in front of the home',async t=>{
  const world=await page(t);
  assert.deepEqual(world.asked,[],'nothing is asked at the start of a page');
  world.session=401;await world.returns();
  assert.deepEqual(world.asked,['/healthz','/api/v1/host/session']);
  assert.equal(world.parts.strong.textContent,'서버가 준비되었습니다');
  assert.equal(world.parts.small.textContent,'AeroDT v0.8.1, 다시 로그인해 주세요.');
  assert.equal(world.parts.a.hidden,false);assert.equal(world.parts.a.href,'/');
  assert.equal(world.box.parentNode,world.dialog,'inside the modal window, where it is seen and pressed');
  world.front=null;t.mock.timers.tick(1000);
  assert.equal(world.box.parentNode,world.body,'and in the page once that window is closed');
  world.listeners.pagehide();assert.equal(world.box.parentNode,null);
});

test('a short break of the line says nothing while the sign-in is alive',async t=>{
  const world=await page(t);await world.returns();
  assert.deepEqual(world.asked,['/healthz','/api/v1/host/session']);
  assert.equal(world.box.parentNode,undefined);
  world.listeners.pagehide();
});

test('the sign-in page itself is not told to sign in',async t=>{
  const world=await page(t,{home:false});world.session=401;await world.returns();
  assert.deepEqual(world.asked,['/healthz']);assert.equal(world.box.parentNode,undefined);
  world.listeners.pagehide();
});

test('an announced restart counts down in front of the home and ends with the way back in',async t=>{
  const world=await page(t);world.says('restart');
  assert.equal(world.box.parentNode,world.dialog);assert.equal(world.parts.strong.textContent,'잠시 후 서버가 재시작됩니다');
  assert.equal(world.parts.a.hidden,true);
  await world.returns();
  assert.deepEqual(world.asked,['/healthz'],'the sign-in is known to be gone');
  assert.equal(world.parts.strong.textContent,'서버가 준비되었습니다');assert.equal(world.parts.a.hidden,false);
  world.listeners.pagehide();
});
