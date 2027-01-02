import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LoadingPhases} from '../../../platform/web/loading.js';
const {LoadingScreen}=await import('../../../platform/web/loading_screen.js').catch(()=>({}));

function element(){return {hidden:false,dataset:{},attributes:{},textContent:'',style:{setProperty(k,v){this[k]=v;}},setAttribute(k,v){this.attributes[k]=String(v);}};}
function setup(){
  const root=element(),progress=element(),status=element(),retry=element(),frames=new Map();
  let time=0,id=0,visible=true;
  assert.equal(typeof LoadingScreen,'function');
  const screen=new LoadingScreen({root,progress,status,retry,now:()=>time,isVisible:()=>visible,
    requestFrame:fn=>{frames.set(++id,fn);return id;},cancelFrame:key=>frames.delete(key)});
  function advance(ms){while(ms>0){const dt=Math.min(16,ms);time+=dt;ms-=dt;const pending=[...frames.values()];frames.clear();for(const fn of pending)fn(time);}}
  function reach(phase){for(let i=0;root.dataset.phase!==phase && i<250;i++)advance(16);assert.equal(root.dataset.phase,phase);}
  return {screen,root,progress,status,retry,frames,advance,reach,setVisible:v=>{visible=v;}};
}

test('flight progress is bounded by actual work, with truthful accessible progress',()=>{
  const {screen,progress}=setup();
  screen.paint(80,45);assert.equal(progress.style['--loading-progress'],'45%');
  assert.equal(progress.attributes['aria-valuenow'],'45');
  screen.paint(99.99,100);assert.equal(progress.attributes['aria-valuenow'],'99');
  screen.paint(NaN,30);assert.equal(progress.style['--loading-progress'],'0%');
  screen.paint(-5,30);assert.equal(progress.attributes['aria-valuenow'],'0');
});

test('visible percent uses the same whole completed percentage as accessible progress',()=>{
  const {screen,progress}=setup();
  screen.paint(73.99,62.45);
  assert.equal(progress.attributes['data-percent'],'62');
  assert.equal(progress.attributes['data-percent'],progress.attributes['aria-valuenow']);
  screen.finish(100,'준비 완료',{reducedMotion:true});
  assert.equal(progress.attributes['data-percent'],'100');
});

test('a partial launch hands its progress to the first workspace only, even if its cover opens after the fade',()=>{
  for(const late of [false,true]){
    const {screen,root,advance,reach}=setup();
    screen.finish(30,'Opening flight',{holdMs:0});
    assert.equal(screen.takeShare(),0);
    reach('leaving');
    if(late){advance(500);assert.equal(root.hidden,true);}
    assert.equal(screen.takeShare(),.3);
    assert.equal(screen.takeShare(),0,'cancelling and trying again must start a fresh bar');
  }
});

test('repeated completion cannot restart the fade or entry flight',()=>{
  const {screen,root,advance,reach}=setup();let entries=0;
  const options={onLeave:()=>{entries++;}};
  screen.finish(100,'준비 완료',options);reach('ready');
  screen.finish(100,'늦은 응답',options);advance(100);
  assert.equal(root.dataset.phase,'leaving');assert.equal(entries,1);
  screen.finish(100,'늦은 응답',options);advance(900);
  screen.finish(100,'늦은 응답',options);advance(3000);
  assert.equal(root.hidden,true);assert.equal(entries,1);
});

test('a synchronous entry failure keeps retry visible without rescheduling its cancelled frame',()=>{
  const {screen,root,retry,frames,advance,reach}=setup();
  screen.finish(100,'준비 완료',{onLeave:()=>{throw new Error('context lost');}});
  reach('ready');advance(900);advance(3000);
  assert.equal(root.dataset.phase,'error');assert.equal(root.hidden,false);
  assert.equal(retry.hidden,false);assert.equal(frames.size,0);
});

test('entry callback disposal and explicit failure cannot reschedule cancelled frames',()=>{
  for(const action of ['destroy','fail']){
    const {screen,root,frames,advance,reach}=setup();
    screen.finish(100,'준비 완료',{onLeave:()=>screen[action]('렌더 오류',65)});
    reach('ready');advance(900);
    assert.equal(frames.size,0);assert.equal(root.hidden,false);
  }
});

test('an asynchronous entry rejection restores retry even after the veil is hidden',async()=>{
  for(const delay of [0,900]){
    const {screen,root,retry,frames,advance,reach}=setup();let rejectEntry;
    const entry=new Promise((_,reject)=>{rejectEntry=reject;});
    screen.finish(100,'준비 완료',{onLeave:()=>entry});
    reach('ready');advance(900+delay);rejectEntry(new Error('render failure'));
    await Promise.resolve();advance(3000);
    assert.equal(root.dataset.phase,'error');assert.equal(root.hidden,false);
    assert.equal(retry.hidden,false);assert.equal(frames.size,0);
  }
});

