import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {PsuLab,failure} from '../../../solutions/aam/integrated_operations/ui/psu_lab/psu_lab.js';
import {SimulatorRulebook} from '../../../solutions/aam/integrated_operations/ui/psu_lab/simulator_rulebook.js';
import {addRule,removeRule,moveRule,setCondition,addCondition,removeCondition,setThen,setOtherwise,setOrder,entryOf,nextRuleId,
  conditionText,actionText,ruleUsage,compareSituations,skippedByRule,ACTION_TONES} from '../../../solutions/aam/integrated_operations/ui/psu_lab/rule_model.js';
import {SceneMap,positionsAt,endsOf,placeOf,projectorOf} from '../../../solutions/aam/integrated_operations/ui/psu_lab/scene_map.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');

test('an obsolete analysis cannot publish a different traffic baseline while editing continues',async()=>{
  const lab=Object.create(PsuLab.prototype),requests=[];
  const saved={name:'baseline'},policy={name:'current'};
  Object.assign(lab,{
    history:{present:policy},networkId:'example',traffic:{daily_flights:600},baseline:{rulebook:saved,result:{}},
    api:{analyze:body=>new Promise(resolve=>requests.push({body,resolve}))},root:{dataset:{}},
    rebase:true,runTimer:null,runSeq:0,disposed:false,event:null,
    say(){},renderSide(){},renderRuleUsage(){},renderImpact(){},renderScene(){},
  });
  const old=lab.run();
  lab.traffic={daily_flights:900};
  const newest=lab.run();
  const reference={totals:{planned:900},rulebook:saved};
  assert.equal(requests[0].body.traffic.daily_flights,600);
  assert.equal(requests[1].body.traffic.daily_flights,900);
  requests[1].resolve(reference);await Promise.resolve();
  assert.equal(requests[2].body.traffic.daily_flights,900);
  requests[2].resolve({totals:{planned:900},rulebook:policy});
  await newest;
  requests[0].resolve({totals:{planned:600},rulebook:saved});
  await old;
  assert.equal(lab.baseline.result,reference);
  assert.equal(lab.result.totals.planned,900);
  assert.equal(lab.root.dataset.running,undefined);
});
const vocabulary={limits:{rules:3,conditions:2},
  situations:[{id:'crossing',label:'교차',actions:['ground_wait','air_hold','slow_down']},{id:'late',label:'연착',actions:['carry_on','cancel']}],
  actions:[{id:'ground_wait',label:'지상 대기',limit:{unit:'초',min:30,max:7200}},{id:'air_hold',label:'공중 대기',limit:{unit:'초',min:20,max:3600}},
    {id:'slow_down',label:'감속',limit:{unit:'%',min:2,max:40}},{id:'carry_on',label:'그대로 운항',limit:null},{id:'cancel',label:'결항',limit:null}],
  conditions:[{id:'needed_s',label:'필요한 대기',unit:'초',min:0,max:7200},{id:'delay_s',label:'쌓인 지연',unit:'초',min:0,max:14400},
    {id:'passengers',label:'탑승객',unit:'명',min:0,max:30}],
  operators:[{id:'>=',label:'이상'},{id:'<',label:'미만'}]};
const book=()=>({schema_version:1,name:'시험',order:{key:'request',window_s:120},situations:{
  crossing:{rules:[],otherwise:{action:'ground_wait'}},late:{rules:[],otherwise:{action:'carry_on'}}}});

