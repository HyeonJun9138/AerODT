import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {emptyDesign,addItem,addLink,moveItem,removeItem,updateItem,hitTest,nextId,boundsOf,dimensionsFor,countsOf,snap,History,linked}
  from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_model.js';
import {positionsAt,replayMoment,clock} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/playback.js';
import {VertiportStudio} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js';
import {sceneOf,project,viewOf,aimOf,DEFAULT_CAMERA,VIEWS,framePoints,halfAngles,abovePitch,DECK_CLEARANCE_M}
  from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/deck_view3d.js';
import {hourlyChart,usageBars,limitBars,gantt,money,duration} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/studio_charts.js';
import {StageRail} from '../../../platform/web/shell/stage_rail.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');

function tee(){
  let d=emptyDesign('T');
  d=addItem(d,'fato',0,40).design;d=addItem(d,'stand',-20,0).design;d=addItem(d,'stand',20,0).design;d=addItem(d,'node',0,0).design;
  d=addLink(d,'F1','J1').design;d=addLink(d,'J1','G1').design;d=addLink(d,'J1','G2').design;
  return d;
}

test('a drawing is edited by value: ids count up, links follow their ends, edits never mutate',()=>{
  const start=emptyDesign(),one=addItem(start,'fato',10.004,20);
  assert.equal(start.fatos.length,0,'the earlier design is untouched');
  assert.deepEqual([one.id,one.design.fatos[0].x,one.design.fatos[0].role],['F1',10,'both']);
  const d=tee();
  assert.deepEqual(countsOf(d),{fatos:1,stands:2,nodes:1,links:3,chargers:2});
  assert.equal(nextId(d,'stand'),'G3');assert.equal(nextId(d,'link'),'E4');
  assert.equal(addLink(d,'J1','F1').id,null,'two points are linked once, whichever way');
  assert.equal(addLink(d,'G1','G1').id,null);assert.ok(linked(d,'G2','J1'));
  const moved=moveItem(d,'G1',-25.5,3);
  assert.deepEqual([moved.stands[0].x,moved.stands[0].y,d.stands[0].x],[-25.5,3,-20]);
  const cut=removeItem(d,'J1');
  assert.equal(cut.nodes.length,0);assert.equal(cut.links.length,0,'links to a removed point go with it');
  assert.equal(removeItem(d,'E2').links.length,2);
  assert.equal(updateItem(d,'F1',{role:'landing'}).fatos[0].role,'landing');
  // The FATO placed after the stands faces away from them by default.
  assert.equal(d.fatos[0].approach_deg,0);
  assert.equal(snap(12.4,1),12);assert.equal(snap(12.4,0),12.4);
});

test('what is under the pointer: nodes first, then pads, then links',()=>{
  const d=tee(),dims=dimensionsFor(12);
  assert.equal(hitTest(d,0.5,0.5).id,'J1');
  assert.equal(hitTest(d,-20,5).id,'G1');
  assert.equal(hitTest(d,0,40-dims.fato_radius_m+.5).id,'F1');
  assert.equal(hitTest(d,0,22).id,'E1','between the pad and the junction is the link');
  assert.equal(hitTest(d,60,60),null);
  const box=boundsOf(d,dims);
  assert.ok(box[0]<-20-dims.gate_radius_m&&box[3]>40+dims.fato_radius_m);
  assert.deepEqual(boundsOf(emptyDesign()),[-30,-30,30,30]);
});

test('undo and redo walk whole designs; a drag is one step',()=>{
  const first=emptyDesign(),history=new History(first);
  const second=addItem(first,'stand',0,0).design;history.commit(second);
  // Frames of a drag replace the present without adding steps.
  history.preview(moveItem(second,'G1',3,0));history.preview(moveItem(second,'G1',6,0));
  const dragged=history.present;history.preview(second);history.commit(dragged);
  assert.equal(history.past.length,2);
  assert.equal(history.undo().stands[0].x,0);assert.equal(history.undo().stands.length,0);assert.equal(history.canUndo,false);
  assert.equal(history.redo().stands[0].x,0);assert.equal(history.redo().stands[0].x,6);assert.equal(history.canRedo,false);
  history.undo();history.commit(addItem(history.present,'node',1,1).design);
  assert.equal(history.canRedo,false,'a new edit drops the redo branch');
});

