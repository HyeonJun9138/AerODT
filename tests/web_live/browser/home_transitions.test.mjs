import {browserResourceFile} from './web_resource_paths.mjs';
// How home moves between its screens: the cover that opens and leaves, and the
// arrival a change of domain leaves on and arrives on across the reload.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ARRIVAL_KEY,HomeTransitions,arrivalStage,morph,motionAllowed,rememberArrival} from '../../../platform/web/shell/home_transitions.js';

const read=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
const satellite={domain:'satellite',label:'위성',art:'http://127.0.0.1:8766/static/shell/branding/domains/satellite.webp',tone:'#6a62d8'};

// A page, and a cover that keeps each move it is asked for until the test lets it end.
function page({reduce=false}={}){
  const moves=[];
  const document={documentElement:{dataset:{}},defaultView:{matchMedia:query=>({matches:reduce&&query==='(prefers-reduced-motion: reduce)'})}};
  const held=(frames,options)=>{let end;const finished=new Promise(resolve=>{end=resolve;});moves.push({frames,options,end});return {finished,cancel(){}};};
  return {document,moves,held};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,2));

test('a cover is there before it opens, and the page behind it changes only after it has gone',async()=>{
  const {document,moves,held}=page();
  const cover=Object.assign(new FakeElement('div'),{ownerDocument:document,animate:held});
  let changed=0;
  const opening=morph(document,'departing',()=>{changed++;},{cover});
  assert.equal(changed,1,'the cover is put there first');
  assert.equal(await opening.finished,false,'without a card to open from it simply stands there');
  const leaving=morph(document,'arriving',()=>{changed++;},{cover});
  await settle();assert.equal(changed,1,'still standing');
  assert.equal(moves[0].frames.at(-1).opacity,0);
  moves[0].end();assert.equal(await leaving.finished,true);assert.equal(changed,2);
});

test('a still screen changes at once and says it did not move',async()=>{
  for(const [document,cover] of [[page({reduce:true}).document,{animate(){throw new Error('still');}}],[page().document,null],[null,null]]){
    let changed=0;
    const move=morph(document,'arriving',()=>{changed++;},{cover});
    assert.equal(changed,1);assert.equal(await move.finished,false);
  }
  assert.equal(motionAllowed(page().document),true);assert.equal(motionAllowed(page({reduce:true}).document),false);
});