test('rules are added, edited, reordered and removed by value',()=>{
  const start=book(),one=addRule(start,'crossing',vocabulary);
  assert.equal(start.situations.crossing.rules.length,0,'the earlier rulebook is untouched');
  assert.deepEqual(one.situations.crossing.rules,[{id:'r1',when:[{field:'needed_s',op:'>=',value:60}],then:{action:'air_hold'}}],
    'a new rule does something the fallback is not already doing');
  assert.deepEqual(addRule(start,'late',vocabulary).situations.late.rules[0].when,[{field:'delay_s',op:'>=',value:1800}]);
  let b=addRule(addRule(one,'crossing',vocabulary),'crossing',vocabulary);
  assert.deepEqual(b.situations.crossing.rules.map(r=>r.id),['r1','r2','r3']);
  assert.equal(addRule(b,'crossing',vocabulary),b,'no more than the limit');
  b=moveRule(b,'crossing','r3',-1);assert.deepEqual(b.situations.crossing.rules.map(r=>r.id),['r1','r3','r2']);
  assert.equal(moveRule(b,'crossing','r1',-1),b,'the first cannot go higher');
  b=removeRule(b,'crossing','r3');assert.deepEqual(b.situations.crossing.rules.map(r=>r.id),['r1','r2']);
  assert.equal(nextRuleId(entryOf(b,'crossing')),'r3');
  b=setCondition(b,'crossing','r1',0,{op:'<',value:40});b=addCondition(b,'crossing','r1',vocabulary);
  assert.deepEqual(b.situations.crossing.rules[0].when,[{field:'needed_s',op:'<',value:40},{field:'delay_s',op:'>=',value:0}],'the added condition is one not used yet');
  assert.equal(addCondition(b,'crossing','r1',vocabulary).situations.crossing.rules[0].when.length,2,'no more than the limit');
  b=removeCondition(b,'crossing','r1',1);assert.equal(removeCondition(b,'crossing','r1',0).situations.crossing.rules[0].when.length,1,'a rule keeps one condition');
  b=setThen(b,'crossing','r1','slow_down',15);assert.deepEqual(b.situations.crossing.rules[0].then,{action:'slow_down',limit:15});
  assert.deepEqual(setThen(b,'crossing','r1','air_hold',undefined).situations.crossing.rules[0].then,{action:'air_hold'},'a limit of another action is dropped');
  assert.deepEqual(setOtherwise(b,'crossing','air_hold',300).situations.crossing.otherwise,{action:'air_hold',limit:300});
  assert.deepEqual(setOrder(b,{key:'passengers'}).order,{key:'passengers',window_s:120});
});

test('rules read as sentences, and a run is summed up rule by rule',()=>{
  assert.equal(conditionText({field:'needed_s',op:'<',value:40},vocabulary),'필요한 대기 40초 미만');
  assert.equal(actionText({action:'air_hold',limit:300},vocabulary),'공중 대기 (300초까지)');
  assert.equal(actionText({action:'cancel'},vocabulary),'결항');assert.equal(actionText({action:'unresolved'},vocabulary),'풀지 못함');
  const entry={rules:[{id:'slow'},{id:'hold'}],otherwise:{action:'ground_wait'}};
  assert.deepEqual(ruleUsage(entry,{rules:{slow:30,otherwise:10}}),[{id:'slow',count:30,share:.75},{id:'hold',count:0,share:0},{id:'otherwise',count:10,share:.25}]);
  assert.deepEqual(ruleUsage(entry,null).map(r=>r.share),[0,0,0]);
  const events=[{situation:'crossing',refused:['hold']},{situation:'crossing',refused:['hold','slow']},{situation:'late',refused:['hold']},{situation:'crossing'}];
  assert.deepEqual([...skippedByRule(events,'crossing')],[['hold',2],['slow',1]]);
  const now={situations:[{id:'crossing',count:65,ground_min:5,hold_min:10,slow_min:8}]},before={situations:[{id:'crossing',count:63,ground_min:22,hold_min:0,slow_min:0}]};
  assert.deepEqual(compareSituations(now,before),[{id:'crossing',count:65,before:63,cost_min:23,cost_before:22}]);
  assert.deepEqual(compareSituations(now,null)[0].before,null);
  assert.equal(ACTION_TONES.air_hold,'hold');assert.equal(ACTION_TONES.unresolved,'cancel');
});

const network={vertiports:[{id:'VP1',name:'서',latitude:37.5,longitude:126.9,fatos:[{id:'F1'}]},{id:'VP2',name:'동',latitude:37.5,longitude:127.1,fatos:[{id:'F1'}]}],
  nodes:[{id:'X',name:'교차점',latitude:37.5,longitude:127.0}],links:[{id:'a',from:'fato:VP1:F1',to:'X',segment:'C'},{id:'b',from:'X',to:'fato:VP2:F1',segment:'G'}]};
