// One flight on the map (DESIGN of AAM in three parts, lane 5): the views over the aircraft, what the hand on the keys
// knows of the flight, the strip of an aircraft flown by hand, the glass from the seat, and a record's numbers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {miniDocument} from './shell_dom.mjs';
import {platformWebResource} from './web_resource_paths.mjs';
import {ManualFlightPanel} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_panel.js';
import {deckStand,glassAngle,WATCH,WATCH_VIEWS} from '../../../visualization/web/watch_view.js';
import {motionOf} from '../../../solutions/aam/integrated_operations/ui/cockpit/manual_flight_session.js';
import {keyGuide} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_console.js';
import {CockpitView} from '../../../solutions/aam/integrated_operations/ui/cockpit/cockpit_view.js';
import {AircraftDashboard} from '../../../platform/web/aircraft_dashboard.js';
import {replayable} from '../../../platform/web/flight_plan.js';
import {GRAPHS,NUMBERS,recordPoints} from '../../../solutions/aam/integrated_operations/ui/planning/records_page.js';
import {flightChart,timeTicks,valueAt,valueTicks} from '../../../solutions/aam/integrated_operations/ui/planning/flight_chart.js';
import {routePicture} from '../../../solutions/aam/aircraft_analysis/ui/vehicle_vdt/plan_setup.js';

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
  const at=(longitude,latitude,altitude_m)=>({airborne:true,tilt_deg:12,velocity_ned_mps:[0,0,-3],position:{longitude,latitude,altitude_m}});
  assert.deepEqual(motionOf(at(127,37.5,140),plan),{airborne:true,tilt:12,climb:3,rise:40,height:40,held:null});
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

