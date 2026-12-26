import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {HomeScreen,solutionsFor} from '../../../platform/web/shell/home_screen.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
test('returning to a torn-down document reloads the current screen once, normal tab switches do not',async()=>{
  const {recoverPageOnReturn}=await import('../../../platform/web/shell/route.js');
  const page=new EventTarget(),vis=page.document=new EventTarget(),restored=[];
  page.location={hash:'#/library/cinema/viewer',reload(){restored.push(this.hash);}};
  recoverPageOnReturn(page);
  page.dispatchEvent(new Event('pageshow'));
  for(const hidden of [true,false]){vis.hidden=hidden;vis.dispatchEvent(new Event('visibilitychange'));}
  assert.deepEqual(restored,[]);
  page.location.hash='#/home';
  page.dispatchEvent(Object.assign(new Event('pagehide'),{persisted:true}));
  assert.deepEqual(restored,[]);
  page.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  page.dispatchEvent(new Event('pageshow'));
  assert.deepEqual(restored,['#/home']);
  assert.match(read('platform/web/app.js'),/recoverPageOnReturn\(window\)/);
});
test('a mobile preview can return to Cinema through visibility before pageshow',async()=>{
  const {recoverPageOnReturn}=await import('../../../platform/web/shell/route.js');
  const page=new EventTarget(),vis=page.document=new EventTarget();
  let loads=0;
  page.location={reload(){loads++;}};
  recoverPageOnReturn(page);
  page.dispatchEvent(new Event('pagehide'));
  vis.hidden=true;vis.dispatchEvent(new Event('visibilitychange'));
  assert.equal(loads,0);
  vis.hidden=false;vis.dispatchEvent(new Event('visibilitychange'));
  page.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
  assert.equal(loads,1);
});
const catalog={schema_version:1,solutions:[
  {id:'design_analysis',domain:'uam',label:'설계, 분석',line:'가상 운항으로 설계안을 비교합니다',icon:'chart',state:'ready',stages:[]},
  {id:'learning_lab',domain:'uam',label:'AI 학습',line:'기록으로 학습합니다',icon:'network',state:'planned',stages:[]},
  {id:'satellite_observation',domain:'satellite',label:'위성 관측',line:'위성 위치와 궤도를 봅니다',icon:'satellite',state:'ready',stages:[]},
],modules:[]};

function setup(options={}){
  const cards=new FakeElement('div'),status=new FakeElement('p'),theme=new FakeElement('button');
  const languages=['ko','en'].map(lang=>{const b=new FakeElement('button');b.dataset.homeLanguage=lang;return b;});
  const title=new FakeElement('h2');
  const events=new Map();
  const root={dataset:{},open:false,showModal(){this.open=true;},close(){this.open=false;},
    addEventListener(k,v){events.set(k,v);},removeEventListener(k){events.delete(k);},
    querySelector:selector=>({'.home-title':title,'[data-home-cards]':cards,'[data-home-status]':status,'[data-home-theme]':theme})[selector]??null,
    querySelectorAll:selector=>selector==='[data-home-language]'?languages:[]};
  const document={...fakeDocument,documentElement:{dataset:{theme:'dark'}}};
  const calls=[];
  const screen=new HomeScreen({root,document,transitionMs:0,loadCatalog:async()=>catalog,
    onSelect:async(domain,solution)=>{calls.push(['select',domain,solution.id]);},
    onAfterClose:(domain,solution)=>calls.push(['after',domain,solution.id]),
    onSwitchDomain:(domain,solution)=>calls.push(['switch',domain,solution.id]),...options});
  return {screen,root,cards,status,theme,languages,title,events,calls,document};
}