test('a disposed screen ignores a late entry rejection',async()=>{
  const {screen,root,retry,advance,reach}=setup();let rejectEntry;
  screen.finish(100,'준비 완료',{onLeave:()=>new Promise((_,reject)=>{rejectEntry=reject;})});
  reach('ready');advance(900);screen.destroy();rejectEntry(new Error('late'));
  await Promise.resolve();assert.equal(retry.hidden,true);assert.equal(root.dataset.phase,'leaving');
});

test('fast startup hands over on the next frame after filling and fades within a quarter second',()=>{
  const {screen,root,progress,advance,reach}=setup();
  screen.paint(20,70);screen.finish(100,'준비 완료');
  assert.equal(progress.attributes['aria-valuenow'],'20');assert.equal(root.dataset.phase,'settling');
  advance(70);const middle=Number(progress.attributes['aria-valuenow']);assert.ok(middle>20 && middle<100);
  reach('ready');assert.equal(progress.attributes['aria-valuenow'],'100');assert.equal(root.hidden,false);
  advance(16);assert.equal(root.dataset.phase,'leaving');
  advance(239);assert.equal(root.hidden,false);
  advance(1);assert.equal(root.hidden,true);
});

test('the map is told to begin its entry exactly once, as the veil starts lifting',()=>{
  const {screen,root,advance,reach}=setup();
  const started=[];
  screen.finish(100,'준비 완료',{onLeave:()=>started.push(root.dataset.phase)});
  reach('ready');
  assert.deepEqual(started,[],'nothing moves while the completion is still being read');
  advance(900);
  assert.deepEqual(started,['leaving'],'the flight starts with the fade, so the map is already moving when seen');
  advance(2000);
  assert.equal(started.length,1,'and only once');
});

test('reduced motion still hands the map its arrival, with a shorter hold and fade',()=>{
  const {screen,root,advance}=setup();
  const started=[];
  screen.finish(100,'완료',{reducedMotion:true,onLeave:()=>started.push(root.dataset.phase)});
  assert.equal(root.hidden,false);assert.deepEqual(started,[]);
  advance(16);assert.deepEqual(started,['leaving'],'the map is told to arrive, not skipped');
  advance(79);assert.equal(root.hidden,false);
  advance(1);assert.equal(root.hidden,true);
});

test('an arrival for a change of domain hands over as soon as its line is full',()=>{
  const {screen,root,advance,reach}=setup();
  const started=[];
  screen.finish(100,'준비 완료',{holdMs:0,onLeave:()=>started.push(root.dataset.phase)});
  reach('ready');assert.deepEqual(started,[]);
  advance(16);
  assert.deepEqual(started,['leaving'],'nothing on the screen is left to be read');
  // A hold that is not a length keeps the usual one.
  for(const holdMs of [-1,NaN,'0']){
    const usual=setup();const late=[];
    usual.screen.finish(100,'준비 완료',{holdMs,onLeave:()=>late.push(1)});
    usual.reach('ready');usual.advance(16);assert.deepEqual(late,[1],String(holdMs));
  }
});

test('the finished screen stays up until the screen that follows can be drawn',async()=>{
  // Home's stylesheets came after the start had finished: the fade uncovered the bare map, and home stood only later.
  const {screen,root,progress,advance,reach}=setup();const started=[];let arrive;
  screen.finish(100,'준비 완료',{until:new Promise(resolve=>{arrive=resolve;}),onLeave:()=>started.push(root.dataset.phase)});
  reach('ready');advance(3000);
  assert.equal(root.dataset.phase,'ready');assert.equal(root.hidden,false);assert.deepEqual(started,[]);
  assert.equal(progress.attributes['aria-valuenow'],'100');
  arrive();await new Promise(setImmediate);advance(16);
  assert.deepEqual(started,['leaving'],'it leaves on the next frame');
  advance(240);assert.equal(root.hidden,true);
});

test('what has already arrived adds no frame, and a warning is still held for its own time',async()=>{
  const ready=setup();ready.screen.finish(100,'준비 완료',{until:Promise.resolve()});await new Promise(setImmediate);
  ready.reach('ready');ready.advance(16);assert.equal(ready.root.dataset.phase,'leaving');
  const partial=setup();partial.screen.finish(85,'일부 연결 실패',{until:Promise.resolve()});await new Promise(setImmediate);
  partial.reach('ready');partial.advance(880);assert.equal(partial.root.dataset.phase,'ready');
  partial.advance(20);assert.equal(partial.root.dataset.phase,'leaving');
});

