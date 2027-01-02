// One flight on the map (DESIGN of AAM in three parts, lane 5): the views over the aircraft, what the hand on the keys
// knows of the flight, the strip of an aircraft flown by hand, the glass from the seat, and a record's numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {miniDocument} from './shell_dom.mjs';
import {pageDocument} from './page_dom.mjs';
import {platformWebResource} from './web_resource_paths.mjs';
import {ManualFlightPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_panel.js';
import {deckStand,glassAngle,WATCH,WATCH_VIEWS} from '../../../visualization/web/watch_view.js';
import {motionOf} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_session.js';
import {keyGuide} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_console.js';
import {CockpitView} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js';
import {replayable} from '../../../platform/web/flight_plan.js';
import {GRAPHS,NUMBERS,recordPoints} from '../../../solutions/aam/integrated_operations/ui/planning/records_page.js';
import {flightChart,timeTicks,valueAt,valueTicks} from '../../../solutions/aam/integrated_operations/ui/planning/flight_chart.js';

const deg=value=>value*180/Math.PI;

test('육안: the glass keeps the aircraft in the picture and is never narrower than one a person holds',()=>{
  const widest=Math.PI/3;
  assert.equal(glassAngle(10,5,widest),widest,'close by the eye itself');
  assert.ok(Math.abs(deg(glassAngle(10,900,widest))-10.6)<.1,'far off a field glass');
  assert.equal(deg(glassAngle(10,1e6,widest)).toFixed(3),WATCH.near_deg.toFixed(3));
  assert.deepEqual([...WATCH_VIEWS],['fpv','ground','top']);
});

test('육안: a person stands inside the edge of the deck, clear of its pads, on the side nearest to the aircraft',()=>{
  const square=[[-30,-20],[30,-20],[30,20],[-30,20]];
  const deck={platform:{corners_m:square},fatos:[{center_m:[24,0],radius_m:8}],gates:[]};
  assert.deepEqual(deckStand(deck,[-100,0]).map(Math.round),[-27,0]);
  const [x,y]=deckStand(deck,[100,0]);
  assert.ok(x<24&&Math.abs(y)>12,'the edge behind the pad is left out though it is the nearest');
  assert.equal(deckStand({platform:{}}),null);assert.equal(deckStand(null),null);
});

test('what the keys know of the flight: height over the start, climb, and the height over a deck close by',()=>{
  const plan={legs:[{path:[[127,37.5,100],[127.01,37.5,300]]},{path:[[127.1,37.6,320],[127.1,37.6,80]]}]};
  const at=(longitude,latitude,altitude_m)=>({airborne:true,tilt_deg:12,speed_mps:20,velocity_ned_mps:[0,0,-3],position:{longitude,latitude,altitude_m}});
  assert.deepEqual(motionOf(at(127,37.5,140),plan),{airborne:true,tilt:12,speed:20,climb:3,rise:40,height:40,held:null,power:null});
  const far=motionOf(at(127.05,37.55,300),plan);
  assert.equal(far.rise,200);assert.ok(Number.isNaN(far.height),'no deck near');
  assert.equal(motionOf(at(127.1,37.6,90),plan).height,10,'the deck it lands on');
  assert.equal(motionOf({...at(127,37.5,140),actuator_observation:{commanded_speed_mps:60.19}},plan).held,60.19,'the speed the wing keeps, as the flight says it');
  assert.equal(motionOf(null,plan),null);assert.ok(Number.isNaN(motionOf(at(127,37.5,140),null).rise));
});

test('the key guide of the map names what each key does the way the aircraft flies now',()=>{
  const words=(mode,language)=>new Map(keyGuide(mode,language).map(([keys,word])=>[keys,word]));
  const up=words('multirotor','ko'),wing=words('fixed_wing','ko');
  assert.equal(up.get('W S'),'상승, 하강');assert.equal(wing.get('W S'),'가속, 감속');
  // The same three as in a flight room; Space has nothing to do here and is not named.
  assert.deepEqual([up.get('P'),up.get('C'),up.get('V'),up.has('Space')],['일시정지','사진','녹화',false]);
  assert.equal(up.get('T'),'순항으로 전환');assert.equal(wing.get('T'),'수직 비행으로 전환');
  assert.ok([...words('fixed_wing','en').values()].every(word=>word&&!/[가-힣]/.test(word)));
  for(const row of [...up.values(),...wing.values()])assert.doesNotMatch(row,/[\u00b7\u2192]/);
});

test('a delayed seat never takes back the camera after a new view or chase direction',()=>{
  const app=readFileSync(platformWebResource('app.js'),'utf8');
  const source=app.slice(app.indexOf('const mapViews=(()=>{'),app.indexOf("document.addEventListener('keydown',mapViews.key);"));
  let cancelled=0;
  const cockpit={eligible:()=>true,cancelEntry(){cancelled++;this.pendingEntry=null;}};
  const globe={cockpit,selected:'u',items:new Map([['u',{entity:{kind:'uam'}}]]),is2D:()=>false,
    watchView:{end(){},show(){}},setFollowStyle:()=>true,detailsTracked:()=>true,stopTracking(){}};
  const page={planPanel:{},manualFlight:{},liveGlobe:globe,document:{},viewVeil:()=>({}),changesAtOnce:()=>false,
    soundCue(){},viewCue:()=>[], $:()=>({append(){}})};
  const {view,chase}=new Function('page','with(page){'+source+'return mapViews.actions;}')(page);
  for(const target of ['map','chase','fpv','top']){
    cockpit.pendingEntry={};assert.equal(view(target),true);assert.equal(cockpit.pendingEntry,null);
  }
  cockpit.pendingEntry={};assert.equal(view('missing'),false);assert.equal(cancelled,4);
  chase('right');assert.equal(cancelled,5);
});

test('P, C and V on the map act on what flies there, and Space is the blue step of the strip while a pilot flies by hand',()=>{
  const app=readFileSync(platformWebResource('app.js'),'utf8');
  const source=app.slice(app.indexOf('const mapViews=(()=>{'),app.indexOf("document.addEventListener('keydown',mapViews.key);"));
  const said=[],page={operationsMap:{active:true},mapRested:false,cockpitEntry:{visible:false},
    planPanel:{displayedPlan:null,following:true,toggle:()=>said.push('replay')},singleFlightBar:{shown:true},replayPresentation:null,operationsWatch:null,
    manualFlight:{running:false,control:action=>said.push('hand:'+action),panel:{input:{active:true},pressNext:()=>said.push('next')}},
    scenarioControl:{isOpen:false,togglePlay:()=>said.push('day'),capture:()=>said.push('photo'),toggleRecording:()=>said.push('film'),filmed:''},
    liveGlobe:null,document:{open:null,querySelector(){return this.open;}},viewKey:()=>null,viewVeil:()=>({}),fadeView:apply=>apply(),changesAtOnce:()=>true,
    viewCue(){},$:()=>({append(){}})};
  const {key,space}=new Function('page','with(page){'+source+'return mapViews;}')(page);
  const press=(code,more={})=>{const event={code,type:'keydown',target:{tagName:'BUTTON'},prevented:0,stopped:0,
    preventDefault(){this.prevented++;},stopPropagation(){this.stopped++;},...more};space(event);if(!event.stopped)key(event);return event;};
  // Nothing flies: the letters are the page's.
  for(const code of ['KeyP','KeyC','KeyV','Space'])assert.equal(press(code).prevented,0);
  assert.deepEqual(said,[]);
  // A flight that flies itself, a day, and a flight by hand, each with the pause that is its own.
  page.planPanel.displayedPlan={};press('KeyP');page.planPanel.displayedPlan=null;
  page.scenarioControl.isOpen=true;press('KeyP');press('KeyC');press('KeyV');
  assert.equal(press('Space').prevented,0,'a button reached with Tab is still pressed with Space');
  page.manualFlight.running=true;press('KeyP');page.manualFlight.panel.input.active=false;press('KeyP');
  press('KeyC',{shiftKey:true});
  assert.deepEqual(said,['replay','day','photo','film','hand:pause','hand:resume','photo']);
  // By hand Space reaches neither the button used last nor a switch of the cockpit, on the way down and up.
  for(const type of ['keydown','keyup']){const event=press('Space',{type});assert.deepEqual([event.prevented,event.stopped],[1,1]);}
  assert.equal(said.at(-1),'next');assert.equal(said.filter(word=>word==='next').length,1,'pressed once, going down');
  // A held key acts once; what is written, a dialog in front and a resting map keep their keys.
  said.length=0;press('KeyC',{repeat:true});press('KeyC',{target:{tagName:'INPUT'}});press('KeyC',{ctrlKey:true});
  page.document.open={};press('KeyC');assert.equal(press('Space').prevented,0);
  page.document.open=null;page.mapRested=true;press('KeyV');
  assert.deepEqual(said,[]);
  // The slider of a replay keeps the keys that move it and hands on the others: it has the focus after it was dragged.
  page.mapRested=false;page.viewKey=code=>code==='Digit1'?'chase':code==='Home'?'home':null;
  const slider={target:{tagName:'INPUT',type:'range'}};
  for(const code of ['KeyC','KeyV'])press(code,slider);
  assert.deepEqual(said,['photo','film']);
  for(const code of ['ArrowLeft','PageUp','Home','End'])assert.equal(press(code,slider).prevented,0,code);
  assert.match(app,/for\(const kind of \['keydown','keyup'\]\)document\.addEventListener\(kind,mapViews\.space,true\);/);
});

test('on the wing the strip says the speed the flight keeps, and in vertical flight nothing of it',()=>{
  const document=pageDocument(),panel=new ManualFlightPanel({document,target:null}),{input}=panel;
  const sample={time_s:1,airborne:true,speed_mps:58,heading_deg:0,battery_pct:80,position:{altitude_m:200}};
  panel.open();panel.read(sample);
  const text=()=>{panel.readAt=-Infinity;panel.paint();return panel.strip.root.textContent;};
  input.motion={airborne:true,rise:80,tilt:0,held:0};assert.doesNotMatch(text(),/유지 속도/);
  input.setMode('fixed_wing');input.motion={airborne:true,rise:80,tilt:90,held:60.19};assert.match(text(),/유지 속도217/);
  input.motion={airborne:true,rise:80,tilt:90,held:null};assert.doesNotMatch(text(),/유지 속도/,'an aircraft that does not say it');
  panel.destroy();
});

const uam=(more={})=>({entity_id:'uam1',name:'UAM1',kind:'uam',source:'scenario',battery_pct:91,flight_phase:'cruise',
  latitude_deg:37.5,longitude_deg:127,altitude_m:300,speed_mps:40,...more});
test('from the seat the glass is looked through, and the aircraft gets its own shader back when the pilot leaves',()=>{
  class CustomShader{constructor(options){Object.assign(this,options);}setUniform(name,value){this.uniforms[name].value=value;}}
  const C={CustomShader,UniformType:{FLOAT:'f',BOOL:'b',VEC3:'v'},CustomShaderTranslucencyMode:{INHERIT:0}};
  const turn={value:1},rotors=new CustomShader({uniforms:{u_turn:turn},varyings:{},
    vertexShaderText:'void vertexMain(VertexInput v, inout czm_modelVertexOutput o){}',
    fragmentShaderText:'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material){}'});
  const view=Object.create(CockpitView.prototype);
  Object.assign(view,{globe:{C},model:{customShader:rotors},seatShell:null});
  view.wearSeatShell(true);
  const worn=view.model.customShader;
  assert.notEqual(worn,rotors);assert.equal(worn.uniforms.u_turn,turn,'what turns the rotors goes on reaching them');
  view.wearSeatShell(true);assert.equal(view.model.customShader,worn,'once');
  // Rotors that begin to turn bring a shader of their own: it is taken in.
  const next=new CustomShader({...rotors,uniforms:{u_turn:turn,u_blur:{value:0}}});view.model.customShader=next;
  view.wearSeatShell(true);assert.ok(view.model.customShader.uniforms.u_blur);
  view.wearSeatShell(false);assert.equal(view.model.customShader,next);
  // KP-2A has a cabin glass of its own.
  const own=new CustomShader({uniforms:{u_kp2Lamps:{value:0}}});view.model.customShader=own;
  view.wearSeatShell(true);assert.equal(view.model.customShader,own);
  // An own design has no light of its own in the cabin: the sky is turned down there, and back when the pilot leaves.
  C.Cartesian2=class{constructor(x,y){this.x=x;this.y=y;}static clone(v){return new C.Cartesian2(v.x,v.y);}};
  const lit={customShader:undefined,imageBasedLighting:{imageBasedLightingFactor:new C.Cartesian2(1,1)}};
  Object.assign(view,{model:lit,seatShell:null,single:true,singlePlan:{aircraft:{electric_visual:{id:'lab_1'}}}});
  view.wearSeatShell(true);assert.equal(lit.imageBasedLighting.imageBasedLightingFactor.x,.25);
  view.wearSeatShell(true);view.wearSeatShell(false);assert.equal(lit.imageBasedLighting.imageBasedLightingFactor.x,1);
});

test('two records are compared by numbers with a unit and a sign, and a row adds up as it stands there',()=>{
  const row=name=>NUMBERS.find(([ko])=>ko===name),difference=(name,from,to)=>row(name)[4](from,to);
  assert.equal(difference('최고 속도',137.5,125.8),'-12 km/h');assert.equal(difference('최고 속도',126,126.1),'0 km/h');
  // 306 m and 305 m stand there, so the difference is 1 m whatever lies behind the point.
  assert.equal(difference('최고 고도',305.6,305.4),'-1 m');assert.equal(difference('최고 고도',300,312),'+12 m');
  assert.equal(difference('남은 배터리',78.84,74.2),'-4.6 %');
  assert.equal(difference('공중 비행 시간',465.6,667.4),'+3:21');assert.equal(difference('비행 시간',754,754.3),'0:00');
  assert.equal(difference('비행 거리',5251,14012),'+8.7 km','5.3 km and 14.0 km stand there');assert.equal(difference('비행 거리',420,365),'-55 m');
  for(const [ko,en] of NUMBERS)assert.ok(ko&&en&&!/[가-힣]/.test(en));
  assert.deepEqual(GRAPHS.map(graph=>graph.id),['height','speed','battery']);assert.equal(typeof replayable,'function'); // the distance over time is not among them: it is kept leg by leg and jumps where a corner is cut
});

test('the height of a record is drawn as it was recorded: one line from deck to deck, without a step',()=>{
  // The recorder counts from the deck until the climb is over and from the ground on the way, and the number runs on.
  const run={run_id:'r',departure:{datum:'deck:A',deck_height_m:30},arrival:{datum:'deck:B',deck_height_m:35}};
  const states=[[0,0,'deck:A'],[10,30,'deck:A'],[60,304.8,'deck:A'],[61,304.8,'agl'],[90,304.8,'agl'],[140,30,'agl'],[141,30,'deck:B'],[150,0,'deck:B']]
    .map(([t,altitude_m,datum])=>({t,altitude_m,datum,distance_done_m:t*50}));
  const height=GRAPHS.find(graph=>graph.id==='height'),points=recordPoints(run,{run_id:'r',states},height);
  assert.deepEqual(points,states.map(state=>[state.t,state.altitude_m]));
  // Heights above the sea are another count: that part of the way stands by itself.
  states[3].datum=states[4].datum='msl';
  assert.deepEqual(recordPoints(run,{run_id:'r',states},height).filter(([,value])=>value===null).map(([t])=>t),[61,140]);
  assert.throws(()=>recordPoints(run,{run_id:'other',states},height));
});

test('the axes of a flight graph end on round numbers, and a point of it is read between two samples',()=>{
  assert.deepEqual(valueTicks(0,412),[0,200,400,600]);
  assert.ok(timeTicks(604).length>2&&timeTicks(604).every(tick=>tick%60===0));
  assert.equal(valueAt([[0,0],[10,100]],5),50);
});

test('a moment without a value stays empty beside the name of the graph, as in the tables',()=>{
  const read=(...lines)=>{
    const document=miniDocument();document.defaultView={requestAnimationFrame:()=>1,cancelAnimationFrame(){}};
    const chart=flightChart({document,label:'고도',unit:'m'});
    const plot=chart.root.querySelector('.fc-plot');plot.clientWidth=600;plot.clientHeight=200;
    chart.draw(lines.map((points,i)=>({name:lines.length>1?'기록 '+(i+1):undefined,tone:'a',points})),20);
    return at=>{chart.setCursor(at);return chart.root.querySelector('.fc-values').textContent;};
  };
  const gap=[[0,10],[8,20],[9,null],[12,null],[13,30],[20,40]],full=[[0,1],[20,1]];
  const one=read(gap),two=read(gap,full);
  assert.match(one(0),/^10\.0/);assert.equal(one(10),'0:10');
  assert.match(two(10),/^기록 1기록 21\.0/);
  assert.doesNotMatch(one(10)+two(10),/[\u2014\u2013]/);
});
