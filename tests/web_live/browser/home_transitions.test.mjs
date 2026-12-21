import {browserResourceFile} from './web_resource_paths.mjs';
// How home moves between its screens: the named moves, the rise of the solution cards, and the
// arrival a change of domain leaves on and arrives on across the reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ARRIVAL_KEY,HomeTransitions,arrivalStage,morph,motionAllowed,rememberArrival,riseCards} from '../../../platform/web/shell/home_transitions.js';

const read=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
const css=read('shell/home_transitions.css'),source=read('shell/home_transitions.js');
const satellite={domain:'satellite',label:'위성',art:'http://127.0.0.1:8766/static/shell/branding/domains/satellite.webp',tone:'#6a62d8'};

// A page whose view transitions are held until the test lets them run.
function page({reduce=false,transitions=true}={}){
  const moves=[];
  const document={documentElement:{dataset:{}},
    defaultView:{matchMedia:query=>({matches:reduce&&query==='(prefers-reduced-motion: reduce)'})}};
  if(transitions)document.startViewTransition=function(callback){
    let finish,fail;
    const move={callback,during:{...this.documentElement.dataset},skipped:0,
      finished:new Promise((resolve,reject)=>{finish=resolve;fail=reject;}),ready:Promise.resolve(),
      skipTransition(){move.skipped++;},
      run(){move.callback();finish();return move.finished;},fail(){move.callback();fail(new Error('skipped'));}};
    moves.push(move);
    return move;
  };
  return {document,moves};
}
const timers=()=>{
  const held=[];
  return {held,setTimer:(fn,ms)=>{const timer={fn,ms};held.push(timer);return timer;},
    clearTimer:timer=>{const at=held.indexOf(timer);if(at>=0)held.splice(at,1);}};
};

test('a move names itself while it runs and lets the page change only once the old screen is kept',async()=>{
  const {document,moves}=page();
  let changed=0;
  const move=morph(document,'entering',()=>{changed++;});
  assert.equal(changed,0,'the old screen is captured first');
  assert.equal(moves[0].during.homeTransition,'entering','the stylesheet knows which move it is');
  await moves[0].run();
  assert.equal(changed,1);
  assert.equal(await move.finished,true);
  assert.equal(document.documentElement.dataset.homeTransition,undefined,'and forgets it afterwards');
  move.skipTransition();assert.equal(moves[0].skipped,1);
});

test('a still screen, or a browser without the moves, changes at once and says it did not move',async()=>{
  for(const options of [{reduce:true},{transitions:false}]){
    const {document,moves}=page(options);
    let changed=0;
    const move=morph(document,'leaving',()=>{changed++;});
    assert.equal(changed,1);assert.equal(moves.length,0);
    assert.equal(document.documentElement.dataset.homeTransition,undefined);
    assert.equal(await move.finished,false);
  }
  let changed=0;
  assert.equal(await morph(null,'leaving',()=>{changed++;}).finished,false);assert.equal(changed,1);
  assert.equal(motionAllowed(page().document),true);assert.equal(motionAllowed(page({reduce:true}).document),false);
});

test('a move the browser drops still changes the page, and a later move keeps its own name',async()=>{
  const {document,moves}=page();
  let changed=0;
  const dropped=morph(document,'entering',()=>{changed++;});
  const later=morph(document,'leaving',()=>{changed++;});
  moves[0].fail();
  assert.equal(await dropped.finished,false);
  assert.equal(document.documentElement.dataset.homeTransition,'leaving','the dropped move does not clear the one after it');
  await moves[1].run();await later.finished;
  assert.equal(changed,2);assert.equal(document.documentElement.dataset.homeTransition,undefined);
  // A browser that refuses to start one at all.
  const refusing=page();
  refusing.document.startViewTransition=()=>{throw new Error('invalid state');};
  const refused=morph(refusing.document,'arriving',()=>{changed++;});
  assert.equal(changed,3);assert.equal(await refused.finished,false);
  assert.equal(refusing.document.documentElement.dataset.homeTransition,undefined);
});

test('the solution cards rise in turn, once per arrival',()=>{
  const root=new FakeElement('dialog'),cards=new FakeElement('div');
  cards.className='home-cards';cards.append(new FakeElement('button'),new FakeElement('button'),new FakeElement('button'));root.append(cards);
  const clock=timers();
  assert.equal(riseCards(root,clock),3);
  assert.deepEqual(cards.children.map(card=>card.style['--rise']),['0','1','2']);
  assert.equal(root.dataset.arrival,'domain');
  assert.equal(riseCards(root,clock),3);
  assert.equal(clock.held.length,1,'a second arrival replaces the first one\'s end');
  clock.held[0].fn();
  assert.equal(root.dataset.arrival,undefined);assert.equal(root.riseTimer,undefined);
});