test('a next screen that fails to arrive, or never answers, does not keep the start up for good',async()=>{
  const refused=setup();refused.screen.finish(100,'준비 완료',{until:Promise.reject(new Error('HTTP 503'))});await new Promise(setImmediate);
  refused.reach('ready');refused.advance(16);assert.equal(refused.root.dataset.phase,'leaving');
  const silent=setup();silent.screen.finish(100,'준비 완료',{until:new Promise(()=>{})});
  silent.reach('ready');silent.advance(9900);assert.equal(silent.root.dataset.phase,'ready');
  silent.advance(200);assert.equal(silent.root.dataset.phase,'leaving');
});

test('partial startup fills only completed work and never claims 100%',()=>{
  const {screen,root,progress,reach,status}=setup();
  screen.finish(70,'일부 연결 실패 — 제한 모드로 시작');
  reach('ready');assert.equal(progress.attributes['aria-valuenow'],'70');assert.equal(root.hidden,false);
  assert.match(status.textContent,/제한 모드/);
});

test('errors interrupt fill or fade and queued callbacks cannot hide the retry',()=>{
  for(const phase of ['settling','leaving']){
    const {screen,root,progress,frames,retry,status,reach,advance}=setup();
    screen.finish(100,'준비 완료');reach(phase);const late=[...frames.values()][0];
    screen.fail('렌더링 실패',70);late(5000);advance(3000);
    assert.equal(root.hidden,false);assert.equal(root.dataset.phase,'error');assert.equal(retry.hidden,false);
    assert.equal(progress.attributes['aria-valuenow'],'70');assert.match(status.textContent,/렌더링 실패/);
    screen.paint(100,100);assert.equal(progress.attributes['aria-valuenow'],'70');
  }
});

test('reduced motion keeps a partial availability warning readable without delaying a complete startup',()=>{
  const {screen,root,progress,advance}=setup();screen.finish(85,'일부 연결 실패',{reducedMotion:true});
  assert.equal(progress.attributes['aria-valuenow'],'85');assert.equal(root.hidden,false);
  advance(1999);assert.equal(root.dataset.phase,'ready');
  advance(1);assert.equal(root.dataset.phase,'leaving');advance(80);assert.equal(root.hidden,true);
});

test('hidden tabs do not consume the visible completion hold; disposal cancels callbacks',()=>{
  const a=setup();a.screen.finish(100,'완료',{reducedMotion:true,holdMs:300});a.setVisible(false);a.advance(5000);
  assert.equal(a.root.hidden,false);a.setVisible(true);a.advance(300);a.advance(79);assert.equal(a.root.hidden,false);a.advance(1);assert.equal(a.root.hidden,true);
  const b=setup();b.screen.finish(100,'완료');const late=[...b.frames.values()][0];b.screen.destroy();late(5000);
  assert.equal(b.frames.size,0);assert.equal(b.root.hidden,false);
});

test('late successful API work cannot overwrite a render failure during boot',async()=>{
  const {screen,root,status,retry}=setup();
  const phases=new LoadingPhases(['globe','assets','snapshot']);
  const report=(key,message)=>{phases.complete(key);screen.setStatus(message);};
  report('globe','서버 확인 중');
  phases.fail('globe','렌더 오류');screen.fail('렌더 오류',phases.percent);
  await Promise.resolve();report('assets','자산 수신');report('snapshot','서버 상태 수신');
  screen.finish(phases.percent,'준비 완료');
  assert.equal(phases.ready,false);assert.equal(root.hidden,false);assert.equal(retry.hidden,false);
  assert.equal(status.textContent,'렌더 오류');
  const app=readFileSync(new URL('../../../platform/web/app.js',import.meta.url),'utf8');
  assert.match(app,/function report\(key, message\) \{phases.complete\(key\);loadingScreen.setStatus\(message\);\}/);
});

test('the start screen has the brand, one line, one word and one button',()=>{
  const html=readFileSync(new URL('../../../platform/web/index.html',import.meta.url),'utf8');
  // One mark, for the dark ground the scene is in both themes.
  assert.match(html,/<h1[^>]*id="loading-title"[^>]*><picture>[\s\S]*?<img[^>]*class="loading-logo"[^>]*alt="AERODT"[^>]*><\/picture><\/h1>/);
  assert.match(html,/<section id="loading"[^>]*>\s*<span class="scene" data-scene="seoul" aria-hidden="true">/);
  assert.match(html,/id="loading-progress"[^>]*role="progressbar"/);
  assert.match(html,/id="loading-progress"[^>]*aria-label="시작 준비 진행률"/);
  assert.match(html,/<div class="loading-actions"><button id="retry" class="adt-btn adt-btn--primary" hidden>다시 시도<\/button><\/div>/);
  assert.doesNotMatch(html,/TWINNING/);
  assert.doesNotMatch(html,/id="loading-bar"|id="loading-percent"|AERO TWINNING/);
  assert.match(html,/id="loading-step"[^>]*role="status"/);
});