const flight={id:'FPL000007',lift_off_s:100,touchdown_s:400,nodes:['fato:VP1:F1','X','fato:VP2:F1'],arrive:[100,200,380],leave:[110,260,380]};

test('the scene places each flight from its timetable: on the pad, flying, holding at a waypoint',()=>{
  const ends=endsOf(network),at=t=>positionsAt([flight,{id:'none',status:'cancelled'}],ends,t)[0];
  assert.equal(positionsAt([flight],ends,50).length,0);assert.equal(positionsAt([flight],ends,400).length,0);
  assert.deepEqual([at(105).state,at(105).longitude],['pad',126.9]);
  assert.equal(at(155).state,'flying');assert.ok(Math.abs(at(155).longitude-126.95)<1e-9,'halfway to the crossing');
  assert.ok(Math.abs(at(155).heading-90)<1,'heading east');
  assert.deepEqual([at(230).state,at(230).longitude],['hold',127.0],'waiting at the waypoint between arriving and leaving it');
  assert.equal(at(300).state,'flying');assert.ok(at(300).longitude>127.0);
  const staging={...flight,pad_release_s:420};
  assert.deepEqual(positionsAt([staging],ends,419).map(p=>[p.state,p.longitude]),[['fato_wait',127.1]]);
  assert.equal(positionsAt([staging],ends,420).length,0);
  assert.deepEqual(placeOf({place:{kind:'node',id:'X'}},network,ends).longitude,127.0);
  assert.equal(placeOf({place:{kind:'fato',id:'fato:VP2:F1'}},network,ends).longitude,127.1);
  assert.equal(placeOf({place:{kind:'vertiport',id:'VP1'}},network,ends).name,'서');
  assert.ok(Math.abs(placeOf({place:{kind:'link',id:'a'}},network,ends).longitude-126.95)<1e-9,'a link is marked at its middle');
  const project=projectorOf(network),[x1,y1]=project(network.vertiports[0]),[x2]=project(network.vertiports[1]);
  assert.ok(x2>x1&&Math.abs(y1)<1e-6,'east is right, in kilometres');assert.ok(Math.abs((x2-x1)-17.66)<.1);
});

test('links and flights of the scene turn along the curves that are flown',()=>{
  const at=(east,north)=>({latitude:37.5+north/110574,longitude:127+east/(111320*Math.cos(37.5*Math.PI/180))}),end=(id,place)=>({id,name:id,...place,fatos:[{id:'F1'}]});
  const bent={vertiports:[end('A',at(-6000,0)),end('B',at(0,6000))],nodes:[{id:'X',name:'굽이',...at(0,0)}],links:[{id:'a',from:'fato:A:F1',to:'X',segment:'C'},{id:'b',from:'X',to:'fato:B:F1',segment:'G'}]};
  const ends=endsOf(bent),going={id:'F1',lift_off_s:0,touchdown_s:200,nodes:['fato:A:F1','X','fato:B:F1'],arrive:[0,100,200],leave:[0,100,200]};
  const off=place=>Math.hypot((place.longitude-127)*111320*Math.cos(37.5*Math.PI/180),(place.latitude-37.5)*111320);
  const turning=positionsAt([going],ends,100)[0];
  assert.ok(Math.abs(off(turning)-2000*(Math.SQRT2-1))<10,'inside the corner');assert.ok(Math.abs(turning.heading-45)<4);
  const waiting={...going,id:'F2',leave:[0,120,220],arrive:[0,100,220],touchdown_s:220};
  assert.ok(off(positionsAt([waiting],ends,110)[0])<1);assert.ok(off(positionsAt([waiting],ends,121)[0])<100,'on from where it waited');
  const document=Object.assign(Object.create(fakeDocument),{defaultView:{}}),map=new SceneMap({document,host:new FakeElement('div')});
  map.svg.getBoundingClientRect=()=>({width:800,height:600});map.setNetwork(bent);
  const drawn=map.base.querySelectorAll('.pl-link');assert.equal(drawn.length,2);
  assert.ok(drawn.every(line=>/A2\.0000 2\.0000 /.test(line.getAttribute('d'))));
  // Over a crossing the curves are those of the flights that are shown.
  const arm=(id,place)=>[{id:id+'i',from:`fato:${id}:F1`,to:'X',segment:'C'},{id:id+'o',from:'X',to:`fato:${id}:F1`,segment:'G'}];
  const crossing={...bent,vertiports:[...bent.vertiports,end('C',at(6000,0)),end('D',at(0,-6000))],links:['A','B','C','D'].flatMap(id=>arm(id))};
  const curved=()=>map.base.querySelectorAll('.pl-link').filter(line=>line.getAttribute('d').includes('A')).map(line=>line.getAttribute('data-id'));
  map.setNetwork(crossing);assert.deepEqual(curved(),[]);
  map.show({flights:[going],t:50});assert.deepEqual(curved(),['Ai','Ao','Bi','Bo'],'there and back are one line');map.destroy();
});