test('the arrival screen is the domain\'s picture and name over its tone, hidden from assistive technology',()=>{
  const stage=arrivalStage(fakeDocument,satellite);
  assert.equal(stage.className,'domain-arrival');assert.equal(stage.dataset.domain,'satellite');
  assert.equal(stage.getAttribute('aria-hidden'),'true');assert.equal(stage.style['--tone'],'#6a62d8');
  const [image,name,progress,status]=stage.children;
  assert.deepEqual(stage.children.map(node=>node.className),['domain-arrival__art','domain-arrival__name','domain-arrival__progress','domain-arrival__status']);
  assert.equal(image.src,satellite.art);assert.equal(image.alt,'');
  assert.equal(name.textContent,'위성');assert.equal(progress.textContent,'');assert.equal(status.textContent,'');
});

test('the note for the next page keeps the path of the picture and the time it was left',()=>{
  const kept=new Map();
  const storage={setItem:(key,value)=>kept.set(key,value)};
  assert.equal(rememberArrival(storage,satellite,1000),true);
  assert.deepEqual(JSON.parse(kept.get(ARRIVAL_KEY)),
    {domain:'satellite',label:'위성',art:'/static/shell/branding/domains/satellite.webp',tone:'#6a62d8',at:1000});
  assert.equal(rememberArrival({setItem(){throw new Error('quota');}},satellite),false);
  assert.equal(rememberArrival(null,satellite),false,'with no storage there is no note, and no arrival');
});

// A page drawn by the first script for a change of domain.
function arrivedPage({reduce=false}={}){
  const {document,moves}=page({reduce});
  const stage=arrivalStage(fakeDocument,satellite);stage.setAttribute('data-arrival-page','');
  const loading=new FakeElement('section'),progress=new FakeElement('div'),step=new FakeElement('p'),home=new FakeElement('dialog'),cards=new FakeElement('div');
  loading.dataset.phase='loading';progress.setAttribute('aria-valuenow','42');step.textContent='지도 준비 중';
  cards.className='home-cards';cards.append(new FakeElement('button'),new FakeElement('button'));home.append(cards);
  const body=new FakeElement('body');body.append(loading,stage,home);
  const ids={loading,'loading-progress':progress,'loading-step':step,home};
  document.querySelector=selector=>selector==='.domain-arrival[data-arrival-page]'&&stage.parent?stage:null;
  document.getElementById=id=>ids[id]??null;
  const observers=[];
  class Observer{constructor(fn){this.fn=fn;this.watched=[];this.disconnected=false;observers.push(this);}observe(node,options){this.watched.push({node,options});}disconnect(){this.disconnected=true;}}
  const clock=timers();
  const transitions=new HomeTransitions({document,Observer,style:async()=>{},...clock});
  return {document,moves,stage,loading,progress,step,home,body,observers,clock,transitions,changed:()=>observers[0].fn()};
}

test('a page opened for a change of domain carries the arrival and shows the loading on it',()=>{
  const {transitions,stage,progress,step,loading,observers,changed,body}=arrivedPage();
  assert.equal(transitions.arriving,true);
  assert.equal(stage.style['--arrival-progress'],'42%');
  assert.equal(stage.children[3].textContent,'지도 준비 중');
  assert.deepEqual(observers[0].watched.map(entry=>entry.node),[progress,step,loading]);
  progress.setAttribute('aria-valuenow','180');step.textContent='서버 상태 수신';changed();
  assert.equal(stage.style['--arrival-progress'],'100%');assert.equal(stage.children[3].textContent,'서버 상태 수신');
  // A failure is the loading screen's to say: the arrival gives way to it.
  loading.dataset.phase='error';changed();
  assert.equal(transitions.arriving,false);assert.equal(observers[0].disconnected,true);
  assert.equal(body.children.includes(stage),false);
  // So it does when the loading screen is put away without home arriving over it.
  const quiet=arrivedPage();
  quiet.loading.hidden=true;quiet.changed();
  assert.equal(quiet.transitions.arriving,false);
});

