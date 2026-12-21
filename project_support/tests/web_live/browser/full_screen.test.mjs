// 전체 화면 in a phone browser's tab (2026-12-16 user report, from an Android phone on the server's http address:
// "추가해도 주소창이 뜨는 곳으로 연결", "설치도 안된다고 뜨고"). An Android browser opens a page from its icon without the
// browser around it only from a secure address, so from the http address the page asks the browser for the whole
// screen itself (shell/full_screen.js): one row at the sidebar's foot, the choice kept, taken up again at the first
// press of the next visit. The scenes' own full screen buttons go on working over it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FullScreen,FULL_SCREEN_KEY,FULL_SCREEN_WORDS} from '../../../../user_application/web/shell/full_screen.js';
import {ICON_NAMES} from '../../../../user_application/web/shell/icons.js';

const root=new URL('../../../../',import.meta.url);
const read=path=>readFileSync(new URL(path,root),'utf8');
const AGENTS={
  android:'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  samsung:'Mozilla/5.0 (Linux; Android 15; SAMSUNG SM-S938N) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  iphone:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  windows:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0',
};
// A phone's browser as the module meets it: what it calls itself, its leave to fill the screen, and what it remembers.
function phone({agent=AGENTS.android,kept=false,enabled=true,display=null,refuse=false,api=true}={}){
  const onWindow=new Map(),onDocument=new Map(),store=new Map(kept?[[FULL_SCREEN_KEY,'on']]:[]),timers=[],asked=[];
  const state={display,refuse,changes:0};
  const document={fullscreenEnabled:enabled,fullscreenElement:null,visibilityState:'visible',
    addEventListener:(type,handler)=>onDocument.set(type,handler),
    removeEventListener:(type,handler)=>{if(onDocument.get(type)===handler)onDocument.delete(type);},
    documentElement:api?{async requestFullscreen(options){
      asked.push(options);
      if(state.refuse)throw new TypeError('not allowed');
      document.fullscreenElement=this;onDocument.get('fullscreenchange')?.();
    }}:{},
    async exitFullscreen(){document.fullscreenElement=null;onDocument.get('fullscreenchange')?.();}};
  const window={navigator:{userAgent:agent,platform:''},
    matchMedia:query=>({matches:Boolean(state.display)&&query===`(display-mode: ${state.display})`}),
    addEventListener:(type,handler,capture)=>onWindow.set(type,{handler,capture}),
    removeEventListener:(type,handler)=>{if(onWindow.get(type)?.handler===handler)onWindow.delete(type);},
    setTimeout:run=>{timers.push(run);return timers.length;}};
  const storage={getItem:key=>store.get(key)??null,setItem:(key,value)=>{store.set(key,value);},removeItem:key=>{store.delete(key);}};
  // A press on a part of the page: `on` names what it lands on (a selector's own word), nothing for the scene itself.
  const press=async(type,on=null)=>{
    const target={closest:selector=>on&&selector.split(',').some(part=>part.trim()===on)?{}:null};
    onWindow.get(type)?.handler({type,target});
    for(const run of timers.splice(0))run();
    for(let turn=0;turn<4;turn++)await Promise.resolve();
  };
  return {window,document,storage,store,onWindow,onDocument,asked,state,press,onChange:()=>{state.changes++;}};
}

test('the row is for an Android browser tab that can be given the whole screen: not an iPhone, a computer, or the installed app',()=>{
  assert.equal(new FullScreen(phone()).available,true);
  assert.equal(new FullScreen(phone({agent:AGENTS.samsung})).available,true);
  assert.equal(new FullScreen(phone({agent:AGENTS.iphone})).available,false,'an iPhone gives a page no whole screen: its home screen icon does');
  assert.equal(new FullScreen(phone({agent:AGENTS.windows})).available,false,'a computer has F11');
  assert.equal(new FullScreen(phone({display:'standalone'})).available,false,'opened from its icon as an app: it has the screen');
  assert.equal(new FullScreen(phone({enabled:false})).available,false);assert.equal(new FullScreen(phone({api:false})).available,false);
  assert.equal(new FullScreen({window:{},document:{}}).available,false);assert.equal(new FullScreen({window:null,document:null}).available,false);
  // Every word a noun phrase, without a middle dot; the row's marks are in the shell's set.
  for(const words of Object.values(FULL_SCREEN_WORDS))for(const word of Object.values(words))assert.ok(!word.includes('·')&&!/[.?!]$/.test(word),word);
  for(const name of ['expand','contract'])assert.ok(ICON_NAMES.includes(name),name);
});