test('the arrival screen is the domain\'s scene and name, hidden from assistive technology',()=>{
  const stage=arrivalStage(fakeDocument,satellite);
  assert.equal(stage.className,'domain-arrival');assert.equal(stage.dataset.domain,'satellite');
  assert.equal(stage.getAttribute('aria-hidden'),'true');assert.equal(stage.style['--tone'],'#6a62d8');
  const [scene,name,progress,status]=stage.children;
  assert.deepEqual(stage.children.map(node=>node.className),['scene','domain-arrival__name','domain-arrival__progress','domain-arrival__status']);
  assert.equal(scene.dataset.scene,'satellite');assert.equal(scene.dataset.bare,undefined);
  assert.equal(name.textContent,'위성');assert.equal(progress.textContent,'');assert.equal(status.textContent,'');
  // A room without a scene of its own stands its picture before the sky.
  const room=arrivalStage(fakeDocument,{domain:'flight_lab',label:'가상 풍동',art:'/solutions/aam/aircraft_analysis/ui/kp2_flow.png',tone:'#1abac1'});
  assert.deepEqual(room.children.map(node=>node.className),['scene','domain-arrival__art','domain-arrival__name','domain-arrival__progress','domain-arrival__status']);
  assert.equal(room.children[0].dataset.bare,'');assert.equal(room.children[1].alt,'');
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
function arrivedPage({reduce=false,bootShare}={}){
  const {document,moves,held}=page({reduce});
  const stage=Object.assign(arrivalStage(fakeDocument,satellite),{ownerDocument:document,animate:held});stage.setAttribute('data-arrival-page','');
  const loading=new FakeElement('section'),progress=new FakeElement('div'),step=new FakeElement('p'),home=new FakeElement('dialog'),cards=new FakeElement('div');
  loading.dataset.phase='loading';progress.setAttribute('aria-valuenow','42');step.textContent='지도 준비 중';
  cards.className='home-cards';cards.append(new FakeElement('button'),new FakeElement('button'));home.append(cards);
  const body=new FakeElement('body');body.append(loading,stage,home);
  const ids={loading,'loading-progress':progress,'loading-step':step,home};
  document.querySelector=selector=>selector==='.domain-arrival[data-arrival-page]'&&stage.parent?stage:null;
  document.getElementById=id=>ids[id]??null;
  const observers=[];
  class Observer{constructor(fn){this.fn=fn;this.watched=[];this.disconnected=false;observers.push(this);}observe(node,options){this.watched.push({node,options});}disconnect(){this.disconnected=true;}}
  const transitions=new HomeTransitions({document,Observer,bootShare});
  return {document,moves,stage,loading,progress,step,home,body,observers,transitions,changed:()=>observers[0].fn()};
}

test('the first page retains its share of the line after the shell finished',()=>{
  const {stage,progress,step,loading,changed,transitions}=arrivedPage({bootShare:.6});
  const amount=()=>Number.parseFloat(stage.style['--arrival-progress']);
  const before=amount();
  assert.ok(before>0&&before<42);
  progress.setAttribute('aria-valuenow','100');
  step.textContent='준비 완료';loading.dataset.phase='settling';changed();
  assert.equal(amount(),60);
  assert.notEqual(stage.querySelector('.domain-arrival__status').textContent,'준비 완료');
  const bar=stage.querySelector('.domain-arrival__progress');
  assert.equal(bar.getAttribute('aria-valuenow'),'60');
  assert.equal(transitions.keep(),stage);
});

test('a page opened for a change of domain carries the arrival and shows the loading on it',()=>{
  const {transitions,stage,progress,step,loading,observers,changed,body}=arrivedPage();
  assert.equal(transitions.arriving,true);
  assert.equal(stage.style['--arrival-progress'],'42%');
  assert.equal(stage.querySelector('.domain-arrival__status').textContent,'지도 준비 중');
  assert.deepEqual(observers[0].watched.map(entry=>entry.node),[progress,step,loading]);
  progress.setAttribute('aria-valuenow','180');step.textContent='서버 상태 수신';changed();
  assert.equal(stage.style['--arrival-progress'],'100%');assert.equal(stage.querySelector('.domain-arrival__status').textContent,'서버 상태 수신');
  // A failure is the loading screen's to say: the arrival gives way to it.
  loading.dataset.phase='error';changed();
  assert.equal(transitions.arriving,false);assert.equal(observers[0].disconnected,true);
  assert.equal(body.children.includes(stage),false);
  // So it does when the loading screen is put away without home arriving over it.
  const quiet=arrivedPage();
  quiet.loading.hidden=true;quiet.changed();
  assert.equal(quiet.transitions.arriving,false);
});

test('home arrives under it: the page is there first, then the cover leaves and is gone',async()=>{
  const {transitions,moves,stage,body}=arrivedPage();
  let shown=0;
  const arrived=transitions.arrive(()=>{shown++;});
  await settle();
  assert.equal(shown,1,'what opens stands behind the cover while it leaves');assert.equal(moves.length,1);assert.equal(body.children.includes(stage),true);
  moves[0].end();
  assert.equal(await arrived,true);
  assert.equal(transitions.arriving,false);assert.equal(body.children.includes(stage),false);
  // Without an arrival, or on a still screen, home is shown at once.
  const plain=new HomeTransitions({document:{querySelector:()=>null}});
  let plainShown=0;
  assert.equal(await plain.arrive(()=>{plainShown++;}),false);assert.equal(plainShown,1);
  const still=arrivedPage({reduce:true});
  let stillShown=0;
  assert.equal(await still.transitions.arrive(()=>{stillShown++;}),false);
  assert.equal(stillShown,1);assert.equal(still.moves.length,0);assert.equal(still.transitions.arriving,false);
  still.transitions.destroy();
});

test('the arrival screen sits over the loading screen, and a picture of its own is shown whole',()=>{
  const loading=read('loading.css');
  assert.match(loading,/#loading ?\{[^}]*z-index:100;/);
  assert.match(loading,/\.domain-arrival\{position:fixed;inset:0;z-index:101\}/);
  assert.match(loading,/\.domain-arrival\[hidden\]\{display:none\}/);
  assert.match(loading,/\.domain-arrival__art[^{]*\{[^}]*object-fit:contain/);
});