test('home arrives over it: the page changes inside the move, the solutions rise, then the arrival is gone',async()=>{
  const {transitions,moves,stage,home,body,clock}=arrivedPage();
  let shown=0;
  const arrived=transitions.arrive(()=>{shown++;});
  assert.equal(shown,0);assert.equal(moves[0].during.homeTransition,'arriving');
  await moves[0].run();
  assert.equal(shown,1);assert.equal(stage.hidden,true,'hidden inside the move, so the picture flies out of it');
  assert.equal(home.dataset.arrival,'domain');assert.equal(clock.held.length,1);
  assert.equal(await arrived,true);
  assert.equal(transitions.arriving,false);assert.equal(body.children.includes(stage),false);
  // Without an arrival, or on a still screen, home is shown at once.
  const plain=new HomeTransitions({document:{querySelector:()=>null},style:async()=>{}});
  let plainShown=0;
  assert.equal(await plain.arrive(()=>{plainShown++;}),false);assert.equal(plainShown,1);
  const still=arrivedPage({reduce:true});
  let stillShown=0;
  assert.equal(await still.transitions.arrive(()=>{stillShown++;}),false);
  assert.equal(stillShown,1);assert.equal(still.moves.length,0);assert.equal(still.transitions.arriving,false);
  still.transitions.destroy();
});

test('constructing asks for nothing; the stylesheet is asked for once, when home is prepared',async()=>{
  const links=[];
  const head={querySelector:selector=>selector==='link[data-home-transitions-style]'?links[0]??null:null,append:link=>links.push(link)};
  const document={head,createElement:tag=>new FakeElement(tag),querySelector:()=>null};
  const transitions=new HomeTransitions({document});
  assert.equal(links.length,0);
  const first=transitions.prepare();
  assert.equal(links.length,1);
  assert.match(links[0].href,/\/shell\/home_transitions\.css$/);assert.equal(links[0].rel,'stylesheet');
  links[0].onload();await first;
  await transitions.prepare();
  assert.equal(links.length,1);
});

// The rules inside and outside one @media block, by matching braces.
function split(text,opening){
  const start=text.indexOf(opening);
  assert.ok(start>=0,opening);
  let depth=0,end=start;
  for(let at=start;at<text.length;at++){
    if(text[at]==='{')depth++;
    else if(text[at]==='}'){depth--;if(depth===0){end=at+1;break;}}
  }
  return {inside:text.slice(start,end),outside:text.slice(0,start)+text.slice(end)};
}

test('every move is inside the motion query; a still screen gets the same screens without them',()=>{
  const {inside,outside}=split(css,'@media(prefers-reduced-motion:no-preference){');
  const rules=outside.replace(/@keyframes[^{]+\{(?:[^{}]*\{[^}]*\})*[^{}]*\}/g,'');
  assert.doesNotMatch(rules,/transition:|animation|view-transition-name/,'outside the query only the keyframes and the departure');
  assert.match(rules,/#home\[data-departing\] \.home-shell\{display:none\}/);
  assert.match(inside,/@starting-style\{/,'home fades in over the work');
  assert.match(inside,/#home\[data-phase="leaving"\]::backdrop\{opacity:0/,'and away from it');
  // Every part the moves name is given by the stylesheet, and every move it animates is named.
  const named=new Set([...inside.matchAll(/view-transition-name:([a-z-]+)/g)].map(match=>match[1]));
  assert.deepEqual([...named].sort(),['aam-drone','aam-operations','domain-art','domain-name','domain-side-left','domain-side-right','domain-surface','home-title']);
  const animated=new Set([...inside.matchAll(/::view-transition-(?:group|image-pair|old|new)\(([a-z-]+)\)/g)].map(match=>match[1]).filter(name=>name!=='root'));
  assert.deepEqual([...animated].filter(name=>!named.has(name)),[]);
  const movers=source+read('shell/domain_carousel.js');
  for(const kind of ['entering','leaving','departing','arriving'])assert.match(movers,new RegExp(`'${kind}'`),kind);
  for(const kind of ['leaving','departing','arriving'])assert.match(inside,new RegExp(`html\\[data-home-transition="${kind}"\\]\\{--home-move:`),kind);
  // Every keyframe used is defined.
  const used=new Set([...css.matchAll(/animation:([a-z-]+)/g)].map(match=>match[1]));
  for(const name of used)assert.match(css,new RegExp(`@keyframes ${name}\\{`),name);
  assert.doesNotMatch(css,/#[0-9a-f]{3,8}\b/i,'tokens only');
});

test('the arrival screen sits over the loading screen and its picture stays where it is drawn',()=>{
  const loading=read('loading.css');
  assert.match(loading,/#loading \{[\s\S]*?z-index:100;/);
  assert.match(loading,/\.domain-arrival\{position:fixed;inset:0;z-index:101;/);
  assert.match(loading,/\.domain-arrival\[hidden\]\{display:none\}/);
  const motion=loading.lastIndexOf('@media(prefers-reduced-motion:no-preference){');
  assert.ok(motion>loading.indexOf('.domain-arrival{'));
  assert.doesNotMatch(loading.slice(loading.indexOf('.domain-arrival{'),motion),/transition|animation/);
});