const result={design:tee(),operations:{landing_s:60,takeoff_s:45,taxi_speed_mps:2},timeline:{window_s:7200,flights:[
  {aircraft:'A001',stand:'G1',arrival_fato:'F1',landing_s:0,taxi_in_s:60,at_stand_s:90,ready_s:300,taxi_in_nodes:['F1','J1','G1'],
    departure_fato:'F1',taxi_out_s:320,takeoff_s:350,airborne_s:395,taxi_out_nodes:['G1','J1','F1']},
  {aircraft:'A002',stand:'G2',arrival_fato:'F1',landing_s:100,taxi_in_s:160,at_stand_s:190,ready_s:400,taxi_in_nodes:['F1','J1','G2']}]}};

test('replay places each aircraft from the schedule and the drawn links',()=>{
  const at=t=>Object.fromEntries(positionsAt(result,t).map(a=>[a.id,a]));
  assert.deepEqual([at(30).A001.state,at(30).A001.x,at(30).A001.height],['landing',0,.5]);
  assert.ok(at(0).A001.y>at(30).A001.y&&at(30).A001.y>40,'fly in from the approach side');
  const taxi=at(70).A001;            // 10 s at 2 m/s down the 40 m link
  assert.deepEqual([taxi.state,taxi.x,taxi.y,taxi.heading],['taxi_in',0,20,180]);
  assert.equal(at(85).A001.x,-10,'then along the second link towards G1');
  assert.deepEqual([at(85).A001.linkFrom,at(85).A001.linkTo],['J1','G1']);
  assert.deepEqual([at(200).A001.state,at(200).A001.ready,at(310).A001.ready],['stand',false,true]);
  assert.equal(at(330).A001.state,'taxi_out');assert.equal(at(360).A001.state,'takeoff');
  assert.ok(at(390).A001.y>at(360).A001.y&&at(390).A001.height>at(360).A001.height,'climb out along the departure bearing');
  assert.equal(at(400).A001,undefined,'gone once airborne');
  assert.equal(at(5000).A002.state,'stand','an aircraft with no departure yet stays on its stand');
  assert.equal(clock(3725),'01:02:05');
});

test('requests appear in the air before clearance, land continuously and wait on the pad until taxi',()=>{
  const delayed={...result.timeline.flights[0],requested_s:10,landing_s:40,taxi_in_s:110,at_stand_s:140};
  const pending={aircraft:'A003',requested_s:20,landing_s:null,at_stand_s:null,arrival_fato:null};
  const replay={...result,timeline:{flights:[delayed,pending]}};
  assert.deepEqual(positionsAt(replay,9),[]);
  const before=positionsAt(replay,39.999);
  assert.deepEqual(before.map(a=>a.state),['holding','holding']);
  assert.ok(Math.hypot(before[0].x-before[1].x,before[0].y-before[1].y)>=replay.design.vehicle_d_m);
  const cleared=positionsAt(replay,40).find(a=>a.id==='A001');
  assert.equal(cleared.state,'landing');assert.equal(cleared.height,1);
  assert.ok(Math.hypot(cleared.x-before[0].x,cleared.y-before[0].y)<.01);
  const onPad=positionsAt(replay,102).find(a=>a.id==='A001');
  assert.deepEqual([onPad.state,onPad.facility,onPad.x,onPad.y,onPad.height],['pad','F1',0,40,0]);
  assert.equal(positionsAt(replay,400).find(a=>a.id==='A003').state,'holding');
});

test('FATO status follows the committed taxi reservation and the separation interval',()=>{
  const f={...result.timeline.flights[0],arrival_fato_clear_s:78,departure_fato_reserved_s:320,departure_fato_clear_s:410};
  const replay={...result,timeline:{flights:[f]}};
  const padAt=t=>replayMoment(replay,t).pads.get('F1')?.state;
  assert.equal(padAt(70),'clearing');assert.equal(padAt(78),undefined);
  assert.equal(padAt(319),undefined);assert.equal(padAt(320),'outbound');
  assert.equal(padAt(350),'takeoff');assert.equal(padAt(399),'clearing');assert.equal(padAt(410),undefined);
});

test('120× playback reaches the configured final second, then replays from the start',()=>{
  const studio=Object.create(VertiportStudio.prototype), frames=[];
  Object.assign(studio,{document:fakeDocument,result:{timeline:{window_s:86400}},mode:'analysis',stale:false,
    window:{requestAnimationFrame:fn=>{frames.push(fn);return frames.length;}},
    play:{t:86339,speed:30,playing:false},playbar:new FakeElement('div'),
    button:()=>new FakeElement('button'),showMoment(){},
    seg(items,selected,onSelect){assert.ok(items.some(([v])=>v===120));this.selectRate=onSelect;return new FakeElement('div');}});
  studio.renderPlaybar();studio.selectRate(120);studio.startPlayback();
  frames.shift()(0);frames.shift()(500);assert.equal(studio.play.t,86399);
  frames.shift()(1000);assert.equal(studio.play.t,86400);assert.equal(studio.play.playing,false);
  assert.equal(studio.play.frame,null);assert.equal(clock(studio.play.t),'24:00:00');
  studio.startPlayback();assert.equal(studio.play.t,0);
});

