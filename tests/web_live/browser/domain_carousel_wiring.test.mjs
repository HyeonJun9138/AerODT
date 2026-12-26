import {browserResourceFile} from './web_resource_paths.mjs';
// How the ring of domains and home's moves are wired into the page. These lines live in files
// shared with other work in progress, so this test stays with them rather than with the ring itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {ARRIVAL_FRESH_MS,ARRIVAL_KEY,arrivalStage,rememberArrival} from '../../../platform/web/shell/home_transitions.js';

const read=name=>readFileSync(browserResourceFile('/static/'+name),'utf8');
const app=read('app.js'),home=read('shell/home_screen.js'),html=read('index.html');
const satellite={domain:'satellite',label:'위성',art:'http://127.0.0.1:8766/static/shell/branding/domains/satellite.webp',tone:'#6a62d8'};

test('the first screen is the ring of domains, and an address still goes where it says',()=>{
  assert.match(app,/import \{DomainCarousel,domainState,loadDomainStyle\} from '\.\/shell\/domain_carousel\.js';/);
  assert.match(app,/const domains=new DomainCarousel\(\{root:\$\('home'\),document,catalog:\(\)=>home\.catalog,language:\(\)=>home\.language,current:\(\)=>home\.domain,/);
  // No address: the domains. A domain's address: its solutions. A solution's: as before.
  assert.match(app,/const named=!wanted&&route\.domain&&route\.domain!=='aam'&&catalog&&domainState\(catalog,route\.domain\)==='ready'\?route\.domain:null;/);
  assert.match(app,/hideDomainReveal\(\);home\.show\(\);\s+if\(lab\)goList\('flight_lab'\);\s+else if\(!wanted&&!named\)domains\.show\(route\.domain==='aam'\?\{domain:'aam'\}:undefined\);/);
  // The card a solution's address lists it under (ADR 20261203_home_domains).
  assert.match(app,/const part=partOf\(wanted,mode\);\s+if\(wanted\)home\.domain=part;/);
  // The stylesheets are waited for before the first card is seen.
  assert.match(app,/const domainStyle=Promise\.all\(\[domains\.prepare\(\),homeTransitions\.prepare\(\)\]\);/);assert.match(app,/await domainStyle;/);
  assert.match(app,/window\.addEventListener\('pagehide',\(\)=>domains\.destroy\(\),\{once:true\}\);/);
  assert.match(app,/window\.addEventListener\('pagehide',\(\)=>homeTransitions\.destroy\(\),\{once:true\}\);/);
});

test('entering a domain only lists its solutions; changing domain over an open workspace asks on the page first',()=>{
  const enter=app.slice(app.indexOf('onEnter:domain=>{'),app.indexOf("window.addEventListener('pagehide',()=>domains.destroy()"));
  assert.match(enter,/home\.domain=domain;domains\.hide\(\);home\.setStatus\(\);home\.render\(\);/);
  assert.match(enter,/writeRoute\(\{view:'home',domain\}\);\s*home\.focusChoice\(\);/);
  assert.doesNotMatch(enter,/activateDomain|fetch\(|localStorage|window\.confirm|location\.reload/,'no domain is started, nothing is remembered, nothing reloads');
  // The question is the ring's own, on the page; the reload comes only after its yes.
  assert.match(app,/const openField=\(\)=>entered\?activeDomain:studioShell\.isOpen\?partOf\(studioShell\.solution,studioShell\.item\):null;/);
  // The parts of AAM are one field: nobody is asked between them.
  assert.match(app,/confirmSwitch:domain=>openField\(\)&&!sameField\(openField\(\),domain\)[^;]*서버 공유 시뮬레이션은 유지'\s+:null,/);
  const change=app.slice(app.indexOf('onSwitch:domain=>{'),app.indexOf('onEnter:domain=>{'));
  assert.match(change,/:\{view:'home',domain\};/);
  assert.match(change,/history\.replaceState\(null,'',formatRoute\(page\)\);/);
  assert.match(change,/location\.reload\(\);/);
  assert.match(app,/atSolutions:\(\)=>!home\.modesOf,canLeaveSolutions:\(\)=>!home\.canReturn\(\),/);
  assert.match(app,/:\{view:'home',domain:home\.domain\}\);/,'leaving a solution\'s modes keeps the domain in the address');
});

test('a page opened for a change of domain arrives on the card it left on, not on the loading screen',()=>{
  assert.match(app,/import \{HomeTransitions\} from '\.\/shell\/home_transitions\.js';/);
  assert.match(app,/const homeTransitions=new HomeTransitions\(\{document\}\);/);
  // Nothing on the arrival is left to be read: home comes as soon as the line is full.
  assert.match(app,/\{reducedMotion,holdMs:homeTransitions\.arriving\?0:undefined,until:domainStyle,onLeave:\(\)=>void openStart\(\)\}\);/);
  assert.match(app,/await homeTransitions\.arrive\(\(\)=>\{hideDomainReveal\(\);home\.show\(\);/);
  // The first script that draws it comes straight after the loading screen and before any module.
  const loading=html.indexOf('</section>',html.indexOf('id="loading"')),arrival=html.indexOf('<script id="domain-arrival">');
  assert.ok(loading>0&&arrival>loading&&arrival<html.indexOf('<script type="module"'));
  assert.match(html.slice(arrival,html.indexOf('</script>',arrival)),/sessionStorage\.getItem\('aerodt\.home\.arrival\.v1'\)[\s\S]*age<30000/);
});

test('the start waits for the stylesheets home is drawn with, and has asked for them from the first',()=>{
  // They were asked for as the last thing of the start and waited for under the fade: the map stood bare until they came.
  assert.match(app,/loadingScreen\.finish\([\s\S]{0,260}?until:domainStyle/);
  const asked=app.indexOf('\nloadDomainStyle(document);homeTransitions.prepare();\n');
  assert.ok(asked>0&&asked<app.indexOf('const domainStyle='),'as the page\'s modules start, not when the map has loaded');
  // Nothing the browser would fetch twice or hold back the first paint for.
  assert.doesNotMatch(html.slice(0,html.indexOf('</head>')),/domain_carousel\.css|home_transitions\.css/);
});

test('home fades away from the work it was opened over instead of vanishing',()=>{
  assert.match(app,/\$\('home'\)\.querySelector\('\[data-home-close\]'\)\.onclick=\(\)=>\{if\(home\.canReturn\(\)\)void home\.dismiss\(\);\};/);
  assert.match(app,/canReturn:\(\)=>studioShell\.isOpen\|\|entered&&!\(mapContext\?\.item\?\.opens==='operations_flight'&&!planPanel\.displayedPlan\)/,'a studio can also be returned to before a map is active, a flight on the map while there is one');
  assert.match(home,/async dismiss\(\)\{[\s\S]*?if\(!await this\.leave\(\)\|\|this\.disposed\)return false;\s*this\.close\(\);this\.onDismiss\(\);return true;/);
  assert.match(home,/else if\(this\.canReturn\(\)\)void this\.dismiss\(\);/);
  assert.match(home,/this\.root\.dataset\.homeDomain=this\.domain\?\?'uam';/,'the domain header shows the domain listed');
});

test('the address says the page in front: a list over an open page has its own, and the page has its back when the list goes',()=>{
  // Opened from 설계 the list of 비행 시뮬레이션 kept the address of 설계, and a reload led back there.
  assert.doesNotMatch(app,/canReturn\(\)\)writeRoute/,'no list leaves the address of the page under it');
  const between=(from,to)=>app.slice(app.indexOf(from),app.indexOf(to,app.indexOf(from)));
  const written=[],page=(id,item,panel)=>({solution:{domain:'uam',id},item:{id:item},panel});
  const run=(studioShell,mapContext,home)=>new Function('writeRoute','studioShell','mapContext','home','domains',
    between('const listAddress=','const goList=')+between('const goList=','const goAbove=')+';return {goList,addressBelow};')(
    route=>written.push(route),studioShell,mapContext,home,{hide(){}});
  const home={domain:'uam',showTasks(domain){this.domain=domain;}};
  const design=page('flight_design','check');
  let way=run({isOpen:true,...design,visit:{returnTo:null,panel:null}},null,home);
  way.goList('drone');way.addressBelow();
  assert.deepEqual(written,[{view:'home',domain:'drone'},{view:'workspace',domain:'uam',solution:'flight_design',item:'check',panel:null}]);
  // 연구실 stands at the address of the cards; the map's own window comes back with its panel.
  written.length=0;way=run({isOpen:false},page('design_analysis','operations','multi'),home);
  way.goList('flight_lab');way.addressBelow();
  assert.deepEqual(written,[{view:'home',domain:'aam'},{view:'workspace',domain:'uam',solution:'design_analysis',item:'operations',panel:'multi'}]);
  written.length=0;run({isOpen:false},null,home).addressBelow();assert.deepEqual(written,[]);
  assert.match(app,/onDismiss:\(\)=>addressBelow\(\),/);
});

test('the home screen lists the solutions of the domain it was given',()=>{
  assert.match(home,/const solutions=solutionsFor\(this\.catalog,this\.domain\?\?'uam'\);/);
});

// The page's first script, run as the browser runs it, before anything else is painted.
function firstPaint(stored,{now=50_000,studio='',language='ko',hash='',design=false}={}){
  const html=read('index.html');
  const code=html.match(/<script id="domain-arrival">([\s\S]*?)<\/script>/)[1];
  const store=new Map(stored===undefined?[]:[[ARRIVAL_KEY,stored]]);
  const placed=[];
  const loading={parentNode:{insertBefore:(node,next)=>placed.push({node,next})},nextSibling:'next to the loading screen'};
  const document={documentElement:new FakeElement('html'),getElementById:id=>id==='loading'?loading:null,
    createElement:tag=>{const node=new FakeElement(tag);node.appendChild=child=>node.append(child);return node;}};
  const sessionStorage={getItem:key=>store.has(key)?store.get(key):null,removeItem:key=>store.delete(key)};
  document.documentElement.dataset.startStudio=studio;
  if(design)document.documentElement.dataset.designRoom='true';
  const localStorage={getItem:key=>key==='aerodt.home.language.v1'?language:null};
  vm.runInNewContext(code,{document,sessionStorage,localStorage,location:{hash},Date:{now:()=>now},JSON,String});
  return {stage:placed[0]?.node??null,next:placed[0]?.next,left:store.has(ARRIVAL_KEY),placed:placed.length};
}

test('Aircraft Design keeps its drawing and entry time across a reload',()=>{
  const options={studio:'flight_lab',design:true};
  for(const stored of [undefined,JSON.stringify({at:49000,domain:'flight_design',label:'설계',
    art:'/static/domains/flight_lab/plan.svg',tone:'#1878bb'})]){
    const {stage,placed}=firstPaint(stored,options);
    assert.equal(placed,1);
    assert.equal(stage.getAttribute('data-domain'),'flight_design');
    assert.equal(stage.getAttribute('data-arrival-at'),stored?'49000':'50000');
    assert.equal(stage.children[0].src,stored?'/static/domains/flight_lab/plan.svg':'/solutions/aam/aircraft_design/ui/plan.svg');
    assert.equal(stage.children[1].textContent,'설계');
  }
});

test('Cinema has one initial cover on card and direct viewer routes',()=>{
  for(const hash of ['#/cinema','#/library/cinema','#/library/cinema/viewer']){
    const {stage,placed}=firstPaint(undefined,{hash});
    assert.equal(placed,1);
    assert.equal(stage.getAttribute('data-domain'),'cinema');
    assert.equal(stage.children[0].src,'/static/shell/branding/domains/cinema.webp');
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
  assert.equal(drawn.stage.children[0].src,'/static/shell/branding/domains/satellite.webp');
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
    assert.equal(stage.children[0].src,'/solutions/aam/aircraft_analysis/ui/kp2_flow.png');
    assert.equal(stage.children[1].textContent,language==='ko'?'가상 풍동':'Virtual wind tunnel');
  }
  assert.equal(firstPaint(undefined,{studio:'comm'}).placed,0);
});