test('P, C and V on the map act on what flies there, and Space presses nothing while a pilot flies by hand',()=>{
  const app=readFileSync(platformWebResource('app.js'),'utf8');
  const source=app.slice(app.indexOf('const mapViews=(()=>{'),app.indexOf("document.addEventListener('keydown',mapViews.key);"));
  const said=[],page={operationsMap:{active:true},mapRested:false,cockpitEntry:{visible:false},
    planPanel:{displayedPlan:null,following:true,toggle:()=>said.push('replay')},singleFlightBar:{shown:true},replayPresentation:null,
    manualFlight:{running:false,control:action=>said.push('hand:'+action),panel:{input:{active:true}}},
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

test('on the wing the strip and the touch sticks say the speed the flight keeps',()=>{
  const document={...fakeDocument,body:new FakeElement('body'),documentElement:{lang:'ko'}};
  const panel=new ManualFlightPanel({document,target:null}),{input}=panel;
  input.motion={airborne:true,rise:80,tilt:0,held:0};panel.paint();
  assert.equal(panel.held.hidden,true,'no speed is kept in vertical flight');
  input.setMode('fixed_wing');input.motion={airborne:true,rise:80,tilt:90,held:60.19};panel.paint();
  assert.deepEqual([panel.held.hidden,panel.held.textContent],[false,'유지 속도 60 m/s']);
  // The touch sticks say it between them: it stands on the screen once.
  const touch=panel.touch;panel.touch={root:{hidden:false}};panel.paintWing();assert.equal(panel.held.hidden,true);
  panel.touch={root:{hidden:true}};panel.paintWing();assert.equal(panel.held.hidden,false);panel.touch=touch;
  document.documentElement.lang='en';panel.paint();assert.equal(panel.held.textContent,'Holds 60 m/s');
  input.motion={airborne:true,rise:80,tilt:90,held:null};panel.paint();assert.equal(panel.held.hidden,true,'an aircraft that does not say it');
  input.setMode('multirotor');input.motion={airborne:true,rise:80,tilt:40,held:60};panel.paint();assert.equal(panel.held.hidden,true);
  panel.destroy();
});

const uam=(more={})=>({entity_id:'uam1',name:'UAM1',kind:'uam',source:'scenario',battery_pct:91,flight_phase:'cruise',
  latitude_deg:37.5,longitude_deg:127,altitude_m:300,speed_mps:40,...more});
test('the strip of an aircraft flown by hand reads the battery and who is aboard from the flight itself',()=>{
  const document={...fakeDocument,body:new FakeElement('body')};
  let flown=null,barred=false;
  const dashboard=new AircraftDashboard({document,supportsCamera:()=>false,cockpitReady:()=>true,following:()=>false,
    flownByHand:()=>flown,viewsInBar:()=>barred,actions:{}});
  dashboard.show(uam());
  const battery=()=>dashboard.tiles.get('battery').node.textContent;
  assert.match(battery(),/91/);
  flown={airborne:true,battery_pct:63.4,passengers:3,capacity:4};
  dashboard.show(uam());
  assert.match(battery(),/63/);assert.doesNotMatch(battery(),/91/);
  assert.equal(dashboard.tiles.get('speed').label.textContent,'속력');
  assert.equal(dashboard.phase.textContent,'비행 중');assert.equal(dashboard.mode.textContent,'');
  // Down after that flight it has arrived, though the day still has it before its departure; the next flight begins anew.
  flown={...flown,airborne:false};dashboard.show(uam({flight_phase:'gate_out'}));
  assert.equal(dashboard.phase.textContent,'도착');
  // The day's clock knows nothing of that flight: neither its share of the way nor its delay stands beside the arrival.
  const day={state:{aircraft_id:'uam1',flight_id:'FPL1',phase:'gate_out',adherence:{progress:0,remaining_s:420,delay_s:352}},
    flight:{origin_name:'수서',destination_name:'잠실'}};
  dashboard.setMission(day);
  assert.deepEqual([dashboard.progress.hidden,dashboard.eta.textContent,dashboard.timing.textContent],[true,'','']);
  assert.equal(dashboard.routeTo.textContent,'잠실','from where to where stays');
  dashboard.show(uam({entity_id:'uam2',flight_phase:'gate_out'}));
  assert.equal(dashboard.phase.textContent,'출발 준비','another aircraft that has not flown');
  flown=null;dashboard.show(uam());
  assert.match(battery(),/91/,'given back to the day, the day says it again');
  dashboard.setMission(day);
  assert.equal(dashboard.progress.hidden,false);assert.match(dashboard.eta.textContent,/착륙까지 7분/);assert.notEqual(dashboard.timing.textContent,'');
  // The bar has the views of the flight in the middle: the strip does not offer them a second time.
  barred=true;dashboard.show(uam());
  assert.equal(dashboard.buttons.follow.getAttribute('data-in-bar'),'true');
  // In the seat it folds to its line, and comes back as it was.
  dashboard.setMinimised(false);dashboard.setSeated(true);assert.equal(dashboard.minimised,true);
  dashboard.setSeated(false);assert.equal(dashboard.minimised,false);
  dashboard.setMinimised(true);dashboard.setSeated(true);dashboard.setSeated(false);assert.equal(dashboard.minimised,true,'folded before, folded after');
  dashboard.destroy();
});

test('an aircraft of a day keeps its views in the bar when it is flown by hand, and the strip its own buttons',()=>{
  const document={...fakeDocument,body:new FakeElement('body')},bar=new FakeElement('div'),told=[];
  const dashboard=new AircraftDashboard({document,supportsCamera:()=>false,cockpitReady:()=>true,following:()=>true,
    fleetSummary:()=>true,onFleet:entity=>{told.push(entity?.entity_id??null);return entity?bar:null;},viewsInBar:()=>told.at(-1)!==null,actions:{}});
  const cabin=new FakeElement('div'),display=new FakeElement('div');
  dashboard.setControls(null,{view:cabin,display});
  dashboard.show(uam());
  assert.equal(dashboard.fleetId,'uam1');assert.ok(bar.children.includes(cabin),'watched, the cabin stands in the bar with the other views');
  dashboard.manualToolbar=new FakeElement('div');dashboard.setSeated(true);dashboard.show(uam());
  assert.equal(told.at(-1),'uam1','the bar still has the aircraft');
  assert.equal(dashboard.fleetId,null);assert.equal(dashboard.menus[0].getAttribute('data-in-bar'),'true');
  assert.ok(dashboard.viewExtra.children.includes(cabin),'the places in the cabin are under 기내 of the strip');
  assert.equal(dashboard.minimised,true,'folded in the seat');
  dashboard.setSeated(false);assert.equal(dashboard.minimised,false);
  dashboard.manualToolbar=null;dashboard.show(uam());assert.equal(dashboard.fleetId,'uam1','given back, it is watched again');
  dashboard.hide();assert.equal(told.at(-1),null,'and gone it leaves the bar');
  dashboard.destroy();
});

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
  assert.equal(difference('최고 속도',38.2,34.94),'-3.3 m/s');assert.equal(difference('최고 속도',35,35.04),'0.0 m/s');
  // 306 m and 305 m stand there, so the difference is 1 m whatever lies behind the point.
  assert.equal(difference('최고 고도',305.6,305.4),'-1 m');assert.equal(difference('최고 고도',300,312),'+12 m');
  assert.equal(difference('착륙 시 배터리',78.84,74.2),'-4.6 %');
  assert.equal(difference('공중 비행 시간',465.6,667.4),'+3:21');assert.equal(difference('총시간',754,754.3),'0:00');
  assert.equal(difference('비행 거리',5251,14012),'+8.76 km');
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

test('비행 조건 draws the route with the ports beside it, a name never under the route or on another name',()=>{
  const document=fakeDocument,port=(id,name,longitude,latitude)=>({id,name,longitude,latitude});
  const plan={departure:{vertiport:'A',name:'가'},arrival:{vertiport:'B',name:'나'},
    legs:[{stage:'cruise',path:[[127,37.5,300],[127.1,37.5,300]]}]};
  // One port just above the route: its name cannot stand below it. One far below: it can.
  const picture=routePicture(document,{plan,ports:[port('C','위쪽',127.05,37.503),port('D','아래쪽',127.03,37.485)],frame:{width:700,height:220},label:'지도'});
  assert.ok(picture);
  const names=picture.root.querySelectorAll('.pf-port').map(group=>({
    dot:Number(group.children[0].getAttribute('cy')),text:group.children[1]&&Number(group.children[1].getAttribute('y')),x:group.children[1]?.getAttribute('text-anchor')}));
  assert.equal(names.length,2);
  assert.ok(names[0].text<=names[0].dot+4,'above or beside, off the route');
  assert.ok(names[1].text>names[1].dot+10&&names[1].x==='middle','below, where nothing lies');
  assert.equal(routePicture(document,{plan:null,ports:[],frame:{width:700,height:220}}),null);
});

test('비행 조건 draws the routes and the way of the flight along their curves',()=>{
  const document=fakeDocument,east=metres=>127+metres/(111320*Math.cos(37.5*Math.PI/180)),north=metres=>37.5+metres/111320;
  const corner=[[east(0),north(0),300],[east(6000),north(0),300],[east(6000),north(6000),300]],place=(id,[longitude,latitude])=>({id,longitude,latitude});
  const network={nodes:corner.map((point,i)=>place('N'+i,point)),fatos:[],links:[{id:'a',from:'N0',to:'N1'},{id:'b',from:'N1',to:'N2'}]};
  const plan={departure:{vertiport:'A',name:'가'},arrival:{vertiport:'B',name:'나'},legs:[{stage:'cruise',kind:'air',start_s:0,end_s:100,duration_s:100,distance_m:12000,speed_mps:60,path:corner}]};
  const picture=routePicture(document,{plan,network,frame:{width:700,height:420},label:'지도'}),line=picture.root.querySelector('.pf-route').getAttribute('points').split(' ').map(point=>point.split(',').map(Number));
  assert.ok(line.length>15);
  const [from,to]=[line[0],line.at(-1)],metre=(to[0]-from[0])/6000,nearest=Math.min(...line.map(([x,y])=>Math.hypot(x-to[0],y-from[1])));
  assert.ok(Math.abs(nearest-2000*(Math.SQRT2-1)*metre)<.5);
  const lanes=picture.root.querySelector('.pf-lanes').getAttribute('d'),radius=(2000*metre).toFixed(1);
  assert.equal(lanes.split(`A${radius} ${radius} `).length,3,'each of the two links has half of the curve');
  // The marker runs along the drawn line.
  picture.show(50);const marker=picture.root.querySelector('.pf-marker'),at=[Number(marker.getAttribute('cx')),Number(marker.getAttribute('cy'))];
  assert.ok(Math.hypot(at[0]-to[0],at[1]-from[1])>nearest-.5);
});
