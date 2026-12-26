import {browserResourceFile} from './web_resource_paths.mjs';
// Home's first choice: the ring of domain cards, what each card may open, how it asks before a
// change of domain, and the moves it makes between the ring and the solutions.
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {DOMAIN_CARDS,SOLUTION_CARDS,DomainCarousel,domainArt,domainState,domainWords,loadDomainStyle,slotOf} from '../../../platform/web/shell/domain_carousel.js';
import {ARRIVAL_KEY} from '../../../platform/web/shell/home_transitions.js';
import {DOMAINS} from '../../../platform/web/domains/domain_catalog.js';
import {parseRoute,requiresSharedGlobe} from '../../../platform/web/shell/route.js';

test('bookmarks for removed solutions can reach the picker without terrain credentials',()=>{
  for(const hash of ['#/mumt/mission_sim','#/mumt/air_teaming','#/library/mumt/viewer','#/retired']){
    assert.equal(requiresSharedGlobe(parseRoute(hash)),false,hash);
  }
});

const web=name=>browserResourceFile('/static/'+name);
const read=name=>readFileSync(web(name),'utf8');
const css=read('shell/domain_carousel.css'),source=read('shell/domain_carousel.js');

const catalog={solutions:[
  {domain:'uam',id:'design_analysis',state:'ready',entry:'modes'},
  {domain:'uam',id:'learning_lab',state:'planned',entry:'planned'},
  {domain:'satellite',id:'satellite_observation',state:'needs_link',entry:'workspace'},
  {domain:'library',home_domain:'cinema',id:'cinema',state:'ready',entry:'planned'},
  // Drone's Library runs in the library domain and is listed under the Drone card (ADR 20261203_home_domains).
  {domain:'library',home_domain:'drone',id:'drone',state:'ready',entry:'studio'},
]};

function home({top=true}={}){
  const root=new FakeElement('dialog'),main=new FakeElement('div'),picker=new FakeElement('div'),heading=new FakeElement('div'),title=new FakeElement('h2');
  const cards=new FakeElement('div'),bar=new FakeElement('div'),logo=new FakeElement('img'),spacer=new FakeElement('span');
  main.className='home-main';picker.className='home-picker';heading.className='home-heading';title.className='home-title';cards.className='home-cards';
  bar.className='home-top';logo.className='home-logo home-logo--dark';spacer.className='home-top__spacer';bar.append(logo,spacer);
  for(let index=0;index<3;index++)cards.append(new FakeElement('button'));
  heading.append(title);picker.append(heading,cards);main.append(picker);
  if(top)root.append(bar);
  root.append(main);
  const listeners={};
  root.addEventListener=(type,fn,capture)=>{(listeners[type]??=[]).push({fn,capture:Boolean(capture)});};
  root.removeEventListener=(type,fn)=>{listeners[type]=(listeners[type]??[]).filter(entry=>entry.fn!==fn);};
  return {root,main,picker,heading,title,cards,listeners,bar,logo,spacer};
}
// Moves are recorded and run at once; timers are held until asked for.
function ring(options={}){
  const page=home({top:options.top??true}),entered=[],moves=[],timers=[],switched=[],stored=new Map();let shown=0;
  const transition=(document,kind,update)=>{moves.push(kind);update();return {finished:Promise.resolve(true)};};
  const carousel=new DomainCarousel({root:page.root,document:fakeDocument,catalog:()=>options.catalog===undefined?catalog:options.catalog,
    language:()=>options.language??'ko',onEnter:id=>entered.push(id),onShow:()=>{shown++;},style:async()=>{},transition,
    onSwitch:id=>switched.push(id),storage:{setItem:(key,value)=>stored.set(key,value),getItem:key=>stored.get(key)},
    setTimer:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;},clearTimer:timer=>{const at=timers.indexOf(timer);if(at>=0)timers.splice(at,1);},
    ...options.hooks});
  return {...page,carousel,entered,moves,timers,switched,stored,shows:()=>shown,card:id=>carousel.nodes.get(id)};
}