test('a day-long queue supports late and backward seeks and retains every unserved request',()=>{
  const pending=Array.from({length:14400},(_,i)=>({aircraft:`Q${i}`,requested_s:i*6,landing_s:null,at_stand_s:null}));
  const day={...result,timeline:{window_s:86400,flights:[...result.timeline.flights,...pending]}};
  const last=replayMoment(day,86400);
  assert.equal(last.waiting.length,14400);assert.equal(last.waiting.at(-1).aircraft,'Q14399');
  assert.equal(last.aircraft.filter(a=>a.state==='holding').length,3);
  const early=replayMoment(day,12);
  assert.deepEqual(early.waiting.map(f=>f.aircraft),['Q0','Q1','Q2']);
  assert.equal(replayMoment(day,86394).waiting.length,14400);
});

test('a full-day occupancy chart keeps a legible time axis and bounded SVG element count',()=>{
  const doc={...fakeDocument,createElementNS:(ns,tag)=>new FakeElement(tag)};
  const flights=Array.from({length:2000},(_,i)=>({...result.timeline.flights[0],aircraft:`F${i}`,landing_s:i*40,taxi_in_s:i*40+10}));
  const chart=gantt(doc,{...result,timeline:{window_s:86400,flights}});
  assert.ok(chart.querySelectorAll('.vs-chart-rule').length<=20);
  assert.ok(chart.children.length<250);
  assert.match(chart.getAttribute('aria-label'),/24시간/);
});

test('the 3D scene has the deck, every pad and both flight arrows, and projects inside the view',()=>{
  const d=updateItem(tee(),'G1',{charger:false}),items=sceneOf(d,{aircraft:[{id:'A1',x:0,y:40,heading:0,state:'landing',height:1}],selected:'F1'});
  const roles=items.map(item=>item.role).filter(Boolean);
  for(const role of ['ground','deck','taxiway','fato','stand','tlof','approach','departure','aircraft','shadow'])assert.ok(roles.includes(role),role);
  assert.equal(items.filter(item=>item.role==='stand').length,2);
  assert.equal(items.filter(item=>item.role==='charger').length,5,'one box (five faces) for the one charger');
  assert.ok(items.find(item=>item.role==='fato').selected);
  assert.deepEqual(items.filter(item=>item.kind==='label').map(item=>item.text).sort(),['F1','G1','G2']);
  const view=viewOf(d,400,300);
  for(const item of items.filter(i=>i.role==='deck'||i.role==='fato'))for(const point of item.points){
    const [x,y]=project(point,DEFAULT_CAMERA,view);
    assert.ok(x>0&&x<400&&y>0&&y<300,'the deck fits the canvas');
  }
  // Looking straight down, north is up and east is right.
  const down={yaw:0,pitch:90,zoom:1},[cx,cy]=project(view.centre,down,view),[ex]=project([view.centre[0]+10,view.centre[1],view.centre[2]],down,view);
  const [,ny]=project([view.centre[0],view.centre[1]+10,view.centre[2]],down,view);
  assert.ok(ex>cx&&ny<cy);
  assert.equal(sceneOf({...d,style:'rooftop',deck_height_m:40}).filter(i=>i.role==='building').length,5);
});

test('charts are built from the result as it came',()=>{
  const doc={...fakeDocument,createElementNS:(ns,tag)=>new FakeElement(tag)};
  const hourly=hourlyChart(doc,[{hour:0,arrivals:8,departures:4,movements:12},{hour:1,arrivals:7,departures:8,movements:15}]);
  assert.match(hourly.getAttribute('aria-label'),/가장 많은 시간 15회/);
  assert.equal(hourly.querySelectorAll('.vs-bar-arrival').length,2);
  const usage=usageBars(doc,[{id:'F1',utilization:.9},{id:'G1',utilization:.3}],{note:row=>row.id});
  assert.equal(usage.children.length,2);
  assert.equal(usage.children[0].querySelector('.vs-usage__fill').dataset.level,'high');
  assert.equal(usage.children[1].querySelector('.vs-usage__value').textContent,'30%');
  const limits=limitBars(doc,{turnarounds_per_hour:{fato:26.7,stand:14.5},limiting:'stand'},14.2);
  assert.deepEqual(limits.children.map(row=>row.dataset.state??''),['','limiting','achieved']);
  const chart=gantt(doc,result);
  assert.equal(chart.querySelectorAll('.vs-gantt-landing').length,2);assert.equal(chart.querySelectorAll('.vs-gantt-takeoff').length,1);
  assert.equal(chart.querySelectorAll('.vs-gantt-wait').length,2,'time on the stand after ready is shown as waiting');
  chart.setTime(3600);
  assert.equal(money(1234567),'1,234,567원');assert.equal(duration(125),'2분 5초');assert.equal(duration(45),'45초');
});