test('home lists UAM solutions even when opened from another workspace and blocks planned cards',async()=>{
  const s=setup({activeDomain:()=>'satellite'});await s.screen.load();
  s.screen.show();
  const cards=s.cards.children;
  assert.deepEqual(cards.map(c=>c.dataset.solution),['design_analysis','learning_lab']);
  assert.equal(s.cards.dataset.count,'2');
  assert.match(cards[0].getAttribute('aria-label'),/설계, 분석\. 가상 운항으로 설계안을 비교합니다\. 사용 가능/);
  assert.equal(cards[1].dataset.state,'planned');
  assert.equal(cards[1].querySelector('.home-card__state').textContent,'준비 중');
  assert.equal(cards[1].disabled,true);
  assert.equal(await s.screen.choose('uam','learning_lab'),false);
  assert.deepEqual(s.calls,[]);
  assert.deepEqual(solutionsFor(catalog,'uam').map(x=>x.id),['design_analysis','learning_lab']);
});

test('a card lists the solutions whose home domain it is, in their order, and finds one by the domain it runs in',async()=>{
  // ADR 20261203_home_domains: each Library runs in the library domain and comes last under its own card.
  const lines={schema_version:1,modules:[],solutions:[
    {id:'drone',domain:'library',home_domain:'drone',order:90,label:'Library',state:'ready',entry:'studio',stages:[]},
    {id:'ai_labs',domain:'drone',home_domain:'drone',order:2,label:'AI Labs',state:'ready',stages:[]},
    {id:'flight_sim',domain:'drone',home_domain:'drone',order:1,label:'DroneSim',state:'ready',stages:[]},
    {id:'uam',domain:'library',home_domain:'uam',order:90,label:'Library',state:'ready',entry:'studio',stages:[]},
  ]};
  assert.deepEqual(solutionsFor(lines,'drone').map(x=>`${x.domain}/${x.id}`),['drone/flight_sim','drone/ai_labs','library/drone']);
  assert.deepEqual(solutionsFor(lines,'library'),[],'no card of its own');
  const s=setup({loadCatalog:async()=>lines});await s.screen.load();
  s.screen.domain='drone';s.screen.show();
  assert.deepEqual(s.cards.children.map(c=>[c.dataset.domain,c.dataset.solution]),[['drone','flight_sim'],['drone','ai_labs'],['library','drone']]);
  assert.equal(s.root.dataset.homeDomain,'drone');
  assert.equal(s.screen.find('library','drone').label,'Library');
  assert.equal(s.screen.find('drone','drone'),null,'an address names the domain a solution runs in');
  // A catalogue from an older server names no home domain: a solution stays under the domain it runs in.
  assert.deepEqual(solutionsFor({solutions:[{id:'flight_sim',domain:'drone'}]},'drone').map(x=>x.id),['flight_sim']);
});

test('switching language translates the home cards and controls and survives reopening',async()=>{
  const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  const s=setup({storage});await s.screen.load();s.screen.show();
  assert.equal(s.title.textContent,'제품 선택');
  s.languages[1].onclick();
  assert.equal(s.root.lang,'en');assert.equal(s.title.textContent,'Choose a product');
  assert.match(s.cards.children[1].getAttribute('aria-label'),/AILabs.*Coming soon/);
  assert.equal(s.languages[1].getAttribute('aria-pressed'),'true');
  assert.equal(s.theme.getAttribute('aria-label'),'Switch to light theme');
  const reopened=setup({storage});await reopened.screen.load();reopened.screen.show();
  assert.equal(reopened.root.lang,'en');
  reopened.languages[0].onclick();assert.equal(reopened.title.textContent,'제품 선택');
});

test('choosing opens exactly one solution, then closes home and reveals once',async()=>{
  const s=setup();await s.screen.load();s.screen.show();assert.equal(s.root.open,true);
  let release;const gate=new Promise(r=>release=r);
  s.screen.onSelect=async(domain,solution)=>{s.calls.push(['select',domain,solution.id]);await gate;};
  const first=s.screen.choose('uam','design_analysis');
  assert.ok(s.cards.children.every(c=>c.disabled),'cards wait while one opens');
  assert.equal(await s.screen.choose('uam','learning_lab'),false,'a second choice is ignored');
  release();assert.equal(await first,true);
  assert.equal(s.root.open,false);assert.equal(s.root.dataset.phase,'closed');
  assert.deepEqual(s.calls,[['select','uam','design_analysis'],['after','uam','design_analysis']]);
  assert.deepEqual(s.cards.children.map(c=>c.disabled),[false,true]);
  assert.equal(await s.screen.choose('uam','unknown'),false);
});