test('AAM uses the shared back control and restores one level by button or Escape',()=>{
  const routes=[],focused=[];
  const choices={solutions:[...catalog.solutions,{domain:'uam',home_domain:'flight_design',id:'flight_design',state:'ready'}]};
  const {carousel,root,card,bar,logo,spacer}=ring({catalog:choices,hooks:{cards:SOLUTION_CARDS,onShow:id=>routes.push(id)}});
  root.open=true;
  carousel.show();
  assert.deepEqual(bar.children,[logo,carousel.back,spacer]);
  carousel.title.focus=()=>focused.push('heading');
  for(const [key,node] of carousel.choices)node.focus=()=>focused.push(key);
  root.scrollTop=77;
  card('aam').onclick({detail:1});
  assert.equal(carousel.stage.dataset.aam,'true');
  assert.equal(carousel.title.textContent,'AAM');
  assert.equal(root.scrollTop,0);
  assert.equal(focused.at(-1),'heading');
  carousel.keys({target:carousel.title,key:'ArrowRight',preventDefault(){}});
  assert.equal(focused.at(-1),'flight_design');
  carousel.keys({target:carousel.choices.get('flight_design'),key:'ArrowRight',preventDefault(){}});
  assert.equal(focused.at(-1),'drone');
  carousel.back.onclick();
  assert.equal(carousel.stage.dataset.aam,undefined);
  card('aam').onclick({detail:0});
  assert.equal(focused.at(-1),'flight_design');
  let consumed=false;
  carousel.cancel({preventDefault(){consumed=true;}});
  assert.ok(consumed);
  assert.deepEqual(routes,[undefined,'aam',undefined,'aam',undefined]);
  carousel.show({domain:'drone'});
  assert.equal(routes.at(-1),'aam');
  assert.equal(focused.at(-1),'drone');
  assert.equal(carousel.backLabel.textContent,'솔루션 선택');
  assert.match(css,/#home \.home-top \.domain-back\{min-height:40px/);
  assert.match(css,/@media\(pointer:coarse\)\{\s*#home \.home-top \.domain-back\{min-height:44px/);
});

test('설계 expands the same drawing and opens in the page, once and without a reload',async()=>{
  let arrival;
  const {root,carousel,stored,switched,moves,entered}=ring({hooks:{cards:SOLUTION_CARDS,prepareDomain:(id,stage)=>{
    arrival=[id,stage.dataset.domain,stage.children[0].src,stage.children[1].textContent];
  }}});
  root.open=true;
  carousel.show({domain:'flight_design'});
  const card=carousel.subcards.find(c=>c.id==='flight_design');
  const first=carousel.enter(card);
  assert.equal(await carousel.enter(card),false);
  assert.equal(await first,true);
  assert.deepEqual(moves,['departing','arriving']);
  assert.deepEqual(switched,[],'nothing reloads');
  assert.equal(stored.get(ARRIVAL_KEY),undefined);
  assert.deepEqual(entered,['flight_design']);
  assert.deepEqual(arrival,['flight_design','flight_design',domainArt('flight_design'),'설계']);
});

test('the three cards of AAM and 연구실, which is a button beside them',()=>{
  for(const language of ['ko','en']){
    let asked=0;
    const {root,carousel,card,entered}=ring({language,hooks:{cards:SOLUTION_CARDS,onResearch:()=>{asked++;}}});
    root.open=true;carousel.show();card('aam').onclick({detail:1});
    const names=language==='ko'?['설계','비행 시뮬레이션','운용']:['Design','Flight simulation','Operations'];
    assert.deepEqual([...carousel.choices.keys()],['flight_design','drone','uam']);
    [...carousel.choices.values()].forEach((button,at)=>assert.ok(button.textContent.includes(names[at]),names[at]));
    assert.equal(carousel.lab.textContent,language==='ko'?'연구실':'Research Lab');
    assert.ok(![...carousel.choices.values()].includes(carousel.lab));
    carousel.lab.onclick();
    assert.equal(asked,1);assert.deepEqual(entered,[],'the number is asked first');
  }
});

test('the KP-2 sequence keeps the flight artwork and route without a legacy heading',async()=>{
  let arrival;
  const {carousel,root,card,entered}=ring({hooks:{cards:SOLUTION_CARDS,prepareDomain:(id,stage)=>{
    arrival=[id,stage.dataset.domain,stage.children[0].src];
  }}});
  root.open=true;
  carousel.show();
  card('aam').onclick({detail:1});
  const pictures=[...carousel.choices.values()].map(button=>button.children[0].children[0].src);
  assert.deepEqual(pictures,['flight_design','uam','uam'].map(domainArt));
  assert.ok(read('domains/flight_lab/plan.svg').includes('KP-2A'));
  for(const stem of ['pilot_attitude','flight_skyline']){
    assert.ok(css.includes('branding/domains/'+stem+'.svg'));
    assert.ok(existsSync(web('shell/branding/domains/'+stem+'.svg')));
  }
  const training=carousel.subcards.find(c=>c.id==='drone');
  assert.doesNotMatch([training.label.ko,training.label.en,training.line.ko,training.line.en,
    carousel.heroNames.get('drone').textContent].join(' '),/Drone|연습실/i);
  await carousel.enter(training);
  assert.deepEqual(arrival,['drone','drone',domainArt('uam')]);
  assert.deepEqual(entered,['drone']);
  assert.notEqual(domainArt('drone'),pictures[1]);
});

test('the three operating domains and Cinema have distinct pictures and tones',()=>{
  // The product lines (2026-12-03): AAM and Drone keep the ids their solutions run under; each Library is a solution.
  assert.deepEqual(DOMAIN_CARDS.map(card=>card.id),['uam','drone','satellite','cinema']);
  assert.deepEqual(DOMAIN_CARDS.map(card=>card.label.ko),['운용','비행 시뮬레이션','Satellite','Cinema']);
  for(const card of DOMAIN_CARDS){
    assert.ok(existsSync(web(`shell/branding/domains/${card.id}.webp`)),`${card.id} has a picture`);
    assert.ok(card.line.ko&&card.line.en&&card.label.en);
    assert.match(card.tone,/^#[0-9a-f]{6}$/);
    assert.match(domainArt(card.id),new RegExp(`/shell/branding/domains/${card.id}\\.webp$`));
  }
  assert.deepEqual(DOMAIN_CARDS.filter(card=>card.beside).map(card=>card.id),[]);
  assert.equal(DOMAINS.uam.label,'AAM');assert.equal(DOMAINS.drone.label,'Flight simulation');
  assert.deepEqual(Object.keys(DOMAINS).sort(),['drone','satellite','uam']);
  assert.deepEqual(DOMAINS.drone.kinds,[]);
});

test('a card opens when the catalogue has something of that domain to open',()=>{
  assert.equal(domainState(catalog,'uam'),'ready');
  assert.equal(domainState(catalog,'satellite'),'ready','a solution that still needs its link can be opened');
  assert.equal(domainState(catalog,'cinema'),'planned','a solution that is only planned opens nothing');
  assert.equal(domainState({solutions:[{domain:'uam',state:'planned',entry:'workspace'},{domain:'uam',state:'not_installed'}]},'uam'),'planned');
  assert.equal(domainState(null,'uam'),'planned','with no catalogue nothing is offered as ready');
  // A card counts the solutions listed under it, not the domain they run in.
  assert.equal(domainState(catalog,'drone'),'ready');
  assert.equal(domainState(catalog,'library'),'planned','a Library is its card\'s, not a card of its own');
});

test('each card has its place on the ring: in front, or to one side',()=>{
  assert.deepEqual([0,1,2].map(index=>slotOf(index,0,3)),['front','right','left']);
  assert.deepEqual([0,1,2].map(index=>slotOf(index,1,3)),['left','front','right']);
  assert.deepEqual([0,1,2].map(index=>slotOf(index,2,3)),['right','left','front']);
  assert.deepEqual([0,1,2,3].map(index=>slotOf(index,0,4)),['front','right','back','left']);
  assert.deepEqual([0,1,2,3,4].map(index=>slotOf(index,0,5)),['front','right','back','back','left'],'only the neighbours stand at the sides: one card a side name');
});

test('constructing builds nothing and asks for nothing; showing puts the ring in the home dialog',()=>{
  let styled=0;
  const {carousel,root,main,heading,title,listeners,shows,card,bar,logo,spacer}=ring({hooks:{style:async()=>{styled++;}}});
  assert.equal(main.children.length,1);assert.equal(styled,0);assert.deepEqual(listeners,{});
  carousel.prepare();assert.equal(styled,1);
  assert.equal('picking' in root.dataset,false,'prepared, the ring is built but not shown');
  assert.deepEqual(heading.children,[carousel.hero,title],'the domain header is there for a page opened by its address');
  // The way back is a key hint beside the logo, as on a selection screen.
  assert.deepEqual(bar.children,[logo,carousel.back,spacer]);
  assert.deepEqual(carousel.back.children.map(node=>node.className),['domain-back__key','domain-back__arrow','domain-back__label']);
  assert.equal(carousel.back.children[0].textContent,'Esc');assert.equal(carousel.back.children[0].getAttribute('aria-hidden'),'true');
  assert.equal(carousel.back.getAttribute('aria-label'),'솔루션 선택으로 돌아가기');
  carousel.show();
  assert.equal(root.dataset.picking,'domain');assert.equal(shows(),1);
  assert.deepEqual(main.children.map(node=>node.className),['domain-stage','home-picker'],'ahead of the list of solutions');
  assert.equal(carousel.title.textContent,'솔루션 선택');
  assert.equal(carousel.ring.children.length,4);
  assert.equal(carousel.ring.style['--domain-count'],'4');
  assert.equal(card('satellite').style['--tone'],'#6a62d8','each card carries its own tone');
  carousel.show();
  assert.equal(main.children.length,2,'built once');
  carousel.hide();
  assert.equal('picking' in root.dataset,false);
});

test('without a top bar the way back heads the list of solutions',()=>{
  const {carousel,heading,title}=ring({top:false});
  carousel.prepare();
  assert.deepEqual(heading.children,[carousel.back,carousel.hero,title]);
});

test('the ring\'s stylesheet is asked for once, however early the start asks and whoever asks again',async()=>{
  const links=[],head={querySelector:selector=>selector==='link[data-domain-carousel-style]'?links[0]??null:null,append:link=>links.push(link)};
  const document={head,createElement:tag=>new FakeElement(tag)};
  const first=loadDomainStyle(document);
  assert.equal(links.length,1);assert.match(links[0].href,/\/shell\/domain_carousel\.css$/);assert.equal(links[0].rel,'stylesheet');
  assert.equal(loadDomainStyle(document),first,'the ring, built at the end of the start, waits for the same one');
  links[0].onerror();await first;
  assert.equal(links.length,1);
});

test('the domain header holds every domain, named in the home language, for the stylesheet to choose from',()=>{
  const state={language:'ko'};
  const {carousel}=ring({hooks:{language:()=>state.language}});
  carousel.prepare();
  const [pictures,names]=carousel.hero.children;
  assert.deepEqual(pictures.children.map(image=>image.dataset.domain),['uam','drone','satellite','cinema']);
  assert.deepEqual(pictures.children.map(image=>image.style['--tone']),DOMAIN_CARDS.map(card=>card.tone));
  assert.deepEqual(names.children.map(name=>name.textContent),['Advanced air mobility','Flight training','Space','Cinema']);
  state.language='en';carousel.relabel();
  assert.deepEqual(names.children.map(name=>name.textContent),['Advanced air mobility','Flight training','Space','Cinema']);
  // The hero must not inherit the positioning and surface of the modal confirmation.
  const rules=css.replace(/\/\*[\s\S]*?\*\//g,'');
  assert.match(rules,/\.domain-hero \[data-domain="cinema"\]\s*\{display:block\}/);
  assert.doesNotMatch(rules,/\.domain-hero [^{}]*,\s*\.domain-confirm\s*\{/);
  for(const card of DOMAIN_CARDS)assert.ok(css.includes(`#home[data-home-domain="${card.id}"] .domain-hero [data-domain="${card.id}"]`),card.id);
});

test('the visible domain names also reach the rear card, which cannot intercept the card in front',()=>{
  const {carousel,root,card}=ring();
  carousel.show();
  assert.deepEqual(carousel.dots.children.map(button=>button.textContent),DOMAIN_CARDS.map(item=>item.label.ko));
  assert.equal(root.getAttribute('aria-labelledby'),carousel.title.id);
  assert.equal(card('satellite').inert,true);
  assert.equal(card('uam').inert,false);
  carousel.dots.children[2].click();
  assert.equal(card('satellite').inert,false);
  assert.equal(card('uam').inert,true);
  carousel.hide();
  assert.equal(root.getAttribute('aria-labelledby'),'home-title');
});

test('only the card in front is current; pressing a side card turns the ring to it',()=>{
  const {carousel,card,entered}=ring();
  carousel.show();
  const slots=()=>DOMAIN_CARDS.map(item=>card(item.id).dataset.slot);
  assert.deepEqual(slots(),['front','right','back','left']);
  assert.equal(card('uam').getAttribute('aria-current'),'true');assert.equal(card('drone').getAttribute('aria-current'),null);
  assert.deepEqual(DOMAIN_CARDS.map(item=>card(item.id).tabIndex),[0,-1,-1,-1]);
  assert.equal(carousel.ring.style['--domain-turn'],'0');
  // The card on the right comes to the front: the ring turns on by one.
  assert.equal(carousel.press(1),false);
  assert.deepEqual(slots(),['left','front','right','back']);assert.equal(carousel.ring.style['--domain-turn'],'1');
  assert.deepEqual(entered,[],'coming to the front opens nothing');
  // The one on the left comes by the short way, backwards.
  carousel.press(0);
  assert.equal(carousel.turn,0);
  carousel.arrows.previous.click();
  assert.deepEqual(slots(),['right','back','left','front']);assert.equal(carousel.turn,-1,'the ring keeps turning the same way, it does not rewind');
  carousel.arrows.next.click();carousel.arrows.next.click();
  assert.equal(carousel.turn,1);assert.equal(carousel.front.card.id,'drone');
  carousel.dots.children[3].click();
  assert.equal(carousel.front.card.id,'cinema');assert.equal(carousel.dots.children[3].getAttribute('aria-pressed'),'true');
});

test('the card in front carries itself into its domain, and only says so when it is not ready',()=>{
  const {carousel,card,entered,moves,root,cards,timers}=ring();
  carousel.show();
  assert.equal(card('uam').parts.action.textContent,'시작');
  assert.equal(card('uam').getAttribute('aria-keyshortcuts'),'ArrowLeft ArrowRight Enter');
  assert.equal(card('uam').dataset.state,'ready');assert.equal(card('uam').parts.state.textContent,'사용 가능');
  assert.equal(card('uam').getAttribute('aria-disabled'),null);
  assert.equal(carousel.press(0),true);
  assert.deepEqual(entered,['uam']);assert.deepEqual(moves,['entering']);
  // The solutions it opens into rise one after another.
  assert.equal(root.dataset.arrival,'domain');
  assert.deepEqual(cards.children.map(item=>item.style['--rise']),['0','1','2']);
  timers.filter(timer=>timer.ms===1500).forEach(timer=>timer.fn());
  assert.equal(root.dataset.arrival,undefined);
  carousel.turnTo(3);
  assert.equal(card('cinema').dataset.state,'planned');assert.equal(card('cinema').parts.state.textContent,'준비 중');
  assert.equal(card('cinema').getAttribute('aria-disabled'),'true');
  assert.match(card('cinema').getAttribute('aria-label'),/^Cinema\. 3D 모델 촬영 및 비행 영상 제작\. 준비 중$/);
  assert.equal(carousel.press(3),false);
  assert.deepEqual(entered,['uam'],'a card that is not ready opens nothing');
  // At the side it is not marked disabled: it can still be brought to the front.
  carousel.turnTo(0);
  assert.equal(card('cinema').getAttribute('aria-disabled'),null);
  // With no catalogue at all nothing opens.
  const bare=ring({catalog:null});bare.carousel.show();
  assert.equal(bare.carousel.press(0),false);assert.deepEqual(bare.entered,[]);
});

test('shown afresh the cards gather into their ring; carried back by a card they do not gather twice',()=>{
  const {carousel,root,timers,moves}=ring({hooks:{current:()=>'satellite'}});
  carousel.show();
  assert.equal(root.dataset.ringArrival,'true');
  const gather=timers.find(timer=>timer.ms===1200);gather.fn();
  assert.equal(root.dataset.ringArrival,undefined);
  carousel.hide();
  root.open=true;   // now the list of solutions is on screen
  carousel.goBack();
  assert.deepEqual(moves,['leaving'],'from the solutions the card carries itself back');
  assert.equal(root.dataset.picking,'domain');assert.equal(root.dataset.ringArrival,undefined);
  assert.equal(carousel.front.card.id,'satellite','to the domain whose solutions were listed');
  assert.equal(carousel.stage.dataset.instant,'true','already turned to it: nothing turns on the way in');
  return Promise.resolve().then(()=>assert.equal(carousel.stage.dataset.instant,undefined));
});

test('entering a domain over another one\'s work asks on the page first, and the answer is kept short',()=>{
  const asked=[];
  const {carousel,entered,switched,moves,root,stored}=ring({hooks:{confirmSwitch:id=>{asked.push(id);return id==='satellite'?'열린 창이 닫힙니다.':null;}}});
  carousel.show();
  carousel.turnTo(2);
  assert.equal(carousel.press(2),false);
  assert.deepEqual(asked,['satellite']);assert.deepEqual(entered,[]);
  assert.equal(carousel.question.hidden,false);assert.equal(carousel.stage.dataset.asking,'true');
  assert.equal(carousel.questionTitle.textContent,'Satellite 솔루션으로 바꿀까요?');
  assert.equal(carousel.questionLine.textContent,'열린 창이 닫힙니다.');
  assert.deepEqual([carousel.questionYes.textContent,carousel.questionNo.textContent],['바꾸기','취소']);
  // Turning the ring or saying no puts the question away and changes nothing.
  carousel.turnBy(1);
  assert.equal(carousel.question.hidden,true);assert.equal(carousel.asking,null);
  carousel.turnBy(-1);carousel.press(2);carousel.questionNo.click();
  assert.equal(carousel.question.hidden,true);assert.deepEqual(switched,[]);
  // A yes opens the card over the screen, leaves the arrival for the next page and asks for it.
  carousel.press(2);
  return carousel.depart(DOMAIN_CARDS[2]).then(done=>{
    assert.equal(done,true);
    assert.deepEqual(moves,['departing']);assert.deepEqual(switched,['satellite']);
    assert.equal(root.dataset.departing,'true');
    const stage=root.children.at(-1);
    assert.equal(stage.className,'domain-arrival');assert.equal(stage.dataset.domain,'satellite');
    assert.deepEqual(stage.children.map(node=>node.className),['domain-arrival__art','domain-arrival__name','domain-arrival__progress','domain-arrival__status']);
    const note=JSON.parse(stored.get(ARRIVAL_KEY));
    assert.deepEqual([note.domain,note.label,note.tone],['satellite','Satellite','#6a62d8']);
    assert.match(note.art,/^\/.*\/shell\/branding\/domains\/satellite\.webp$/);
    assert.equal(note.art.includes('://'),false,'only the path of the picture, never a whole address');
    assert.ok(Math.abs(note.at-Date.now())<5000);
    // On its way, nothing else is pressed or turned, and Escape does not close home under it.
    assert.equal(carousel.press(0),false);carousel.turnBy(1);assert.equal(carousel.front.card.id,'satellite');
    let held=0;carousel.cancel({preventDefault(){held++;},stopImmediatePropagation(){held++;}});
    assert.equal(held,2);
    return carousel.depart(DOMAIN_CARDS[0]).then(again=>assert.equal(again,false,'and it leaves once'));
  });
});

test('the arrow keys turn the ring, and it is shown from the domain it was entered by',()=>{
  const {carousel,card}=ring();
  carousel.show();
  let prevented=0;const key=name=>carousel.keys({key:name,preventDefault(){prevented++;}});
  key('ArrowRight');assert.equal(carousel.front.card.id,'drone');
  key('ArrowLeft');key('ArrowLeft');assert.equal(carousel.front.card.id,'cinema','left of the first card is the last one');
  key('Enter');assert.equal(prevented,3,'other keys are left to the card');
  carousel.hide();
  carousel.show({domain:'satellite'});
  assert.equal(card('satellite').dataset.slot,'front');
  carousel.show({domain:'nowhere'});
  assert.equal(card('satellite').dataset.slot,'front','an unknown domain leaves the ring as it is');
});

test('the words follow the home language',()=>{
  const state={language:'ko'};
  const {carousel,card}=ring({hooks:{language:()=>state.language}});
  carousel.show();
  assert.equal(carousel.backLabel.textContent,'솔루션 선택');
  state.language='en';carousel.relabel();
  assert.equal(carousel.backLabel.textContent,'Solutions');assert.equal(carousel.back.getAttribute('aria-label'),'Back to solutions');
  assert.equal(carousel.title.textContent,'Select a solution');
  assert.equal(card('satellite').parts.name.textContent,'Satellite');assert.equal(card('cinema').parts.state.textContent,'Coming soon');
  assert.equal(carousel.arrows.next.getAttribute('aria-label'),'Next solution');
  assert.equal(carousel.questionYes.textContent,'Switch');
  assert.deepEqual(Object.keys(domainWords.ko),Object.keys(domainWords.en));
  assert.equal(domainWords.en.switchTitle('Satellite'),'Switch to the Satellite solution?');
});

test('Escape closes a question first, then goes back up from the solutions; closing the dialog puts the ring away',()=>{
  const state={solutions:true,leave:true};
  const {carousel,root,listeners,card}=ring({hooks:{atSolutions:()=>state.solutions,canLeaveSolutions:()=>state.leave,current:()=>'satellite',
    confirmSwitch:()=>'열린 창이 닫힙니다.'}});
  carousel.show();
  assert.equal(listeners.cancel[0].capture,true,'ahead of the home screen, which must still see the event');
  let prevented=0,stopped=0;
  const escape=()=>listeners.cancel[0].fn({preventDefault(){prevented++;},stopImmediatePropagation(){stopped++;}});
  carousel.press(0);assert.equal(carousel.question.hidden,false);
  escape();
  assert.equal(carousel.question.hidden,true);assert.deepEqual([prevented,stopped],[1,1],'the question takes the key; home does not close');
  escape();assert.equal(prevented,1,'on the ring itself Escape is the home screen\'s');
  carousel.hide();
  state.solutions=false;escape();assert.equal(root.dataset.picking,undefined,'on a solution\'s modes it is the home screen\'s too');
  state.solutions=true;state.leave=false;escape();assert.equal(root.dataset.picking,undefined,'over an open workspace Escape returns to it');
  state.leave=true;escape();
  assert.equal(root.dataset.picking,'domain');assert.equal(prevented,2);
  assert.equal(card('satellite').dataset.slot,'front','shown from the domain whose solutions were listed');
  carousel.hide();carousel.turnTo(0);carousel.back.click();
  assert.equal(card('satellite').dataset.slot,'front','and so is the way back by its button');
  carousel.press(2);   // the satellite card is in front: it asks
  listeners.close[0].fn();
  assert.equal(root.dataset.picking,undefined);assert.equal(carousel.question.hidden,true,'and closing puts the question away');
  carousel.destroy();
  assert.deepEqual([listeners.cancel.length,listeners.close.length],[0,0]);
});

test('the stylesheet turns the ring with one number, greys what is not in front, and moves only when motion is wanted',()=>{
  assert.match(css,/@property --domain-turn\{syntax:'<number>';inherits:true;initial-value:0\}/);
  assert.match(css,/--a:calc\(\(var\(--i\) - var\(--domain-turn\)\)\*360deg\/var\(--domain-count,3\)\)/);
  assert.match(css,/\.domain-card\{[^}]*filter:grayscale\(1\)\}/);
  assert.match(css,/\.domain-card\[data-slot="front"\]\{filter:none;/);
  // Dimmed by a veil, never by its own opacity: a card passing behind must not show through one in front.
  assert.match(css,/\.domain-card::before\{[^}]*background:var\(--adt-color-bg\);opacity:\.5/);
  assert.match(css,/\.domain-card\[data-slot="front"\]::before\{opacity:0\}/);
  assert.doesNotMatch(css,/\.domain-card(\[[^\]]*\])*\{[^}]*[;{]opacity:/);
  assert.match(css,/#home\[data-picking="domain"\] \.home-picker\{display:none\}/);
  // The way back shows with the list of solutions only, and its key only while Escape does the same.
  assert.match(css,/\.domain-back\{display:none;/);
  // One way back for the whole of home (ADR 20261129): the same pill stands over the modes of a solution too.
  assert.match(css,/#home:is\(\[data-level="solutions"\],\[data-level="modes"\]\):not\(\[data-picking\]\) \.domain-back\{display:inline-flex\}/);
  assert.match(css,/#home\[data-returning="true"\] \.domain-back__key\{display:none\}/);
  assert.doesNotMatch(css,/\.domain-card\[data-domain="[a-z]+"\]\{--tone/,'the tone is the card\'s own, from one list');
  const motion=css.indexOf('@media(prefers-reduced-motion:no-preference){');
  assert.ok(motion>0);
  const still=css.slice(0,motion);
  assert.doesNotMatch(still,/transition:(?!none)/,'outside the motion query transitions are only switched off');
  assert.doesNotMatch(still,/animation:/);
  // Every class the page builds has its rule.
  const built=new Set([...source.matchAll(/'((?:adt-[a-z-]+ )*domain-[a-z_-]+(?: domain-[a-z_-]+)*)'/g)].flatMap(match=>match[1].split(' ')).filter(name=>name.startsWith('domain-')));
  assert.ok(built.size>=12);
  const ids=new Set([...source.matchAll(/\.id='([a-z-]+)'/g)].map(match=>match[1]));
  assert.deepEqual([...built].filter(name=>!ids.has(name)&&!css.includes(`.${name}`)&&!name.startsWith('domain-arrival')),[]);
  assert.doesNotMatch(source,/localStorage/,'nothing is remembered between visits');
  assert.equal((source.match(/sessionStorage/g)??[]).length,1,'only the one arrival note, for the page a change of domain opens');
});

test('the public solution picker cycles over exactly three cards in both languages',()=>{
  const state={language:'ko'};
  const {carousel}=ring({hooks:{cards:SOLUTION_CARDS,language:()=>state.language}});
  carousel.show();
  for(const [lang,title] of [['ko','솔루션 선택'],['en','Select a solution']]){
    state.language=lang;carousel.relabel();
    assert.equal(carousel.title.textContent,title);
    assert.deepEqual(carousel.dots.children.map(dot=>dot.textContent),['AAM','Satellite','Cinema']);
    for(const expected of ['aam','satellite','cinema']){
      assert.equal(carousel.front.card.id,expected);
      carousel.arrows.next.click();
    }
    assert.equal(carousel.front.card.id,'aam');
  }
});

test('AAM is a solution group and both old and new bookmarks open it without a globe',()=>{
  for(const hash of ['#/aircraft','#/aam']){
    const route=parseRoute(hash);
    assert.deepEqual(route,{view:'home',domain:'aam'});
    assert.equal(requiresSharedGlobe(route),false);
  }
  for(const [key,id] of [['uam','design_analysis'],['drone','flight_sim'],['library','cinema']]){
    assert.deepEqual(parseRoute('#/'+key+'/'+id),{view:'workspace',domain:key,solution:id});
  }
});