test('a locked stage item is listed but opens nothing, and a solution can leave the library out',()=>{
  const list=new FakeElement('ul'),buttons=new Map();
  for(const id of ['vertiport','simulation','library']){
    const b=new FakeElement('button');b.id=`mode-${id}`;b.setAttribute('id',`mode-${id}`);b.className='rail-button';b.append(new FakeElement('span'));
    const li=new FakeElement('li');li.append(b);list.append(li);buttons.set(id,b);
  }
  let planned=0;
  const rail=new StageRail({document:fakeDocument,list,existing:id=>buttons.get(id)??null,onHome(){},onPlanned(){planned++;}});
  const nodes=rail.apply({id:'design_analysis',label:'OpsSim',library:false,stages:[{id:'design',label:'설계',items:[
    {id:'vertiport',label:'버티포트',opens:'vertiport',state:'ready',icon:'vertiport'},
    {id:'simulation',label:'비행, 운항',opens:'simulation',state:'locked',icon:'play'}]}]});
  const shown=nodes.map(node=>node.querySelector?.('.rail-button')).filter(Boolean);
  assert.deepEqual(shown.map(b=>b.id),['mode-home','mode-vertiport','mode-locked-simulation']);
  const locked=shown[2];
  assert.equal(locked.disabled,true);assert.equal(locked.dataset.state,'locked');assert.match(locked.title,/준비 중/);
  assert.equal(locked.onclick,undefined,'a locked item has no action at all');
  assert.equal(buttons.get('vertiport').dataset.workLabel,'OpsSim / 버티포트');
  assert.equal(planned,0);
  // Applying another solution brings the real buttons back and drops the locked stand-in.
  const again=rail.apply({id:'operations_twin',label:'운용 트윈',stages:[{id:'now',label:'현재',items:[{id:'simulation',label:'비행',opens:'simulation',state:'ready'}]}]});
  assert.deepEqual(again.map(node=>node.querySelector?.('.rail-button')?.id).filter(Boolean),['mode-home','mode-simulation','mode-library']);
});

// A document whose elements take listeners, as the drawing and the 3D canvas attach theirs.
const listeningDocument={...fakeDocument,
  createElement(tag){const node=new FakeElement(tag);node.addEventListener=()=>{};node.removeEventListener=()=>{};return node;},
  createElementNS(_namespace,tag){const node=new FakeElement(tag);node.addEventListener=()=>{};node.removeEventListener=()=>{};return node;}};

