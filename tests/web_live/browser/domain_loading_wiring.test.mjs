import {browserResourceFile} from './web_resource_paths.mjs';
// How the ring and the page use the domain loading (shell/domain_loading.js): entering from the
// ring opens the card as the loading screen, and the page prepares each domain from the same
// loaders its studios are made from. These lines live in files shared with other work.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {DomainCarousel} from '../../../platform/web/shell/domain_carousel.js';

const web=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
const settle=()=>new Promise(resolve=>setImmediate(resolve));
const catalog={solutions:[{domain:'uam',id:'design_analysis',state:'ready',entry:'modes'},{domain:'satellite',id:'orbit_sim',state:'ready',entry:'modes'}]};

// The ring with a domain to prepare: it opens the card as the loading screen and arrives from it.
function ring(prepare){
  const root=new FakeElement('dialog'),main=new FakeElement('div'),picker=new FakeElement('div'),heading=new FakeElement('div'),cards=new FakeElement('div');
  main.className='home-main';picker.className='home-picker';heading.className='home-heading';cards.className='home-cards';
  heading.append(new FakeElement('h2'));picker.append(heading,cards);main.append(picker);root.append(main);
  root.addEventListener=()=>{};root.removeEventListener=()=>{};
  const moves=[],entered=[];
  const transition=(document,kind,update)=>{moves.push(kind);update();return {finished:Promise.resolve(true)};};
  const carousel=new DomainCarousel({root,document:fakeDocument,catalog:()=>catalog,onEnter:id=>{
    assert.equal(root.dataset.departing,undefined,'the solutions must be visible before onEnter focuses the first card');
    entered.push(id);
  },style:async()=>{},transition,
    prepareDomain:prepare,now:()=>5000,setTimer:()=>null,clearTimer:()=>{}});
  carousel.mount();carousel.render();
  assert.equal(typeof carousel.prepare,'function','the ring keeps its own prepare()');
  return {root,carousel,moves,entered};
}

test('entering from the ring opens the card as the domain loading screen, prepares, then arrives at the solutions',async()=>{
  let release,asked=null;
  const {root,carousel,moves,entered}=ring((domain,node,{since,expanded})=>{asked={domain,node,since,expanded};return new Promise(resolve=>{release=resolve;});});
  carousel.turnTo(2);
  const going=carousel.press(2);
  assert.equal(going,true);
  await settle();
  assert.deepEqual(moves,['departing']);
  assert.equal(asked.domain,'satellite');assert.equal(asked.since,5000,'timed from the press');
  assert.equal(await asked.expanded,true,'the preparation can wait for the card to finish expanding');
  assert.equal(asked.node.dataset.loading,'domain');assert.equal(root.dataset.departing,'true');
  assert.ok(root.children.includes(asked.node),'the loading screen stands over home');
  assert.equal(carousel.press(2),false,'a second press while loading does nothing');
  assert.deepEqual(entered,[],'the solutions wait for the domain');
  release();await settle();await settle();
  assert.deepEqual(moves,['departing','arriving']);
  assert.deepEqual(entered,['satellite']);
  assert.equal(root.children.includes(asked.node),false);assert.equal(root.dataset.departing,undefined);
  assert.equal(carousel.departing,false);
});

test('a preparation that fails still lets the domain open',async()=>{
  const {carousel,entered}=ring(async()=>{throw new Error('broken');});
  carousel.turnTo(0);carousel.press(0);
  for(let i=0;i<4;i++)await settle();
  assert.deepEqual(entered,['uam']);
});

test('the page prepares each domain from the same page loaders the studios are made from',()=>{
  const app=web('app.js');
  assert.match(app,/const pageModules=\{/);
  assert.doesNotMatch(app.slice(app.indexOf('new StudioShell(')),/host=>import\(/,'every studio is made from its loader');
  assert.match(app,/prepareDomain:standDomainLoading,/);
  const loading=app.slice(app.indexOf('const standDomainLoading='),app.indexOf('const openField='));
  assert.match(app,/const pageCards=\{flight_design:\[[^\]]*\],cinema:\[[^\]]*\]\};/,'설계 and Cinema open a page straight from their card');
  assert.match(loading,/Object\.hasOwn\(pageCards,domain\)/);
  assert.match(loading,/await expanded;\s+const studio=await openMode\(solution,item,[^\n]*true\);/,
    '설계 and Cinema wait for the zoom and open under the existing cover');
  assert.match(loading,/await studio\.firstView;/,'the first model is part of the same wait');
  assert.match(app,/homeTransitions\.keep\(\)/);
});

test('the first script carries the press time over the reload',()=>{
  assert.match(web('index.html'),/stage\.setAttribute\('data-arrival-at',String\(Math\.round\(note\.at\)\)\)/);
});
