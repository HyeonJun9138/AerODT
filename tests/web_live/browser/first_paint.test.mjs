// The page's own first script (index.html): it draws the arrival of a solution before any module runs.
import {browserResourceFile} from './web_resource_paths.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ARRIVAL_FRESH_MS,ARRIVAL_KEY,arrivalStage,rememberArrival} from '../../../platform/web/shell/home_transitions.js';
import {sceneNode} from '../../../platform/web/shell/scenes/scene.js';

const read=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
const satellite={domain:'satellite',label:'위성',art:'http://127.0.0.1:8766/static/shell/branding/domains/satellite.webp',tone:'#6a62d8'};

test('the script stands straight after the loading screen and before any module',()=>{
  const html=read('index.html'),loading=html.indexOf('</section>',html.indexOf('id="loading"')),arrival=html.indexOf('<script id="domain-arrival">');
  assert.ok(loading>0&&arrival>loading&&arrival<html.indexOf('<script type="module"'));
});

// The page's first script, run as the browser runs it, before anything else is painted.
function firstPaint(stored,{now=50_000,studio='',language='ko',hash='',design=false}={}){
  const html=read('index.html');
  const code=html.match(/<script id="domain-arrival">([\s\S]*?)<\/script>/)[1];
  const store=new Map(stored===undefined?[]:[[ARRIVAL_KEY,stored]]);
  const placed=[];
  const loading={parentNode:{insertBefore:(node,next)=>placed.push({node,next})},nextSibling:'next to the loading screen'};
  // The scene written into the start, which the arrival takes a copy of.
  const scene=sceneNode(fakeDocument,'seoul');scene.cloneNode=()=>sceneNode(fakeDocument,'seoul');
  const document={documentElement:new FakeElement('html'),getElementById:id=>id==='loading'?loading:null,querySelector:selector=>selector==='#loading .scene'?scene:null,
    createElement:tag=>{const node=new FakeElement(tag);node.appendChild=child=>node.append(child);return node;}};
  const sessionStorage={getItem:key=>store.has(key)?store.get(key):null,removeItem:key=>store.delete(key)};
  document.documentElement.dataset.startStudio=studio;
  if(design)document.documentElement.dataset.designRoom='true';
  const localStorage={getItem:key=>key==='aerodt.home.language.v1'?language:null};
  vm.runInNewContext(code,{document,sessionStorage,localStorage,location:{hash},Date:{now:()=>now},JSON,String});
  return {stage:placed[0]?.node??null,start:scene,next:placed[0]?.next,left:store.has(ARRIVAL_KEY),placed:placed.length};
}

test('Aircraft Design keeps its drawing and entry time across a reload',()=>{
  const options={studio:'flight_lab',design:true};
  for(const stored of [undefined,JSON.stringify({at:49000,domain:'flight_design',label:'설계',
    art:'/static/domains/flight_lab/plan.svg',tone:'#1878bb'})]){
    const {stage,placed}=firstPaint(stored,options);
    assert.equal(placed,1);
    assert.equal(stage.getAttribute('data-domain'),'flight_design');
    assert.equal(stage.getAttribute('data-arrival-at'),stored?'49000':'50000');
    assert.equal(stage.children[0].dataset.bare,'','its own drawing before the sky, without the sky\'s aircraft');
    assert.equal(stage.children[1].src,stored?'/static/domains/flight_lab/plan.svg':'/solutions/aam/aircraft_design/ui/plan.svg');
    assert.equal(stage.children[2].textContent,'설계');
  }
});

test('an arrival reports that it is working before modules load, without inventing a percentage',()=>{
  for(const language of ['ko','en']){
    const {stage}=firstPaint(undefined,{hash:'#/cinema',language});
    assert.equal(stage.children[3].textContent,language==='en'?'Loading the workspace':'작업 화면 불러오는 중');
    assert.equal(stage.children[2].getAttribute('aria-valuenow'),null);
  }
  const css=read('loading.css');
  for(const target of ['#loading-progress','.domain-arrival__progress']){
    assert.ok(css.split('}').some(rule=>rule.includes(target)&&rule.includes('adt-loader-sweep')));
    assert.ok(css.split('}').some(rule=>rule.includes(target)&&rule.includes('adt-loader-breathe')));
  }
});