test('in the studio frame the drawing fills the page: the bar holds the document, the modes, the state and the action; the panels float and shut',()=>{
  // The studio shell's frame (shell/studio_shell.js): two slots in its one bar, and scene().
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  host.studioFrame={views,tools,key:'vertiport',scene:()=>{scene++;}};
  const s=new VertiportStudio({document:listeningDocument,window:{},host,api:{},realScene:false});
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.vs-bar'),null,'no second bar inside the page');
  // Beside the title: the name, ▾ (열기 · 새로 만들기), 저장, 프리셋 (the installed vertiports) and the four modes.
  const doc=views.querySelector('.vs-doc');
  assert.deepEqual(doc.children,[s.nameInput,s.newButton,s.saveButton,s.presetButton]);
  assert.equal(s.newButton.getAttribute('aria-haspopup'),'dialog');assert.equal(s.newPanel.hidden,true);
  assert.deepEqual(views.querySelector('.vs-modes').children.map(button=>button.getAttribute('title')),['배치 설계','운영 설정','분석','터미널']);
  // At the end: the panels' buttons, the state and the checks, "?", the one action.
  const toggles=tools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(button=>button.title),['3D 미리보기','버티포트','3D 재생','분석 결과','재생']);
  const end=tools.querySelector('.vs-frame__tools');
  for(const part of [s.checkChip,s.helpButton])assert.ok(end.children.includes(part));
  // The sentence of the state stands in a room that gives way first, so 프리셋 never slides under the modes.
  assert.deepEqual(end.querySelector('.vs-status-room').children,[s.status]);
  assert.ok(tools.querySelector('.vs-frame__primary').children.includes(s.runButton));
  // 배치 설계 shows its own two panels, open at first; the analysis' set and its buttons are away.
  assert.deepEqual([s.layoutPanels.group.hidden,s.analysisPanels.group.hidden,s.analysisPanels.root.hidden],[false,true,true]);
  assert.deepEqual(['preview','inspector'].map(id=>s.layoutPanels.isOpen(id)),[true,true]);
  assert.equal(s.inspectorPanel.head.querySelector('.adt-float__title').textContent,'버티포트 전체');
  assert.equal(s.inspector.querySelector('.vs-inspector__head'),null,'the panel\'s head names it; the body does not again');
  toggles[0].click();assert.equal(s.layoutPanels.isOpen('preview'),false);
  toggles[0].click();assert.equal(s.layoutPanels.isOpen('preview'),true);
  // With the 3D as the scene, its preview panel and that panel's button go; back on the drawing they return.
  s.setStage('scene');
  assert.deepEqual([s.layoutPanels.panels.get('preview').toggle.hidden,s.layoutPanels.isOpen('preview')],[true,false]);
  assert.equal(s.wrap3d.parent,s.stage3d);
  s.setStage('plan');assert.equal(s.layoutPanels.isOpen('preview'),true);assert.equal(s.wrap3d.parent,s.previewBox);
  // 운영 설정 has no panels: the form stands on the page itself.
  s.setMode('operate');
  assert.deepEqual([s.layoutPanels.root.hidden,s.analysisPanels.root.hidden,s.divider.hidden],[true,true,true]);
  assert.equal(s.operatePane.parent,s.page);
  // 분석 before any result: its results panel only; no replay to control.
  s.setMode('analysis');
  assert.deepEqual([s.analysisPanels.group.hidden,s.layoutPanels.group.hidden],[false,true]);
  assert.deepEqual(['replay3d','results','transport'].map(id=>s.analysisPanels.panels.get(id).toggle.hidden),[true,false,true]);
  assert.match(s.analysisPane.textContent,/분석 결과 없음/);
  s.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0],'leaving takes its parts out of the bar');
});