test('the scene\'s names and marks keep one size on screen, clear of their squares, of the links and of each other',()=>{
  // A drawing 800 × 600 pixels on screen, told so by its ResizeObserver.
  let resized=null;
  const document=Object.assign(Object.create(fakeDocument),{defaultView:{ResizeObserver:class{constructor(fn){resized=fn;}observe(){}disconnect(){}}}});
  const map=new SceneMap({document,host:new FakeElement('div')});
  let box={width:800,height:600};map.svg.getBoundingClientRect=()=>box;
  // 북 has its link leaving downward. 동쪽 끝 and 동쪽 둘 stand where 동 does: the first of them finds room above,
  // the second finds none and is left to its square's tooltip.
  const beside=(id,name)=>({id,name,latitude:37.5,longitude:127.1,fatos:[{id:'F1'}]});
  const city={...network,vertiports:[...network.vertiports,{id:'VPN',name:'북',latitude:37.56,longitude:127.0,fatos:[{id:'F1'}]},
    beside('VPE','동쪽 끝'),beside('VPF','동쪽 둘')],links:[...network.links,{id:'c',from:'fato:VPN:F1',to:'X',segment:'C'}]};
  map.setNetwork(city);
  const pixels=value=>Number(value)/map.px;
  const names=map.base.querySelectorAll('text'),squares=map.base.querySelectorAll('rect');
  assert.deepEqual(names.map(name=>name.textContent),['서','동','북','동쪽 끝'],'a name with no room left is not drawn over another');
  assert.deepEqual(squares.map(square=>square.querySelector('title').textContent),['서','동','북','동쪽 끝','동쪽 둘']);
  for(const name of names)assert.ok(Math.abs(pixels(name.getAttribute('font-size'))-14)<1e-6,'14 px on screen');
  const centre=id=>{const square=squares[city.vertiports.findIndex(v=>v.id===id)];return Number(square.getAttribute('y'))+Number(square.getAttribute('height'))/2;};
  const half=Number(squares[0].getAttribute('height'))/2;
  assert.ok(Math.abs(pixels(half*2)-14)<1e-6,'a vertiport is 14 px across');
  assert.ok(Number(names[0].getAttribute('y'))-centre('VP1')>half,'서 stands below its square');
  assert.ok(centre('VPN')-Number(names[2].getAttribute('y'))>half,'북 stands above its square, clear of its link going down');
  // A larger place on screen: the drawing grows, its names and marks do not.
  box={width:1600,height:1200};resized();
  assert.ok(Math.abs(pixels(map.base.querySelector('text').getAttribute('font-size'))-14)<1e-6);
  map.show({flights:[flight],t:155,focus:['FPL000007']});
  assert.match(map.live.querySelector('path').getAttribute('transform'),/scale\(/);
  assert.equal(map.live.querySelector('text').textContent,'7');
  map.destroy();
});

test('PSUSim is wired as an OpsSim mode and keeps nothing in the browser',()=>{
  const app=read('platform/web/app.js'),html=read('platform/web/index.html');
  assert.match(app,/psu:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/psu_lab\/psu_lab\.js/);assert.match(app,/psu:host=>pageModules\.psu\(\)/);
  assert.match(html,/psu_lab\/psu_lab\.css/);
  const lab=read('solutions/aam/integrated_operations/ui/psu_lab/psu_lab.js');
  assert.doesNotMatch(lab,/localStorage|sessionStorage|setInterval|Cesium|liveGlobe/);
  assert.match(lab,/const BASE='\/api\/v1\/psu-lab'/);
  const solution=JSON.parse(read('solutions/aam/profiles/design_analysis/solution.json'));
  const modes=solution.stages[0].items.map(item=>item.id);
  assert.equal(modes[modes.indexOf('infrastructure')+1],'psu','PSUSim sits right of the communications mode');
  assert.equal(solution.stages[0].items.find(item=>item.id==='psu').opens,'psu');
});

test('in the studio frame PSUSim fills the page: the views and what they work on beside the title, each view\'s state and one main action at the end',()=>{
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  const views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  const host=new FakeElement('div');host.studioFrame={views,tools,key:'psu',scene:()=>{scene++;}};
  const lab=new PsuLab({document:fakeDocument,window:{},host,api:{}});
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(lab.root.querySelector('.pl-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.querySelector('.pl-tabs').children.map(button=>button.textContent),['규칙 설계','시간표 규칙','시간표 결과','장면 재생']);
  const shown=part=>!part.hidden;
  // 규칙 설계: its state, 변경 취소 and 시뮬레이터 설정 저장 at the end (the simulator's rulebook puts them there). The bar's end
  // reads as on every page of the frame: what opens a sheet or panel, the divider, the state, the actions with the main one
  // last. 규칙 설계 opens no sheet, so it has no divider.
  assert.deepEqual([shown(lab.simulatorTools),shown(lab.studyDoc),shown(lab.studyTools),shown(lab.sceneDoc),shown(lab.sceneTools)],[true,false,false,false,false]);
  const policy={parameters:[{id:'spread',label:'분산 배정',kind:'toggle'}],values:{spread:true},
    groups:[{id:'g1',label:'출발 배정',rules:[{id:'r1',title:'출발 FATO 선택',mode:null,match:'all',conditions:[{subject:'연결된 FATO로 분산 배정',comparison:'',parameter:'spread'}],action:'배정'}]}]};
  new SimulatorRulebook({document:fakeDocument,policy,side:lab.simulatorSide,pane:lab.simulatorPane,tools:lab.simulatorTools,save:async()=>({})});
  assert.deepEqual(lab.simulatorTools.children.map(node=>node.className.split(' ').at(-1)),['pl-status','adt-btn--s','pl-save']);
  assert.deepEqual(lab.studyTools.children.map(node=>node.className.split(' ').at(-1)),['pl-traffic','adt-bar-divider','pl-status','pl-save']);
  assert.equal(lab.simulatorTools.querySelectorAll('.adt-btn--primary').length,1);
  assert.equal(lab.simulatorSide.querySelector('.pl-side__title').textContent,'판단 상황','the groups are the docked column, named once');
  // The timetable views: the rulebook (its name opens its file menu), undo and redo; 운항 조건 and 규칙집 저장 at the end.
  lab.setTab('design');
  assert.deepEqual([shown(lab.simulatorTools),shown(lab.studyDoc),shown(lab.studyTools),shown(lab.sceneTools)],[false,true,true,false]);
  assert.equal(lab.studyDoc.querySelector('.pl-docmenu').querySelector('input'),lab.nameInput,'the name is edited in the file menu');
  assert.deepEqual(lab.studyTools.querySelectorAll('.adt-btn--primary').map(node=>node.textContent),['규칙집 저장']);
  // 장면 재생: the scene fills the page; its clock beside the views; its panels' buttons, the speed and 재생 at the end.
  lab.setTab('scene');
  assert.deepEqual([shown(lab.studyDoc),shown(lab.studyTools),shown(lab.sceneDoc),shown(lab.sceneTools),shown(lab.scenePane)],[false,false,true,true,true]);
  const toggles=lab.sceneTools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(node=>node.title),['판단','타임라인']);
  assert.deepEqual(['decision','timeline'].map(id=>lab.panels.isOpen(id)),[true,true]);
  assert.deepEqual(lab.sceneTools.querySelectorAll('.adt-btn--primary').map(node=>node.title),['재생']);
  assert.equal(lab.playButton.disabled,true,'nothing to play before the day is run');
  assert.equal(lab.caption.textContent,'계산 중');
  toggles[1].click();assert.equal(lab.timelinePanel.panel.hidden,true);
  toggles[1].click();assert.equal(lab.timelinePanel.panel.hidden,false);
  lab.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0],'leaving for good takes its parts out of the bar');
});