test('a failed opening stays on home with the reason and can be retried',async()=>{
  const s=setup({onSelect:async()=>{throw new Error('renderer failed');}});
  await s.screen.load();s.screen.show();
  assert.equal(await s.screen.choose('uam','design_analysis'),false);
  assert.equal(s.root.open,true);assert.match(s.status.textContent,/renderer failed/);
  assert.equal(s.root.dataset.openError,'true','the reason stands above the list (shell.css)');
  assert.deepEqual(s.cards.children.map(c=>c.disabled),[false,true]);
  s.screen.setStatus();assert.equal(s.root.dataset.openError,undefined);
});

test('a solution in another domain asks to switch instead of entering in place',async()=>{
  const s=setup({activeDomain:()=>'uam'});await s.screen.load();s.screen.show();
  assert.equal(s.root.dataset.returning,'true');
  assert.equal(await s.screen.choose('satellite','satellite_observation'),false);
  assert.deepEqual(s.calls,[['switch','satellite','satellite_observation']]);
});

test('repeated Escape on home never hands the unentered map to the browser',async()=>{
  const {screen,root,events}=setup();
  await screen.load();screen.show();
  let requests=0;
  root.requestClose=()=>{
    requests++;
    const cancel=new Event('cancel',{cancelable:true});
    events.get('cancel')(cancel);
    if(!cancel.defaultPrevented)root.close();
  };
  const press=options=>{
    let prevented=false;
    events.get('keydown')({key:'Escape',currentTarget:root,stopPropagation(){},
      preventDefault(){prevented=true;},...options});
    // Once native cancel is not cancelable, only preventing keydown protects the dialog.
    assert.equal(prevented,true);
  };
  for(let i=0;i<5;i++)press();
  press({repeat:true});
  assert.equal(requests,5,'holding Escape must not step back through several screens');
  assert.equal(root.open,true);
  assert.deepEqual(root.dataset.phase,'ready');
});

test('Escape returns to the workspace only once a workspace exists',async()=>{
  const first=setup();await first.screen.load();first.screen.show();
  let prevented=false;first.events.get('cancel')({preventDefault(){prevented=true;}});
  assert.ok(prevented);assert.equal(first.root.open,true,'nothing to go back to before the first choice');
  const back=setup({activeDomain:()=>'uam'});await back.screen.load();back.screen.show();
  back.events.get('cancel')({preventDefault(){}});
  assert.equal(back.root.dataset.phase,'leaving','home fades away from the work instead of vanishing');
  await new Promise(resolve=>setTimeout(resolve,0));assert.equal(back.root.open,false);
  let stopped=false;first.events.get('keydown')({key:'ArrowLeft',stopPropagation(){stopped=true;}});
  assert.ok(stopped,'keys on home never reach the map shortcuts behind it');
  first.screen.destroy();assert.equal(first.events.has('keydown'),false);assert.equal(first.events.has('cancel'),false);
});

test('a catalogue that cannot be read is said, with a retry that asks again',async()=>{
  let attempts=0;
  const s=setup({loadCatalog:async()=>{attempts++;if(attempts===1)throw new Error('HTTP 503');return catalog;}});
  assert.equal(await s.screen.load(),null);
  assert.match(s.status.textContent,/솔루션 목록 수신 실패 \(HTTP 503\)/);
  const retry=s.cards.children[0];assert.equal(retry.textContent,'다시 시도');
  retry.onclick();await new Promise(r=>setTimeout(r,0));
  assert.equal(attempts,2);assert.equal(s.cards.children.length,2);
});