test('the loading line shows work that is done, in one flat colour, the same in every loading screen',()=>{
  const css=readFileSync(new URL('../../../platform/web/loading.css',import.meta.url),'utf8');
  assert.match(css,/translate:calc\(var\(--loading-progress,var\(--arrival-progress,0%\)\) - 100%\)/);
  assert.doesNotMatch(css,/gradient\(|#[0-9a-f]{3,8}\b(?!["')])/i,'one colour, from the tokens');
  // An unknown graph may move while there is no count. A measured step must hold its actual width.
  for(const [,selectors,body] of css.matchAll(/([^{}]*#loading-progress[^{}]*)\{([^}]+)\}/g)){
    if(!/animation:[^;]*infinite/.test(body))continue;
    assert.match(selectors,/#loading\[data-phase=loading\] #loading-progress/);
    if(/animation:adt-loader-breathe/.test(body)&&selectors.includes('[aria-valuenow]:not(')){
      assert.match(selectors,/\[aria-valuenow\]:not\(\[aria-valuenow="0"\],\[aria-valuenow="100"\]\)::after\s*$/);
      assert.match(body,/^\s*animation:adt-loader-breathe [^;]+;?\s*$/,'only opacity may change between measured steps');
      continue;
    }
    assert.match(selectors,/\):is\(:not\(\[aria-valuenow\]\),\[aria-valuenow="0"\]\)::after\s*$/);
  }
  // Name, line and word are each written once for all of them; a studio page's name is that of its page.
  for(const part of [['.domain-arrival__name','#operations-loading-title','.loading-flight-name'],
    ['#loading-progress','.domain-arrival__progress','.operations-loading-bar','.adt-loader__bar'],
    ['#loading-step','.domain-arrival__status','#operations-loading-label','.adt-loader__status']]){
    const rule=[...css.matchAll(/:is\(([^{]*)\)\{/g)].map(found=>found[1]).find(list=>part.every(name=>list.includes(name)));
    assert.ok(rule,part.join(' '));
  }
});

test('loading logo uses the original aspect ratio and no added image backing',()=>{
  const css=readFileSync(new URL('../../../platform/web/loading.css',import.meta.url),'utf8');
  const logo=css.match(/\.loading-logo\s*\{([^}]+)\}/)[1];
  assert.match(logo,/width:100%/);assert.match(logo,/height:auto/);
  assert.doesNotMatch(logo,/background:|filter:/);
});

test('a studio loader uses the owning field for its scene and keeps the action and status separate',async()=>{
  const {StudioShell}=await import('../../../platform/web/shell/studio_shell.js');
  const {fakeDocument}=await import('./fake_dom.mjs');
  for(const [language,domain,name,preparing] of [
    ['ko','uam','항로 설계','화면 준비 중'],
    ['en','satellite','Orbit design','Preparing the page'],
  ]){
    const shell=Object.assign(Object.create(StudioShell.prototype),{
      document:fakeDocument,language,solution:{domain:'library',home_domain:domain},name:()=>name,
    });
    const cover=shell.loader({opens:domain==='uam'?'routes':'orbit_design',icon:'globe'});
    assert.equal(cover.dataset.domain,domain);
    assert.equal(cover.getAttribute('role'),'status');
    assert.equal(cover.querySelector('.adt-loader__label').textContent,name);
    assert.equal(cover.querySelector('.adt-loader__status').textContent,preparing);
    assert.ok(cover.querySelector('.adt-loader__bar'));
  }
});

test('the pictures of the loading screens fly only with motion enabled',()=>{
  const file=path=>readFileSync(browserResourceFile('/static/'+path),'utf8');
  // Their scenes: shell/scenes/scene.css (entry_scenes.test.mjs). Here the pictures that stand in a scene's place.
  const css=file('loading.css'), motion=css.lastIndexOf('@media(prefers-reduced-motion:no-preference)');
  const normal=css.slice(motion);
  assert.ok(motion>0);
  assert.match(normal,/\.domain-arrival__art/);
  assert.match(normal,/#operations-loading-aircraft/);
  assert.doesNotMatch(css.slice(0,motion).replace(/@keyframes [a-z-]+\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g,''),/animation:aircraft-hover/);
});