test('Cinema has one initial cover on card and direct viewer routes',()=>{
  for(const hash of ['#/cinema','#/library/cinema','#/library/cinema/viewer']){
    const {stage,placed}=firstPaint(undefined,{hash});
    assert.equal(placed,1);
    assert.equal(stage.getAttribute('data-domain'),'cinema');
    assert.equal(stage.children[0].dataset.scene,'cinema');assert.equal(stage.children[0].querySelector('.scene__plate').src,'/static/shell/scenes/cinema.webp');
    assert.equal(stage.children[1].textContent,'Cinema');
  }
  assert.equal(firstPaint(undefined,{hash:'#/library/drone'}).placed,0);
});

test('after the reload the first script draws the same arrival, from a fresh note of the right shape only',()=>{
  const note=overrides=>{const kept=new Map();rememberArrival({setItem:(key,value)=>kept.set(key,value)},satellite,49_000);
    return JSON.stringify({...JSON.parse(kept.get(ARRIVAL_KEY)),...overrides});};
  const drawn=firstPaint(note());
  assert.equal(drawn.left,false,'the note is read once');
  assert.equal(drawn.next,'next to the loading screen');
  const twin=arrivalStage(fakeDocument,satellite);
  assert.deepEqual(drawn.stage.children.map(node=>node.className),twin.children.map(node=>node.className),'the same screen the page left on');
  assert.equal(drawn.stage.getAttribute('data-arrival-page'),'');assert.equal(drawn.stage.getAttribute('data-domain'),'satellite');
  assert.equal(drawn.stage.getAttribute('aria-hidden'),'true');assert.equal(drawn.stage.style['--tone'],'#6a62d8');
  assert.equal(drawn.stage.children[0].querySelector('.scene__picture').src,'/static/shell/scenes/satellite_craft.webp');
  assert.ok(twin.children[0].querySelector('.scene__picture').src.endsWith('/shell/scenes/satellite_craft.webp'));
  assert.equal(drawn.stage.children[0].dataset.ready,'now','with its pictures, as it is drawn');
  assert.equal(drawn.stage.children[1].textContent,'위성');
  // Anything else is not this tab's arrival: the page starts as usual, and the note is gone.
  for(const [why,stored] of [
    ['too old',note({at:50_000-ARRIVAL_FRESH_MS-1})],['from the future',note({at:51_000})],
    ['another picture',note({art:'https://example.invalid/x.webp'})],['a way out of the folder',note({art:'/static/shell/branding/domains/../x.webp'})],
    ['a tone that is more than a colour',note({tone:'red;background:url(x)'})],['a domain that is not a name',note({domain:'<b>'})],
    ['not a note',`{"domain":`],['no note',undefined]]){
    const plain=firstPaint(stored);
    assert.equal(plain.placed,0,why);assert.equal(plain.left,false,why);
  }
  // The name is text, never markup, and is kept short.
  const long=firstPaint(note({label:'<img src=x onerror=alert(1)>'.repeat(4)}));
  assert.equal(long.stage.children[1].textContent.length,40);assert.equal(long.stage.children[1].children.length,0);
});

test('a direct flight lab bookmark has the same single KP2 cover as the AAM card on first paint',()=>{
  for(const language of ['ko','en']){
    const {stage,placed}=firstPaint(undefined,{studio:'flight_lab',language});
    assert.equal(placed,1);
    assert.equal(stage.getAttribute('data-domain'),'flight_lab');
    assert.equal(stage.children[1].src,'/solutions/aam/aircraft_analysis/ui/kp2_flow.png');
    assert.equal(stage.children[2].textContent,language==='ko'?'가상 풍동':'Virtual wind tunnel');
  }
  assert.equal(firstPaint(undefined,{studio:'comm'}).placed,0);
});