test('the 3D frames the deck in a tall box as in a wide one, and never looks at it from under the deck',()=>{
  // Cesium's fov spans the longer side: a tall box has the full angle up and a narrower one across.
  const tall=halfAngles(300,600),wide=halfAngles(600,300),t=Math.tan(Math.PI/6);
  assert.ok(Math.abs(tall.up-t)<1e-12&&Math.abs(tall.across-t/2)<1e-12);
  assert.ok(Math.abs(wide.across-t)<1e-12&&Math.abs(wide.up-t/2)<1e-12);
  const d={...updateItem(tee(),'F1',{approach_deg:270,departure_deg:90}),style:'rooftop',deck_height_m:40};
  const points=framePoints(d);
  for(const [width,height] of [[300,600],[300,900],[400,300],[1200,400]])for(const v of Object.values(VIEWS)){
    const camera={yaw:v.heading,pitch:-v.pitch,zoom:1},view=viewOf(d,width,height,{camera});
    for(const p of points){
      const [x,y,depth]=project(p,camera,view);
      assert.ok(x>0&&x<width&&y>0&&y<height&&view.range+depth>0,`${v.label} ${width}×${height}`);
    }
    // At the framing distance the camera is above the deck in every preset.
    const pitch=Math.max(camera.pitch,abovePitch(view.centre[2],view.range,40+DECK_CLEARANCE_M));
    assert.ok(view.centre[2]+view.range*Math.sin(pitch*Math.PI/180)>=40+DECK_CLEARANCE_M-1e-9,`${v.label} ${width}×${height} above`);
  }
  // Zoomed close from the side, the camera tilts down just enough to stay over the deck's surface.
  const close=abovePitch(37.75,10,42);
  assert.ok(close>9&&Math.abs(37.75+10*Math.sin(close*Math.PI/180)-42)<1e-9);
  assert.equal(abovePitch(18,200,3),Math.asin(-15/200)*180/Math.PI,'far off and high up, nothing changes');
  const scene=read('solutions/aam/integrated_operations/ui/vertiport_studio/deck_scene3d.js');
  // The point it looks at may be set off for the panels (at most |shift.y| pixels' worth lower): the guard counts that.
  assert.match(scene,/abovePitch\(centre\[2\]-Math\.abs\(sy\)\*metres,range,this\.height\(\)\+DECK_CLEARANCE_M\)/,'the real 3D keeps the camera over the deck');
  const css=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css');
  assert.doesNotMatch(css,/aspect-ratio:\s*4\s*\/\s*3/,'the box takes its natural size in its panel');
  assert.match(css,/\.studio-shell__tools:has\(\.vs-frame__tools\)\{flex:0 999 auto;min-width:min-content\}/);
  assert.match(css,/\.vs-status-room\{display:grid;grid-template-columns:minmax\(24px,max-content\)/);
});

test('the 3D as the scene frames the built deck into what the panels leave, and turns about its middle there',()=>{
  const d={...updateItem(tee(),'F1',{approach_deg:270,departure_deg:90}),style:'rooftop',deck_height_m:40};
  // The vertiport the map would draw stands wider than the pads: its deck edge is framed too.
  const built={bounds_m:{min:[-70,-40],max:[70,60]}},framed=framePoints(d,false,built);
  assert.ok(framed.some(p=>p[0]===-70&&p[1]===60)&&framed.some(p=>p[0]===70&&p[1]===-40),'the built deck\'s corners are in the frame');
  assert.equal(framePoints(d,false,{bounds_m:{min:[NaN,0],max:[1,1]}}).length,framePoints(d).length,'a layout without bounds adds nothing');
  // Nothing covered: the same view as before, set off by nothing.
  const plain=viewOf(d,800,500,{camera:{yaw:35,pitch:32,zoom:1}}),same=viewOf(d,800,500,{camera:{yaw:35,pitch:32,zoom:1},cover:null});
  assert.deepEqual([plain.range,plain.shift],[same.range,{x:0,y:0}]);
  assert.deepEqual(aimOf(plain,{yaw:35,pitch:32}),plain.centre);
  // The results at the right, the replay at the foot, the scene's tools row on top: every framed point lands in the rest.
  const cover={left:0,right:384,top:60,bottom:124};
  for(const [width,height] of [[1032,668],[1672,1028],[900,700]])for(const v of Object.values(VIEWS)){
    const camera={yaw:v.heading,pitch:-v.pitch,zoom:1},view=viewOf(d,width,height,{camera,points:framed,cover});
    assert.deepEqual(view.shift,{x:-192,y:-32});
    const aimed={...view,centre:aimOf(view,camera)};
    for(const p of framed){
      const [x,y,depth]=project(p,camera,aimed);
      assert.ok(x>cover.left&&x<width-cover.right&&y>cover.top&&y<height-cover.bottom&&view.range+depth>0,`${v.label} ${width}×${height}`);
    }
    // The deck's middle stands in the middle of what is left.
    const [cx,cy]=project(view.centre,camera,aimed);
    assert.ok(Math.abs(cx-(width-cover.right)/2)<1e-6&&Math.abs(cy-(cover.top+(height-cover.bottom))/2)<1e-6,`${v.label} middle`);
  }
  // Never more than half the box each way is given up.
  assert.deepEqual(viewOf(d,600,400,{cover:{left:0,right:500,top:0,bottom:0}}).shift,{x:-150,y:0});
  const studio=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js');
  assert.match(studio,/cover3d\(\)\{[^}]*stageView==='scene'/,'only the 3D that is the scene is covered; a panel\'s 3D is not');
  assert.match(studio,/refit\(\)\{this\.plan\?\.refit\?\.\(\);this\.view3d\?\.setCover\?\.\(this\.cover3d\(\)\);\}/,'a panel opened or closed refits the 3D too');
});

test('the studio is wired into the page: stylesheet, the studio shell, a lazily loaded page',()=>{
  const html=read('platform/web/index.html'),app=read('platform/web/app.js');
  assert.match(html,/vertiport_studio\/vertiport_studio\.css/);
  assert.match(html,/<div id="studio-shell" class="adt-ambient" hidden>/);
  assert.doesNotMatch(html,/id="mode-vertiport"/,'the studio is not a rail item of the globe workspace');
  assert.match(app,/vertiport:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/vertiport_studio\/vertiport_studio\.js/);assert.match(app,/\n\s*vertiport:host=>pageModules\.vertiport\(\)/);
  const studio=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js');
  assert.doesNotMatch(studio,/localStorage|sessionStorage|setInterval/,'the studio keeps nothing in the browser and polls nothing');
  assert.match(studio,/const BASE='\/api\/v1\/vertiport-studio'/);
  const css=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css');
  assert.match(css,/:root\[data-theme="light"\] \.vs-root\{/);
});

// ---- 2026-12-09 sound plan, table 10.9 ---------------------------------------------------------------------------
// What the studio asks to be heard arrives at its document as events (shell/sound/cue.js); what a press makes by
// itself is written on the button (shell/sound/press_cues.js). `heard` empties as it is read.
function listening(base=fakeDocument){
  const events=[];class Heard{constructor(type,init){this.detail=init?.detail;}}
  const document={...base,defaultView:{CustomEvent:Heard},dispatchEvent:event=>{events.push(event.detail);return true;}};
  return {document,events,heard:()=>events.splice(0).map(detail=>detail.kind)};
}

test('on the drawing a pad put down, copied or taken away is heard; nudging, undoing and joining points are not',async()=>{
  const {PlanView}=await import('../../../solutions/aam/integrated_operations/ui/vertiport_studio/plan_view.js');
  const {document,heard}=listening(listeningDocument);
  const plan=new PlanView({document,host:new FakeElement('div'),history:new History(emptyDesign())});
  const key=(name,more={})=>plan.onKey({key:name,preventDefault(){},stopPropagation(){},...more});
  // The board is 800 by 600 at six pixels a metre, its middle the origin.
  const click=x=>{plan.pointerDown({button:0,pointerId:1,clientX:400+6*x,clientY:300});plan.pointerUp({clientX:400+6*x,clientY:300});};
  plan.setTool('fato');click(0);
  assert.deepEqual([plan.design.fatos.length,heard()],[1,['ui.place']]);
  key('d',{ctrlKey:true});
  assert.deepEqual([plan.design.fatos.length,plan.selected,heard()],[2,'F2',['ui.place']],'a copy is put down too');
  plan.setTool('select');key('ArrowRight');key('z',{ctrlKey:true});key('y',{ctrlKey:true});
  assert.deepEqual(heard(),[],'moved, undone and done again: seen, not heard');
  key('Delete');
  assert.deepEqual([plan.design.fatos.length,heard()],[1,['ui.remove']]);
  key('Delete');assert.deepEqual(heard(),[],'nothing chosen, nothing taken away');
  plan.setTool('link');click(17);click(33);
  assert.deepEqual([plan.design.nodes.length,plan.design.links.length,heard()],[2,1,['ui.place','ui.place']],'a junction on empty ground is a point put down');
  click(17);
  assert.deepEqual([plan.design.nodes.length,heard()],[2,[]],'two points that are there are only joined');
  plan.destroy?.();
});

test('the studio is heard when a drawing stops passing, when it is saved or cannot be, and when a pad is taken away from its tools',async()=>{
  const {document,heard}=listening(listeningDocument);
  const wrong=[{level:'error',code:'x',message:'오류',ids:[]}],warned=[{level:'warning',code:'w',message:'주의',ids:[]}];
  let answer=[],refuse=false;
  const api={check:async()=>({checks:answer}),studies:async()=>({studies:[]}),update:async()=>({study:{id:'S1'}}),
    create:async()=>{if(refuse)throw new Error('저장 거절');return {study:{id:'S1'}};}};
  const s=new VertiportStudio({document,window:{},host:new FakeElement('div'),api,realScene:false,setTimer:()=>0,clearTimer(){}});
  s.load(tee(),[]);
  answer=wrong;await s.runCheck();await s.runCheck();
  assert.deepEqual(heard(),['ui.deny'],'once, not again while it stays wrong');
  answer=warned;await s.runCheck();assert.deepEqual(heard(),[],'a warning still passes');
  answer=wrong;await s.runCheck();assert.deepEqual(heard(),['ui.deny'],'wrong again after passing');
  s.load(tee(),wrong);await s.runCheck();assert.deepEqual(heard(),[],'opened wrong, it has not changed');
  s.load(emptyDesign(),[]);await s.runCheck();assert.deepEqual(heard(),[],'a blank sheet starts from its first answer');
  s.load(tee(),[]);
  await s.save();
  assert.deepEqual([s.status.textContent,heard()],['저장됨',['ui.on']]);
  refuse=true;s.studyId=null;await s.save();
  assert.deepEqual(heard(),['ntf.error']);
  s.selected='G1';s.removeSelected();
  assert.deepEqual([s.design.stands.length,heard()],[1,['ui.remove']]);
  s.removeSelected();s.selected='nothing';s.removeSelected();
  assert.deepEqual(heard(),[],'nothing chosen or nothing there, nothing heard');
  s.destroy();
});

test('an analysis is heard arriving, with the time it took and before its panel opens; one overtaken by an edit or failed is not',async()=>{
  const {document,events}=listening();
  const studio=Object.create(VertiportStudio.prototype),design=tee(),order=events;
  Object.assign(studio,{document,history:{present:design},operations:{},fees:{},runButton:{},root:{dataset:{}},play:{t:5},
    api:{analyze:async()=>({checks:[]})},say(){},fail(){},stopPlayback(){},setMode(){},renderAnalysis(){},renderChecks(){},
    analysisPanels:{isOpen:()=>false,set:(id,open)=>order.push(`panel ${id} ${open}`)}});
  await studio.analyze();
  assert.equal(order.length,2);assert.equal(order[0].kind,'ntf.done');assert.equal(order[1],'panel results true');
  assert.ok(order[0].elapsedMs>=0&&order[0].elapsedMs<3000,'a run over at once is acknowledged, not celebrated (the player decides by this)');
  order.length=0;studio.api.analyze=async()=>{studio.operations={};return {checks:[]};};
  await studio.analyze();assert.deepEqual(order,[],'the inputs changed under it');
  studio.api.analyze=async()=>{throw new Error('x');};
  await studio.analyze();assert.deepEqual(order,[],'a failure is its notice');
});

test('the replay is a switch and its speeds a ladder: play and pause are heard, a replay that cannot start or runs out is not',()=>{
  const {document,heard}=listening();
  const studio=Object.create(VertiportStudio.prototype),frames=[];
  Object.assign(studio,{document,result:{timeline:{window_s:100}},mode:'analysis',stale:false,
    window:{requestAnimationFrame:fn=>{frames.push(fn);return frames.length;},cancelAnimationFrame(){}},
    play:{t:0,speed:30,playing:false},playbar:new FakeElement('div'),button:()=>new FakeElement('button'),showMoment(){}});
  studio.renderPlaybar();
  const ladder=studio.playbar.children.at(-1).children;
  assert.deepEqual(ladder.map(step=>[step.textContent,step.getAttribute('data-sound'),step.getAttribute('aria-pressed')]),
    [['1×','ui.step','false'],['10×','ui.step','false'],['30×','ui.step','true'],['60×','ui.step','false'],['120×','ui.step','false']]);
  studio.togglePlayback();studio.togglePlayback();
  assert.deepEqual(heard(),['ui.on','ui.off']);
  studio.stale=true;studio.togglePlayback();
  assert.deepEqual([studio.play.playing,heard()],[false,[]],'nothing to replay, nothing heard');
  studio.stale=false;studio.play.t=99;studio.togglePlayback();
  frames.at(-1)(0);frames.at(-1)(60000);
  assert.deepEqual([studio.play.playing,studio.play.t,heard()],[false,100,['ui.on']],'it ran out by itself, unheard');
});

test('the terminal floor is heard as the deck is: put down, taken away, play and pause as a switch, its speeds a ladder',async()=>{
  const {TerminalTycoon}=await import('../../../solutions/aam/integrated_operations/ui/vertiport_studio/terminal_tycoon.js');
  // The play button's word is its first child (terminal_tycoon.js renderPlaybar).
  const {document,heard}=listening({...fakeDocument,createElement:tag=>Object.defineProperty(new FakeElement(tag),'firstChild',{get(){return this.children[0]??null;}})});
  const tycoon=new TerminalTycoon({host:new FakeElement('div'),document,api:{},studio:{design:()=>({stands:[]})},
    window:{requestAnimationFrame:()=>1,cancelAnimationFrame(){},setTimeout:()=>0,clearTimeout(){}},
    toggles:new FakeElement('div'),primary:new FakeElement('div'),onStatus:()=>{}});
  assert.deepEqual(tycoon.speeds.children.map(step=>step.getAttribute('data-sound')),['ui.step','ui.step','ui.step','ui.step','ui.step']);
  tycoon.terminal={facilities:[],floor:{width_m:40,depth_m:30}};tycoon.renderSide=()=>{};
  tycoon.place('plant',[1,1]);
  const id=tycoon.terminal.facilities[0].id;
  assert.deepEqual([tycoon.selected,heard()],[id,['ui.place']]);
  tycoon.rotate(id);tycoon.update(id,{x:3});tycoon.back();tycoon.forward();
  assert.deepEqual(heard(),[],'turned, moved, undone: seen, not heard');
  tycoon.remove(id);tycoon.remove(null);
  assert.deepEqual([tycoon.terminal.facilities.length,heard()],[0,['ui.remove']]);
  tycoon.toggle();assert.deepEqual(heard(),[],'no run, no replay to start');
  tycoon.result={window_s:[0,100]};tycoon.toggle();tycoon.toggle();
  assert.deepEqual(heard(),['ui.on','ui.off']);
  tycoon.start_();tycoon.pause();
  assert.deepEqual(heard(),[],'started by its run or stopped by an edit, it is not heard');
  tycoon.destroy();
});