test("the row's press takes the whole screen and gives it back, says which way it goes, and remembers the choice",async()=>{
  const fake=phone(),screen=new FullScreen(fake);
  assert.equal(screen.active,false);assert.equal(screen.label('ko'),'전체 화면');assert.equal(screen.label('en'),'Full screen');
  assert.equal(await screen.toggle(),true);
  assert.deepEqual(fake.asked,[{navigationUI:'hide'}],"the system's bar leaves with the address bar");
  assert.equal(fake.document.fullscreenElement,fake.document.documentElement,"the document's own: the one the scenes ask for");
  assert.equal(fake.store.get(FULL_SCREEN_KEY),'on');assert.equal(screen.kept,true);
  assert.equal(screen.label('ko'),'전체 화면 종료');assert.ok(fake.state.changes>=1,'the row is told');
  // A browser calls a tab that was given the whole screen "fullscreen" too: the row stays, to give it back.
  fake.state.display='fullscreen';assert.equal(screen.available,true);
  assert.equal(await screen.toggle(),false);
  assert.equal(fake.document.fullscreenElement,null);assert.equal(fake.store.has(FULL_SCREEN_KEY),false);assert.equal(screen.label('ko'),'전체 화면');
  // A refusal is not a choice: nothing is remembered.
  const refused=phone({refuse:true}),other=new FullScreen(refused);
  assert.equal(await other.toggle(),false);assert.equal(refused.store.has(FULL_SCREEN_KEY),false);
  // Storage that is blocked decides nothing and breaks nothing.
  const blocked=phone();blocked.storage={getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');},removeItem(){throw new Error('blocked');}};
  const third=new FullScreen(blocked);assert.equal(third.kept,false);assert.equal(await third.toggle(),true);
});

test('kept from an earlier visit, the first press anywhere takes the whole screen again; a browser gives it only in answer to a press',async()=>{
  const fake=phone({kept:true}),screen=new FullScreen(fake);
  assert.equal(screen.armed,true);assert.equal(fake.asked.length,0,'never while the page loads');
  assert.deepEqual([...fake.onWindow.keys()].sort(),['click','pointerup']);
  assert.ok([...fake.onWindow.values()].every(entry=>entry.capture===true),'heard whatever the page does with the press');
  await fake.press('pointerup');
  assert.equal(fake.asked.length,1);assert.equal(screen.active,true);
  assert.equal(screen.armed,false);assert.equal(fake.onWindow.size,0,'asked once');
  assert.ok(fake.state.changes>=1);
  // Never kept: nothing listens.
  const fresh=phone();assert.equal(new FullScreen(fresh).armed,false);assert.equal(fresh.onWindow.size,0);
  // Kept on a device the row is not for (the same browser profile on a computer): nothing listens either.
  const desk=phone({kept:true,agent:AGENTS.windows});assert.equal(new FullScreen(desk).armed,false);assert.equal(desk.onWindow.size,0);
});

test('a flight button that takes fullscreen first cancels automatic re-entry on a later tap',async()=>{
  const fake=phone({kept:true}),screen=new FullScreen(fake);
  await fake.document.documentElement.requestFullscreen();
  assert.equal(screen.armed,false);
  await fake.document.exitFullscreen();
  await fake.press('click');
  assert.equal(screen.active,false);
  assert.equal(fake.asked.length,1);
  assert.equal(screen.kept,true);
  screen.destroy();
});

test("a control does its own work with the press first; a press that writes, or one that asks for the screen itself, is left alone",async()=>{
  const fake=phone({kept:true}),screen=new FullScreen(fake);
  // A button's press is followed by its click: the whole screen is asked for after the button's own handlers.
  await fake.press('pointerup','button');assert.equal(fake.asked.length,0);
  // The keyboard is on its way up.
  await fake.press('click','input');await fake.press('pointerup','textarea');assert.equal(fake.asked.length,0);
  // The scenes' 전체 화면 and a display's 화면 가득 보기 ask for the screen themselves.
  await fake.press('click','.sim-screen');await fake.press('click','[data-own-screen]');assert.equal(fake.asked.length,0);
  // The press opened another window.
  fake.document.visibilityState='hidden';await fake.press('click','a');assert.equal(fake.asked.length,0);fake.document.visibilityState='visible';
  // A scene has the screen already: not now, and still to come.
  fake.document.fullscreenElement={};await fake.press('pointerup');assert.equal(fake.asked.length,0);assert.equal(screen.armed,true);
  fake.document.fullscreenElement=null;
  await fake.press('click','button');
  assert.equal(fake.asked.length,1);assert.equal(screen.active,true);assert.equal(screen.armed,false);
});

test("leaving by the phone's own gesture is respected while the page stays open; only the row changes what is remembered",async()=>{
  const fake=phone({kept:true}),screen=new FullScreen(fake);
  await fake.press('pointerup');assert.equal(screen.active,true);
  const before=fake.state.changes;
  await fake.document.exitFullscreen();
  assert.equal(screen.active,false);assert.ok(fake.state.changes>before,'the row says 전체 화면 again');
  assert.equal(screen.kept,true);assert.equal(screen.armed,false);
  await fake.press('pointerup');await fake.press('click');assert.equal(fake.asked.length,1,'not taken again behind the visitor');
  // The next visit takes it up again.
  const next=phone({kept:true});assert.equal(new FullScreen(next).armed,true);
  // A window that never gives the screen (a page inside another app) is left alone after three refusals.
  const deaf=phone({kept:true,refuse:true}),never=new FullScreen(deaf);
  for(let index=0;index<5;index++)await deaf.press('pointerup');
  assert.equal(deaf.asked.length,3);assert.equal(never.armed,false);assert.equal(deaf.onWindow.size,0);
  assert.equal(never.kept,true,'what was chosen is still chosen');
  // Put away with the sidebar: nothing is left listening.
  const last=phone({kept:true}),gone=new FullScreen(last);gone.destroy();
  assert.equal(last.onWindow.size,0);assert.equal(last.onDocument.size,0);
});

test("the scene button reflects page fullscreen immediately and exits it in a single click",async()=>{
  const {SimulationDisplay}=await import('../../../../user_application/web/shell/simulation_display.js');
  const document=new EventTarget(),attrs=new Map(),host={append(button){this.button=button;}};
  document.body={dataset:{}};
  document.createElement=()=>({setAttribute(name,value){attrs.set(name,value);},remove(){},focus(){this.focused=true;}});
  let asked=0,left=0;
  document.documentElement={lang:'ko',async requestFullscreen(){asked++;}};
  document.exitFullscreen=async()=>{left++;document.fullscreenElement=null;document.dispatchEvent(new Event('fullscreenchange'));};
  // The sidebar's 전체 화면 has the screen.
  document.fullscreenElement=document.documentElement;
  const screen=new SimulationDisplay(document,host);
  assert.equal(attrs.get('aria-label'),'전체 화면 종료');assert.equal(attrs.get('aria-pressed'),'true');
  await host.button.onclick();
  assert.equal(document.body.dataset.simScreen,undefined);
  assert.equal(document.fullscreenElement,null);
  assert.equal(left,1);assert.equal(asked,0);
  assert.equal(attrs.get('aria-pressed'),'false');
  // A page can also take the screen while a flight view is already open.
  document.fullscreenElement=document.documentElement;left=0;
  document.dispatchEvent(new Event('fullscreenchange'));
  assert.equal(attrs.get('aria-pressed'),'true');
  screen.destroy();
  assert.equal(left,0);assert.equal(document.fullscreenElement,document.documentElement);
});

test('the sidebar carries the row above 홈 화면에 추가, and a display leaves only its own full screen',()=>{
  const sidebar=read('user_application/web/shell/app_sidebar.js');
  assert.match(sidebar,/import \{FullScreen\} from '\.\/full_screen\.js';/);
  // Made with the sidebar: a choice kept from an earlier visit is taken up at the first press, wherever that is.
  assert.match(sidebar,/this\.fullScreen=fullScreen\?\?new FullScreen\(\{window,document,storage,onChange:\(\)=>this\.paintFoot\(\)\}\);/);
  assert.match(sidebar,/class:'app-sidebar__row app-sidebar__row--quiet app-sidebar__full','aria-pressed':'false',\s+onclick:\(\)=>void this\.fullScreen\.toggle\(\)/);
  assert.match(sidebar,/this\.fullScreen\.available\?this\.fullButton:null,this\.install\.kind\?this\.installButton:null/);
  assert.match(sidebar,/this\.fullButton\.replaceChildren\(this\.icon\(on\?'contract':'expand',18\),this\.h\('span',\{class:'app-sidebar__label',text:label\}\)\);/);
  assert.match(sidebar,/this\.install\?\.destroy\?\.\(\);this\.fullScreen\?\.destroy\?\.\(\);/);
  // The landing display: its button leaves only its own full screen, and is not answered with the page's.
  const landing=read('user_application/web/domains/uam/landing_assist/landing_assist_studio.js');
  assert.match(landing,/if\(doc\.fullscreenElement===screen\)\{void doc\.exitFullscreen\(\);return;\}\s+void screen\.requestFullscreen\?\.\(\)\.catch\(\(\)=>\{\}\);/);
  assert.match(landing,/class:'cd-full',dataset:\{part:'full',ownScreen:''\}/);
  // The scenes' button carries the class the module leaves alone.
  assert.match(read('user_application/web/shell/simulation_display.js'),/button\.className='adt-btn adt-btn--quiet adt-icon-btn sim-screen';/);
  assert.match(read('user_application/web/shell/full_screen.js'),/const ASKS_ITSELF='\.sim-screen,\[data-own-screen\]';/);
});
