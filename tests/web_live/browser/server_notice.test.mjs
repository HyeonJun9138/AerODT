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
  const box={...part(),dataset:{},setAttribute(){},contains:()=>false,querySelector:name=>parts[name]??=part(),remove(){this.parentNode=null;}};
  const world={front:dialog,health:200,session:200,away:5000,box,parts,sockets,asked,body,dialog,listeners};
  const values={
    document:{body,dispatchEvent(){},getElementById:id=>home&&id==='home'?{}:null,
      createElement:()=>box,querySelectorAll:()=>[],elementFromPoint:()=>world.front},
    window:{innerWidth:1440,addEventListener:(type,run)=>{listeners[type]=run;}},
    location:{protocol:'http:',href:'http://127.0.0.1:8766/'},
    WebSocket:class{constructor(){sockets.push(this);}close(){}},
    fetch:async url=>{
      asked.push(url);if(world.health==='none')throw new TypeError('no answer');
      const away=world.health===503;
      return {status:url==='/healthz'?world.health:world.session,headers:new Map(away?[['X-AeroDT-Maintenance','1']]:[]),json:async()=>({elapsed_ms:world.away})};
    },
  };
  const before=Object.fromEntries(Object.keys(values).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const [key,value] of Object.entries(values))Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  t.after(()=>{for(const key of Object.keys(values))if(before[key])Object.defineProperty(globalThis,key,before[key]);else delete globalThis[key];});
  await import('data:text/javascript,'+encodeURIComponent(source+'\n// page '+ ++pages));
  listeners.pageshow();
  world.says=state=>sockets.at(-1).onmessage({data:JSON.stringify({version:'0.8.1',state,remaining_ms:9000,updates:[]})});
  world.check=()=>globalThis.window.aerodtServer.check();
  world.drops=async()=>{sockets.at(-1).onclose();t.mock.timers.tick(1000);await settle();};
  world.returns=async()=>{sockets.at(-1).onclose();t.mock.timers.tick(1000);await settle();world.says('ready');await settle();};
  world.says('ready');await settle();
  return world;
}

test('a server that comes back without the sign-in asks for a new one, in front of the home',async t=>{
  const world=await page(t);
  assert.deepEqual(world.asked,[],'nothing is asked at the start of a page');
  world.session=401;await world.returns();
  assert.deepEqual(world.asked,['/healthz','/api/v1/host/session']);
  assert.equal(world.parts.strong.textContent,'서버 준비 완료');
  assert.equal(world.parts.small.textContent,'v0.8.1');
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
  assert.equal(world.box.parentNode,world.dialog);assert.equal(world.parts.strong.textContent,'서버 업데이트 예정');
  assert.equal(world.box.dataset.stage,'soon','the page beneath can still be used');assert.equal(world.parts.small.textContent,'작업 저장 필요');
  assert.equal(world.parts.a.hidden,true);
  await world.returns();
  assert.deepEqual(world.asked,['/healthz'],'the sign-in is known to be gone');
  assert.equal(world.parts.strong.textContent,'서버 업데이트 완료');assert.equal(world.parts.a.hidden,false);assert.equal(world.box.dataset.stage,'back');
  world.listeners.pagehide();
});

test('an update says so in the middle of the screen, with the time it has taken; closed it is one line until it is done',async t=>{
  const world=await page(t);world.health=503;world.away=65000;await world.drops();
  assert.deepEqual([world.box.dataset.stage,world.parts.strong.textContent,world.parts.b.textContent,world.parts.small.textContent],['away','서버 업데이트 중','01:05','완료 후 다시 로그인']);
  assert.equal(world.parts.a.hidden,true);
  world.parts.button.onclick();assert.equal('folded' in world.box.dataset,true);
  t.mock.timers.tick(3000);await settle();
  assert.equal('folded' in world.box.dataset,true,'the next look at the server leaves it closed');
  world.health=200;t.mock.timers.tick(3000);await settle();world.says('ready');await settle();
  assert.deepEqual([world.box.dataset.stage,'folded' in world.box.dataset,world.parts.strong.textContent,world.parts.a.hidden],['back',false,'서버 업데이트 완료',false]);
  world.listeners.pagehide();
});

test('a page whose press failed asks at once and hears what stands in the way',async t=>{
  const world=await page(t);
  assert.equal(await world.check(),null);assert.equal(world.box.parentNode,undefined,'nothing is wrong with the server');
  world.health='none';assert.equal(await world.check(),'lost');assert.equal(world.box.parentNode,undefined);
  world.health=503;assert.equal(await world.check(),'update');
  assert.equal(world.parts.strong.textContent,'서버 업데이트 중');assert.equal(world.box.parentNode,world.dialog);
  world.health=200;world.session=401;assert.equal(await world.check(),'login');
  assert.equal(world.parts.strong.textContent,'서버 업데이트 완료');assert.equal(world.parts.a.hidden,false);
  world.says('ready');await settle();
  assert.deepEqual([world.parts.strong.textContent,world.parts.small.textContent],['서버 업데이트 완료','v0.8.1'],'the words stay when the version is heard');
  world.listeners.pagehide();
});

test('a sign-in taken by another place is told apart from an update',async t=>{
  const world=await page(t);world.session=401;
  assert.equal(await world.check(),'login');
  assert.deepEqual([world.parts.strong.textContent,world.parts.small.textContent,world.parts.a.hidden],['로그인 만료','',false]);
  world.listeners.pagehide();
});