test('the theme button switches the page theme and says which way it goes',async()=>{
  const s=setup();await s.screen.load();
  assert.equal(s.theme.getAttribute('aria-label'),'밝은 화면으로');
  s.theme.onclick();
  assert.equal(s.document.documentElement.dataset.theme,'light');
  assert.equal(s.theme.getAttribute('aria-pressed'),'true');assert.equal(s.theme.getAttribute('aria-label'),'어두운 화면으로');
});

test('the keyboard moves between available cards only, leaving other controls and browser shortcuts alone',async()=>{
  const extra={...catalog.solutions[0],id:'extra'};
  const s=setup({loadCatalog:async()=>({...catalog,solutions:[...catalog.solutions,extra]})});
  await s.screen.load();s.screen.show();
  const [first,,last]=s.cards.children;
  let focused=null,prevented=0;
  for(const card of s.cards.children)card.focus=()=>{focused=card;};
  const key=(target,key,altKey=false)=>s.events.get('keydown')({target,key,altKey,stopPropagation(){},preventDefault(){prevented++;}});
  key(first,'ArrowRight');assert.equal(focused,last);
  key(last,'Home');assert.equal(focused,first);
  key(first,'End');assert.equal(focused,last);
  key(last,'ArrowUp');assert.equal(focused,first);
  key(first,'ArrowRight',true);key(s.theme,'End');key(first,'Tab');
  assert.equal(focused,first);assert.equal(prevented,4);
});

test('a retry requests a fresh catalogue once and resumes the route even if the language changes',async()=>{
  const attempts=[],resumed=[];
  let finish;
  const s=setup({loadCatalog:async retry=>{
    attempts.push(retry);
    if(!retry)throw Error('offline');
    return new Promise(resolve=>{finish=resolve;});
  },onCatalogRetry:()=>{resumed.push(s.screen.catalog);}});
  await s.screen.load();s.screen.show();
  assert.equal(s.root.dataset.catalogError,'true');
  const pending=s.cards.children[0].onclick();
  s.languages[1].onclick();
  assert.equal(s.cards.children[0].disabled,true);
  await s.cards.children[0].onclick();
  assert.deepEqual(attempts,[false,true]);
  finish(catalog);await pending;
  assert.equal(s.root.dataset.catalogError,undefined);
  assert.deepEqual(resumed,[catalog]);
});

test('a disposed home cannot open anything',async()=>{
  const s=setup();await s.screen.load();s.screen.destroy();
  assert.equal(await s.screen.choose('uam','design_analysis'),false);assert.equal(s.calls.length,0);
});

test('home markup offers Korean and English, with no domain picker or remembered bypass',()=>{
  const html=read('platform/web/index.html'),app=read('platform/web/app.js');
  assert.match(html,/<dialog id="home" class="adt-ambient" aria-labelledby="home-title" closedby="none">/);
  assert.doesNotMatch(html,/data-home-domain/);
  for(const lang of ['ko','en'])assert.ok(html.includes(`data-home-language="${lang}"`));
  assert.match(html,/data-home-cards/);assert.match(html,/data-home-status role="status"/);
  // The version on home is the server's (simulation_host/release.py), filled in by shell/server_notice.js: no number
  // is written into the page (server_version.test.mjs).
  assert.match(html,/<p class="home-foot">\s*<span>AERODT \/ KADA<\/span>\s*<button[^>]+id="home-updates"[^>]*>[\s\S]*?<span data-server-version><\/span>/,'the version is on home');
  assert.match(app,/home\.destroy\(\)/);
  // Only the address chooses for the user; nothing stored in the browser does.
  const shell=read('platform/web/shell/home_screen.js')+read('platform/web/shell/route.js')+read('platform/web/shell/stage_rail.js');
  assert.doesNotMatch(shell,/localStorage|sessionStorage|setInterval/);
  assert.doesNotMatch(app,/aerodt\.solution|aerodt\.domain/);
});