test('another rulebook over unsaved changes is asked in the file menu, under the choice, never in a browser dialog',async()=>{
  const lab=new PsuLab({document:fakeDocument,window:{confirm:()=>assert.fail('no browser dialog')},host:new FakeElement('div'),api:{}});
  const template={id:'basic',label:'기본 틀',rulebook:{name:'기본 틀'}};
  let reset=null,runs=0;
  Object.assign(lab,{vocabulary:{templates:[template]},history:{reset:book=>{reset=book;}},renderAll(){},run:async()=>{runs++;}});
  lab.dirty=true;lab.docMenu.open=true;lab.templateSelect.value='template:basic';
  await lab.loadFrom('template:basic');
  const ask=()=>lab.docPanel.querySelector('.vs-ask');
  assert.equal(lab.docPanel.children.at(-1),ask(),'under the choice, in the file menu');
  assert.equal(ask().querySelector('.vs-warn').textContent,'저장하지 않은 변경 있음');
  assert.deepEqual(ask().querySelectorAll('button').map(button=>button.textContent),['버리고 열기','취소']);
  assert.deepEqual([reset,runs,lab.docMenu.open,lab.dirty,lab.templateSelect.value],[null,0,true,true,'template:basic'],
    'nothing opens while asking, and the choice stays in sight');
  ask().querySelectorAll('button')[1].click();
  assert.deepEqual([ask(),reset,runs,lab.docMenu.open,lab.templateSelect.value],[null,null,0,true,''],'취소 leaves everything as it was');
  await lab.loadFrom('template:basic');
  ask().querySelectorAll('button')[0].click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual([ask(),reset?.name,runs,lab.dirty,lab.docMenu.open],[null,'기본 틀',1,false,false],'버리고 열기 opens the rulebook chosen');
  // With nothing unsaved it opens at once.
  await lab.loadFrom('template:basic');
  assert.deepEqual([ask(),runs],[null,2]);
  assert.doesNotMatch(read('solutions/aam/integrated_operations/ui/psu_lab/psu_lab.js'),/window\.confirm/);
  lab.destroy();
});