test('UAM camera arrival starts after home closes and its cover is removed',()=>{
  const app=read('platform/web/app.js');
  assert.match(app,/const revealWorkspace=domain=>\{\s*if\(entered\)return;entered=true;[\s\S]*?if\(domain==='uam'\)\{hideDomainReveal\(\);uamEntry\?\.reveal\(\);\}/);
  assert.match(app,/onAfterClose:revealWorkspace/);
  assert.match(app,/onSelect:async\(domain,solution\)=>\{if\(activeDomain!==domain\)await activateDomain\(domain\);applySolution\(solution\);\}/);
});

test('a solution that starts with modes shows its mode cards instead of opening a workspace',async()=>{
  const opssim={id:'opssim',domain:'uam',label:'OpsSim',line:'설계하고 분석합니다',icon:'chart',state:'ready',entry:'modes',stages:[{id:'modes',items:[
    {id:'vertiport',label:'버티포트',line:'배치를 그립니다',icon:'vertiport',opens:'vertiport',state:'ready'},
    {id:'routes',label:'운항 항로',line:'항로를 잇습니다',icon:'taxiway',opens:'routes',state:'locked'}]}]};
  const modes=[];
  const s=setup({loadCatalog:async()=>({...catalog,solutions:[opssim,...catalog.solutions]}),onMode:(solution,item)=>modes.push([solution.id,item.id])});
  await s.screen.load();s.screen.show();
  assert.equal(await s.screen.choose('uam','opssim'),false,'no workspace is opened');
  assert.deepEqual(s.calls,[],'the domain is not activated and nothing is revealed');
  assert.equal(s.root.open,true);assert.equal(s.root.dataset.level,'modes');
  const cards=s.cards.children;
  assert.deepEqual(cards.map(c=>[c.dataset.mode,c.dataset.state,c.disabled]),[['vertiport','ready',false],['routes','locked',true]]);
  assert.match(cards[1].getAttribute('aria-label'),/운항 항로\. 항로를 잇습니다\. 잠김/);
  assert.equal(cards[1].onclick,undefined,'a mode that is not built has no action');
  // Escape steps back to the solutions rather than leaving home.
  s.events.get('cancel')({preventDefault(){}});
  assert.equal(s.root.dataset.level,'solutions');assert.equal(s.cards.children[0].dataset.solution,'opssim');
  s.cards.children[0].onclick();await new Promise(r=>setTimeout(r,0));
  assert.equal(s.root.dataset.level,'modes');
  s.cards.children[0].onclick();
  assert.deepEqual(modes,[['opssim','vertiport']]);assert.equal(s.root.open,false,'home steps aside for the mode');
  // Coming back from the mode shows the same mode cards.
  s.screen.showModes(opssim);s.screen.show();
  assert.equal(s.root.open,true);assert.equal(s.cards.children.length,2);
});

test('returning restores the exact shortcut and old solution links now land on tasks',()=>{
  const {screen}=setup();
  const item={id:'ops',opens:'operations',state:'ready'},solution={domain:'uam',id:'ops_twin',state:'ready',entry:'modes',stages:[{items:[item]}]};
  screen.catalog={solutions:[solution]};screen.domain='uam';
  const directory=screen.directory={lastKey:'uam/ops_twin/ops/multi',reset(research=false){this.research=research;this.lastKey=null;},render:()=>true};
  screen.show=()=>{};
  screen.showTasks('uam','ops',solution);
  assert.equal(directory.lastKey,'uam/ops_twin/ops/multi');
  screen.switchPicker=()=>{};
  screen.showModes(solution);
  assert.equal(directory.research,false);
  assert.equal(screen.modesOf,null);
  screen.showTasks('uam','ops',solution);
  assert.equal(directory.lastKey,'uam/ops_twin/ops/multi','the day, where the map says no window');
  screen.showTasks('satellite','ops',solution);
  assert.equal(directory.lastKey,null);
});