test('a failure is one short Korean line; words that are not the server\'s own go to the tooltip',()=>{
  assert.deepEqual(failure('저장 실패',new Error('같은 이름의 규칙집이 있습니다')),{text:'저장 실패: 같은 이름의 규칙집이 있습니다',title:'저장 실패: 같은 이름의 규칙집이 있습니다'});
  assert.deepEqual(failure('계산 실패',new Error('HTTP 500')),{text:'계산 실패',title:'계산 실패: HTTP 500'});
  assert.deepEqual(failure('계산 실패','Failed to fetch'),{text:'계산 실패',title:'계산 실패: Failed to fetch'});
});

test('the stylesheet takes the design tokens; only the drawing keeps a palette of its own',()=>{
  const css=read('solutions/aam/integrated_operations/ui/psu_lab/psu_lab.css'),tokens=read('platform/web/design_system/tokens.css');
  // The drawing's palette (one colour a kind of action) is declared once for each theme, at the top; nothing else is a literal colour.
  const palette=css.slice(0,css.indexOf('.pl-root [data-tone=ground]'));
  assert.doesNotMatch(css.slice(palette.length),/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
  assert.doesNotMatch(css,/@keyframes|animation:/);
  for(const name of new Set([...css.matchAll(/var\((--adt-[a-z0-9-]+)/g)].map(match=>match[1])))
    if(!/^--adt-dock-(left|right)$/.test(name))assert.ok(tokens.includes(`${name}:`),name);
  for(const size of [...css.matchAll(/font(?:-size)?:\s*(?:[0-9]+ )?([0-9.]+)px/g)].map(match=>Number(match[1])))assert.ok(size>=11,`${size}px`);
});

test('the example plays what the rules answer: each action moves the flight its own way',async()=>{
  const {SCENES,flightAt,otherAt,along}=await import('../../../solutions/aam/integrated_operations/ui/psu_lab/example_play.js');
  const {evaluate,sampleContext,SAMPLES}=await import('../../../solutions/aam/integrated_operations/ui/psu_lab/rule_model.js');
  const entry={rules:[{id:'slow',when:[{field:'needed_s',op:'<',value:40}],then:{action:'slow_down',limit:15}},
    {id:'hold',when:[{field:'needed_s',op:'<',value:120},{field:'reserve_s',op:'>=',value:900}],then:{action:'air_hold'}}],otherwise:{action:'ground_wait'}};
  assert.deepEqual(SAMPLES.other.map((_,i)=>evaluate(entry,sampleContext('crossing',i)).rule),['slow','hold','otherwise'],'short, middling and long cases');
  const stands={rules:[{id:'stage',when:[{field:'needed_s',op:'<=',value:30},{field:'landing_only_fato',op:'>=',value:1}],then:{action:'wait_on_fato'}},
    {id:'hold',when:[{field:'needed_s',op:'>=',value:20}],then:{action:'air_hold'}}],otherwise:{action:'ground_wait'}};
  assert.deepEqual(SAMPLES.no_stand.map((_,i)=>evaluate(stands,sampleContext('no_stand',i)).rule),['stage','hold','hold']);
  assert.equal(evaluate(stands,{needed_s:30,landing_only_fato:1}).rule,'stage');
  assert.equal(evaluate({rules:[],otherwise:{action:'carry_on'}},sampleContext('late',2)).then.action,'carry_on');
  assert.equal(sampleContext('late',2).delay_s,3600);
  const scene=SCENES.crossing,meet=scene.meet;
  const crossingAt=action=>{for(let t=0;t<=1;t+=.005){const p=flightAt(scene,action,t);if(p.x>=258)return t;}return 2;};
  assert.ok(Math.abs(crossingAt(undefined)-meet)<.03,'left alone it reaches the crossing just as the other does');
  assert.ok(flightAt(scene,undefined,meet).clash,'and that is shown as a clash');
  for(const action of ['ground_wait','slow_down','air_hold'])assert.ok(crossingAt(action)>meet+.1,`${action} gets it there later`);
  assert.equal(flightAt(scene,'ground_wait',.2).state,'waiting');assert.equal(flightAt(scene,'ground_wait',.2).x,44,'still on the pad');
  assert.equal(flightAt(scene,'slow_down',.4).state,'slowed');
  const holding=flightAt(scene,'air_hold',.4);
  assert.equal(holding.state,'holding');assert.ok(Math.hypot(holding.x-150,holding.y-85)<12,'circling at the waypoint before');
  assert.equal(flightAt(scene,'cancel',.6).state,'cancelled');assert.ok(flightAt(scene,'change_level',.5).lifted);
  assert.ok(flightAt(scene,'reroute',.4).y<96,'another route leaves the straight line');
  assert.ok(Math.abs(crossingAt('change_level')-meet)<.03,'another level passes at the same moment, above');
  const other=otherAt(scene,meet);assert.ok(other.shown&&Math.abs(other.y-96)<12,'the other flight is at the crossing then');
  assert.equal(otherAt(SCENES.arrival_fato,.5).busy,true);assert.equal(otherAt(SCENES.arrival_fato,.9).shown,false);
  assert.ok(flightAt(SCENES.arrival_fato,'divert',.6).y<60,'a diversion heads for the other vertiport');
  assert.equal(flightAt(SCENES.arrival_entry,'ground_wait',.16).state,'waiting');
  assert.deepEqual(Object.keys(SCENES),['departure_fato','arrival_entry','in_trail','crossing','arrival_fato','no_stand','late']);
  assert.equal(along([[0,0],[10,0]],.5).x,5);
});
