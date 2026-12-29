import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {emptyDesign,addItem,addLink,updateItem,alignSnap,duplicateItem,nearestGap,dimensionsFor}
  from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_model.js';
import {layoutOf,staticKey,VIEWS} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/deck_scene3d.js';
import {PlanView} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/plan_view.js';
import {emptyNetwork,addVertiport,connect,removeItem} from '../../../solutions/aam/integrated_operations/ui/route_studio/network_model.js';
import {StudioKit,zoomControls,shortcutHelp,versus,dropSheet,sceneInsets,offerPanel,failure,askInSheet} from '../../../solutions/aam/integrated_operations/ui/studio_kit.js';
import {ScenePanels} from '../../../platform/web/shell/scene_panels.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {taxiDisplay} from '../../../visualization/web/taxi_display.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');
function row(){
  let d=emptyDesign();
  d=addItem(d,'fato',0,40).design;d=addItem(d,'stand',-20,0).design;d=addItem(d,'stand',20,0).design;d=addItem(d,'node',0,10).design;
  return addLink(addLink(d,'F1','J1').design,'J1','G1').design;
}

function planFor(design){
  const document={...fakeDocument,createElementNS(_ns,tag){
    const node=new FakeElement(tag);node.addEventListener=()=>{};return node;
  }};
  return new PlanView({document,host:new FakeElement('div'),history:{present:design}});
}

test('the plan uses the 3D apron dimensions and paints every connected turn above continuous full-width pavement',()=>{
  const d=updateItem(addLink(row(),'J1','G2').design,'E3',{direction:'forward'});
  const plan=planFor(d);plan.taxiDisplay=taxiDisplay;plan.select('F1');
  const svg=plan.svg,layout=layoutOf(d);
  const attrs=(el,keys)=>keys.map(k=>Number(el.getAttribute(k)));
  const surfaces=svg.querySelectorAll('.vs-taxiway'),centres=svg.querySelectorAll('.vs-centreline'),turns=svg.querySelectorAll('.vs-turn');
  const nodes=[...svg.walk()];
  assert.ok(nodes.indexOf(surfaces.at(-1))<nodes.indexOf(centres[0]),'paving never paints over an earlier centreline');
  assert.deepEqual(surfaces.map(edge=>Number(edge.getAttribute('stroke-width'))),layout.edges.map(edge=>edge.width_m));
  assert.deepEqual([centres.length,turns.length],[3,3],'three ends share three smooth turns');
  assert.equal(centres[0].getAttribute('d'),'M0 -40 L0 -12');
  assert.match(turns[0].getAttribute('d'),/^M0 -12 L/);
  assert.match(svg.querySelector('.vs-oneway').getAttribute('transform'),/^translate\(10 -5\) rotate\(/);
  assert.deepEqual(attrs(svg.querySelector('.vs-fato'),['cx','cy','r']),[0,-40,layout.fatos[0].radius_m]);
  assert.equal(Number(svg.querySelector('.vs-tlof').getAttribute('r')),layout.fatos[0].tlof_radius_m);
  assert.equal(Number(svg.querySelector('.vs-safety').getAttribute('r')),layout.fatos[0].safety_radius_m);
  assert.equal(Number(svg.querySelector('.vs-stand').getAttribute('r')),layout.gates[0].radius_m);
  assert.equal(svg.querySelector('.vs-fato').getAttribute('data-selected'),'true');
  assert.deepEqual(svg.querySelectorAll('.vs-label').map(n=>n.textContent),['F1','G1','G2']);
  assert.equal(svg.querySelector('.vs-fato-letter').textContent,'F');
  assert.deepEqual(attrs(svg.querySelector('.vs-charger').querySelector('rect'),['width','height']),[1.7,1.3]);
  plan.setReadOnly(true);assert.equal(svg.querySelector('.vs-node'),null);
  plan.select('J1');assert.equal(svg.querySelector('.vs-node').getAttribute('data-selected'),'true');
  plan.setOverlay({checks:[{ids:['G1','E1']}]});
  assert.equal(svg.querySelector('.vs-stand').getAttribute('data-flagged'),'true');
  assert.equal(svg.querySelector('.vs-taxiway').getAttribute('data-flagged'),'true');
});

test('pad utilisation follows the perimeter and painted IDs clear only when a craft is over their centre',()=>{
  const plan=planFor(row());
  const aircraft={id:'A2',x:-20,y:0,state:'stand',facility:'G1'};
  plan.setOverlay({replay:true,aircraft:[aircraft],usage:{stands:new Map([['G1',.75],['G2',0]])}});
  const svg=plan.svg,arc=svg.querySelector('.vs-usage-arc'),labels=svg.querySelectorAll('.vs-pad-markings');
  assert.equal(svg.querySelectorAll('.vs-usage-arc').length,1);
  assert.equal(arc.getAttribute('stroke-dasharray'),'0.75 0.25');
  assert.deepEqual(labels.map(l=>[l.getAttribute('data-pad'),l.getAttribute('visibility')]),[['F1',null],['G1','hidden'],['G2',null]]);
  plan.setAircraft([{...aircraft,x:0,y:40,state:'taxi_out',facility:null,linkFrom:'J1',linkTo:'F1'}]);
  assert.deepEqual(labels.map(l=>l.getAttribute('visibility')),['hidden',null,null]);
  plan.setAircraft([{...aircraft,x:0,y:57,state:'takeoff',facility:'F1'}]);
  assert.deepEqual(labels.map(l=>l.getAttribute('visibility')),[null,null,null]);
  assert.equal(svg.querySelector('.vs-usage-arc'),arc,'aircraft movement keeps the painted facility in place');
});

test('aircraft move and rotate the AirTaxi top projection without rebuilding the deck',()=>{
  const plan=planFor(row()),taxi={id:'A007',x:-4,y:10,heading:270,state:'taxi_in',linkFrom:'J1',linkTo:'F1'};
  plan.setOverlay({replay:true,usage:{links:new Map([['E1',.5]])},aircraft:[taxi]});
  const deck=plan.svg.querySelector('.vs-deck'),craft=plan.svg.querySelector('.vs-aircraft');
  const picture=craft.querySelector('image'),centreline=plan.svg.querySelector('.vs-centreline');
  assert.match(picture.getAttribute('href'),/airtaxi_plan\.png$/);
  assert.equal(craft.getAttribute('transform'),'translate(-4 -10)');
  assert.equal(picture.getAttribute('transform'),'rotate(270)');
  assert.match(craft.querySelector('title').textContent,/A007.*주기장/);
  assert.equal(centreline.getAttribute('data-occupied'),'true','link occupancy works in either direction');
  plan.setAircraft([{...taxi,x:5,y:-1,heading:0,state:'takeoff',linkFrom:null,linkTo:null}]);
  assert.equal(craft,plan.svg.querySelector('.vs-aircraft'));
  assert.equal(deck,plan.svg.querySelector('.vs-deck'));
  assert.equal(craft.getAttribute('transform'),'translate(5 1)');
  assert.equal(picture.getAttribute('transform'),'rotate(0)','unrotated north-up image');
  assert.equal(centreline.getAttribute('data-occupied'),null);
  assert.equal(plan.svg.querySelector('.vs-taxiway').getAttribute('data-usage'),'on');
  plan.setAircraft([]);
  assert.equal(plan.svg.querySelector('.vs-aircraft'),null);
});

test('replay fit includes approach, lateral holding fixes, and outbound travel',()=>{
  const plan=planFor(updateItem(row(),'F1',{approach_deg:270,departure_deg:90}));
  plan.size=()=>({width:400,height:250});
  plan.fit();const layoutScale=plan.view.scale;
  plan.setOverlay({replay:true});plan.fit();
  assert.ok(plan.view.scale<layoutScale);
  const {cx,cy,scale}=plan.view;
  for(const [x,y] of [[-42,100],[42,40],[-42,40]]){
    assert.ok(Math.abs((x-cx)*scale)<200-15&&Math.abs((y-cy)*scale)<125-12,'airframe and label fit');
  }
  plan.setOverlay({});plan.fit();assert.equal(plan.view.scale,layoutScale);
  const wide=planFor(addItem(row(),'fato',1900,0).design);
  wide.size=plan.size;wide.setOverlay({replay:true});wide.fit();
  assert.ok(wide.view.scale<.5,'a wide deck fits on a narrow display');
  const fitted=wide.view.scale;wide.zoomBy(1.25);wide.zoomBy(.5);assert.equal(wide.view.scale,fitted);
});

test('a dragged point lines up with the others and says which line it caught',()=>{
  const d=row();
  const near=alignSnap(d,'G2',20.3,.7,1.2);
  assert.deepEqual([near.x,near.y],[20.3,0],'y is taken from G1; nothing shares the x');
  assert.deepEqual(near.guides,[{axis:'y',value:0,from:-20,to:20.3}]);
  const both=alignSnap(d,'G2',.5,10.4,1.2);
  assert.deepEqual([both.x,both.y],[0,10],'the FATO\'s x and the node\'s y');
  assert.deepEqual(both.guides.map(g=>g.axis),['x','y']);
  const free=alignSnap(d,'G2',33,-9,1.2);
  assert.deepEqual([free.x,free.y,free.guides.length],[33,-9,0]);
  assert.equal(alignSnap(d,'G2',20,0,1.2).y,0,'it never lines up with itself only');
});

test('a copy keeps the settings, sits one pitch east and has no links',()=>{
  const d=updateItem(updateItem(row(),'G1',{charger:false}),'F1',{role:'landing',approach_deg:90}),dims=dimensionsFor(12);
  const stand=duplicateItem(d,'G1');
  assert.equal(stand.id,'G3');
  const copy=stand.design.stands.find(s=>s.id==='G3');
  assert.deepEqual([copy.x,copy.y,copy.charger],[Math.round((-20+2*dims.gate_radius_m+6)*100)/100,0,false]);
  assert.equal(stand.design.links.length,d.links.length);
  const fato=duplicateItem(d,'F1').design.fatos[1];
  assert.deepEqual([fato.id,fato.role,fato.approach_deg],['F2','landing',90]);
  assert.equal(duplicateItem(d,'E1').id,null,'a link is not copied');
});

test('the clearance shown for a pad is edge to edge with its nearest neighbour',()=>{
  const d=row(),dims=dimensionsFor(12),gap=nearestGap(d,'G1',dims);
  assert.equal(gap.id,'G2');assert.equal(gap.gap_m,Math.round((40-2*dims.gate_radius_m)*10)/10);
  assert.deepEqual([gap.from,gap.to],[[-20+dims.gate_radius_m,0],[20-dims.gate_radius_m,0]]);
  assert.equal(nearestGap(d,'J1',dims),null,'only pads have a clearance');
  assert.equal(nearestGap(addItem(emptyDesign(),'stand',0,0).design,'G1',dims),null);
});

test('the 3D scene is fed the deck in the map painter\'s shape and rebuilds only when the drawing changes',()=>{
  const d=row(),layout=layoutOf(d);
  assert.equal(layout.frame.heading_deg,0);assert.equal(layout.platform.corners_m.length,4);
  assert.deepEqual(layout.fatos.map(f=>[f.id,f.marking,f.center_m,f.radius_m]),[['F1','F',[0,40],9]]);
  assert.deepEqual(layout.gates.map(g=>g.marking),['G1','G2']);
  assert.deepEqual(layout.edges.map(e=>[e.from,e.to,e.points_m.length,e.width_m]),[['F1','J1',2,8.4],['J1','G1',2,8.4]]);
  assert.deepEqual(layout.nodes.map(n=>n.kind).sort(),['fato','gate','gate','junction']);
  const still=staticKey(d,{aircraft:[{id:'A1',x:0,y:0}],selected:null});
  assert.equal(still,staticKey(d,{aircraft:[{id:'A1',x:5,y:5}],selected:null}),'moving aircraft rebuild nothing');
  assert.notEqual(still,staticKey(d,{selected:'G1'}));assert.notEqual(still,staticKey(updateItem(d,'G1',{x:-21})));
  assert.deepEqual(Object.keys(VIEWS),['iso','top','side']);
  const scene=read('solutions/aam/integrated_operations/ui/vertiport_studio/deck_scene3d.js');
  assert.match(scene,/globe:false/);assert.match(scene,/requestRenderMode:true/);
  assert.match(scene,/this\.release\?\.\(this\.widget\)/,'the WebGL context is handed back');
  const studio=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js');
  assert.match(studio,/\}\)\.catch\(\(\)=>scene\.destroy\(\)\);/,'the canvas drawing stays when the engine cannot start');
});

test('a route between two vertiports is removed as a pair; other links alone',()=>{
  let network=emptyNetwork();
  for(const lon of [126.9,127.0])network=addVertiport(network,{latitude:37.5,longitude:lon}).network;
  const joined=connect(network,'VP001','VP002');
  const cut=removeItem(joined.network,joined.links[0]);
  assert.equal(cut.links.filter(l=>joined.links.includes(l.id)).length,0,'both directions went');
  assert.equal(cut.links.length,joined.network.links.length-2);
  const line=connect(addVertiport(joined.network,{latitude:37.5,longitude:127.1}).network,'VP002','VP003').network;
  const points=new Set(line.nodes.filter(node=>node.fix.vertiport==='VP002').map(node=>node.id)),past=line.links.find(l=>points.has(l.from)&&points.has(l.to));
  assert.equal(removeItem(line,past.id).links.length,line.links.length-1);
});

test('the shared board pieces: zoom buttons, the shortcut list, and the note against the last run',()=>{
  const calls=[],box=zoomControls(fakeDocument,{zoomBy:f=>calls.push(f),fit:()=>calls.push('fit')});
  assert.equal(box.children.length,3);for(const button of box.children)button.onclick();
  assert.deepEqual(calls,[1.25,.8,'fit']);
  assert.deepEqual(box.children.map(b=>b.getAttribute('aria-label')),['확대 (+)','축소 (-)','전체 보기 (0)']);
  const [button,panel]=shortcutHelp(fakeDocument,[['Ctrl+D','복제'],['0','전체 보기']]);
  assert.equal(panel.hidden,true);button.onclick();
  assert.equal(panel.hidden,false);assert.equal(button.getAttribute('aria-expanded'),'true');
  assert.deepEqual(panel.children[0].children.map(n=>n.textContent),['Ctrl+D','복제','0','전체 보기']);
  button.onclick();assert.equal(panel.hidden,true);
  assert.equal(versus(43.2,null,'이착륙 합계'),'이착륙 합계');assert.equal(versus(43.2,43.2,'같음'),'같음');
  assert.equal(versus(45.6,43.2,''),'이전 43.2 ▲ 2.4');assert.equal(versus(40,43.2,''),'이전 43.2 ▼ 3.2');
  assert.ok(new FakeElement('div'));
});

test('the studio frame\'s pieces: a sheet under its button, what the floating parts cover, panels offered where they mean something, a failure in one line',()=>{
  const button=new FakeElement('button'),panel=new FakeElement('section');let opened=0;
  const sheet=dropSheet({document:fakeDocument,button,panel,host:new FakeElement('div'),onOpen:()=>opened++});
  assert.deepEqual([panel.hidden,button.getAttribute('aria-expanded'),button.getAttribute('aria-haspopup')],[true,'false','dialog']);
  sheet.toggle();assert.deepEqual([panel.hidden,button.getAttribute('aria-expanded'),opened],[false,'true',1]);
  sheet.toggle();assert.deepEqual([panel.hidden,button.getAttribute('aria-expanded')],[true,'false']);
  // The drawing is fitted into what the tool column, the open right panel and the scene's tools row leave.
  const box=(left,top,width,height)=>({getBoundingClientRect:()=>({left,top,width,height,right:left+width,bottom:top+height})});
  const panels={root:{hidden:false,dataset:{left:'closed',right:'open',bottom:'closed'}},docks:{right:box(628,12,360,546)},
    panels:new Map([['inspector',{dock:'right',open:true,panel:box(628,12,360,300)}],['preview',{dock:'right',open:false,panel:{hidden:true,...box(0,0,0,0)}}]])};
  assert.deepEqual(sceneInsets(box(0,0,1000,600),{tools:box(12,56,66,400),panels,topRow:box(12,12,100,36)}),{left:90,right:384,top:60,bottom:0});
  assert.deepEqual(sceneInsets({},{tools:box(12,56,66,400)}),{left:0,right:0,top:0,bottom:0},'nothing measured, nothing covered');
  // A panel offered only where it means something keeps the operator's choice for when it comes back.
  const set=new ScenePanels({document:fakeDocument,host:new FakeElement('div'),toggles:new FakeElement('div'),page:'test',storage:null});
  set.add({id:'replay',title:'재생',open:true});
  offerPanel(set,'replay',false);assert.deepEqual([set.isOpen('replay'),set.panels.get('replay').toggle.hidden],[false,true]);
  offerPanel(set,'replay',true);assert.deepEqual([set.isOpen('replay'),set.panels.get('replay').toggle.hidden],[true,false]);
  set.set('replay',false);offerPanel(set,'replay',false);offerPanel(set,'replay',true);
  assert.equal(set.isOpen('replay'),false,'closed by the operator, it stays closed when offered again');
  // A failure: the word, and the server's own Korean words; a script's or the network's words only in the tooltip.
  assert.deepEqual(failure('저장 실패',Object.assign(new Error('이름: 1~80자'),{status:400})),{text:'저장 실패: 이름: 1~80자',detail:'이름: 1~80자'});
  assert.deepEqual(failure('저장 실패',new TypeError('Failed to fetch')),{text:'저장 실패',detail:'Failed to fetch'});
  assert.deepEqual(failure('분석 실패',Object.assign(new Error('HTTP 502'),{status:502})),{text:'분석 실패',detail:'HTTP 502'});
});

test('unsaved changes are asked about in the sheet, never in a browser dialog: one line, two answers, gone once answered',()=>{
  const kit=Object.assign(new StudioKit(),{document:fakeDocument}),sheet=new FakeElement('section');
  const said=[];
  askInSheet(kit,sheet,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>said.push('yes'),onNo:()=>said.push('no')});
  const ask=()=>sheet.querySelectorAll('.vs-ask');
  assert.equal(ask().length,1);
  assert.deepEqual(ask()[0].querySelectorAll('button').map(button=>button.textContent),['버리고 열기','취소']);
  assert.equal(ask()[0].querySelector('.vs-warn').textContent,'저장하지 않은 변경 있음');
  // Asked again, the question is replaced rather than stacked.
  askInSheet(kit,sheet,{text:'저장하지 않은 변경 있음',yes:'버리고 시작',onYes:()=>said.push('again')});
  assert.equal(ask().length,1);
  ask()[0].querySelectorAll('button')[1].click();
  assert.deepEqual([said,ask().length],[[],0],'취소 answers nothing of the first question and takes the row away');
  askInSheet(kit,sheet,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>said.push('yes')});
  ask()[0].querySelectorAll('button')[0].click();
  assert.deepEqual([said,ask().length],[['yes'],0]);
  // A sheet that scrolls brings the question into sight, nearest first (nothing moves when it is in sight already).
  const scrolled=[],make=kit.document.createElement;
  kit.document={createElement:tag=>{const node=make(tag);if(tag==='div')node.scrollIntoView=options=>scrolled.push(options);return node;}};
  askInSheet(kit,sheet,{text:'저장하지 않은 변경 있음',yes:'버리고 열기',onYes:()=>{}});
  assert.deepEqual(scrolled,[{block:'nearest',inline:'nearest'}]);
  for(const path of ['solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js','solutions/aam/integrated_operations/ui/route_studio/route_studio.js',
    'solutions/aam/integrated_operations/ui/psu_lab/psu_lab.js','solutions/aam/integrated_operations/ui/comm_studio/comm_studio.js'])
    assert.doesNotMatch(read(path),/(window|globalThis)\??\.confirm/,`${path} asks in the page`);
});

test('with the vertiport the map would draw, the plan shows its deck, cabinets and lounges where the 3D stands them',()=>{
  const d=addLink(row(),'J1','G2').design;
  const plan=planFor(d),svg=plan.svg;
  assert.equal(svg.querySelectorAll('.vs-lounge').length,0,'nothing is invented before the layout arrives');
  const lounge={corners_m:[[-30,-20],[-20,-20],[-20,-15],[-30,-15]]};
  plan.setLayout({bounds_m:{min:[-60,-40],max:[60,70]},chargers:[{id:'C1',gate:'G1',center_m:[-20,-14]}],
    boarding_points:[{id:'B1',gate:'G1',center_m:[-25,-17],size_m:[3.6,2.6],lounge},{id:'B2',gate:'G2',center_m:[25,-17],size_m:[3.6,2.6]}]});
  const shapes=svg.querySelectorAll('.vs-lounge');
  assert.equal(shapes.length,2);
  assert.equal(shapes[0].getAttribute('points'),'-30,20 -20,20 -20,15 -30,15');
  assert.match(shapes[1].getAttribute('class'),/vs-lounge--shelter/,'a stand with no room for a lounge keeps its shelter');
  assert.equal(svg.querySelectorAll('.vs-charger')[0].getAttribute('transform'),'translate(-20 14)');
  const deck=svg.querySelector('.vs-deck');
  assert.deepEqual(['x','y','width','height'].map(k=>Number(deck.getAttribute(k))),[-60,-70,120,110],'the deck grows to hold them');
  plan.setLayout(null);
  assert.equal(svg.querySelectorAll('.vs-lounge').length,0);
});

test('the studio asks for the layout after an edit, keeps only the latest answer, and gives it to the plan and the 3D',()=>{
  const studio=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js');
  assert.match(studio,/layout:design=>send\('POST','\/layout',\{design\}\)/);
  assert.match(studio,/this\.scheduleCheck\(\);this\.scheduleLayout\(\);/);
  assert.match(studio,/if\(sequence!==this\.layoutSeq\|\|this\.disposed\)return;\s*this\.layout=layout;this\.plan\.setLayout\?\.\(layout\);this\.draw3d\(\);/);
  assert.match(studio,/layout:this\.layout\?\?null/);
  const scene=read('solutions/aam/integrated_operations/ui/vertiport_studio/deck_scene3d.js');
  assert.match(scene,/import\('\/visualization\/vertiport_layer\.js'\)/,'the 3D draws the map\'s own vertiport');
  assert.match(scene,/new ports\.VertiportLayer\(C,viewer,\{groundHeights:async points=>points\.map\(\(\)=>0\),heightAt:\(\)=>0/);
  assert.match(scene,/try\{this\.port\?\.destroy\(\);\}catch\{\}/,'and takes it down with the view');
});

test('the terminal replay puts a passenger where their track says, walking between points and gone at the end',async()=>{
  const {trackAt,toFloor}=await import('../../../solutions/aam/integrated_operations/ui/vertiport_studio/terminal_scene3d.js');
  // walk 0 -> (10, 0) over 10 s, queue there facing north until 20 s, then gone
  const track=[0,0,0,0,-1, 10,10,0,0,-1, 10,10,0,1,0, 20,10,0,6,-1];
  assert.equal(trackAt(track,-1),null,'not there before it starts');
  const half=trackAt(track,5);
  assert.deepEqual([half.x,half.y,half.state,half.moving,Math.round(half.heading)],[5,0,0,true,90],'half way, walking east');
  assert.deepEqual([trackAt(track,15).x,trackAt(track,15).state,trackAt(track,15).moving,trackAt(track,15).heading],[10,1,false,0],
    'standing in the queue, facing the way the track says');
  assert.equal(trackAt(track,25),null,'and gone after');
  const [x,y]=toFloor({x:10,y:5,heading_deg:90},[0,0.75]);
  assert.ok(Math.abs(x-10.75)<1e-9&&Math.abs(y-5)<1e-9,'a facility facing east is served from its east side');
});

test('the studio has a terminal mode that builds the floor as a tycoon game and saves it with the study',()=>{
  const studio=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.js');
  assert.match(studio,/\{id:'terminal',label:'터미널'\}/);
  assert.match(studio,/terminalAnalyze:body=>send\('POST','\/terminal\/analyze',body\)/);
  assert.match(studio,/await import\('\.\/terminal_tycoon\.js'\)/,'loaded when first opened');
  assert.match(studio,/\.\.\.\(this\.terminal\?\{terminal:this\.terminal\}:\{\}\)/,'saved with the study');
  assert.match(studio,/terminal:study\.terminal\?\?null/,'and opened with it');
  const tycoon=read('solutions/aam/integrated_operations/ui/vertiport_studio/terminal_tycoon.js');
  for(const kind of ['entrance','exit','kiosk','id_check','security_lane','cafe_counter','table_set','shop','restroom','lounge_seats','sofa','gate'])
    assert.match(tycoon,new RegExp(`'${kind}'`),`the palette has ${kind}`);
  assert.match(tycoon,/this\.api\.terminalAnalyze\(\{design:this\.studio\.design\(\),operations:this\.studio\.operations\(\),fees:this\.studio\.fees\(\)/);
  const css=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css');
  assert.match(css,/\.vs-root\[data-mode=terminal\] \.vs-body\{display:none\}/);
});

test('the terminal turns its view with icon buttons, and its 동선 choice shows the whole short name with the note in its tooltip',async()=>{
  const {TerminalTycoon,shortLabel}=await import('../../../solutions/aam/integrated_operations/ui/vertiport_studio/terminal_tycoon.js');
  assert.equal(shortLabel('식음, 상점 뒤에 보안 검색 (연구의 동선)'),'식음, 상점 뒤에 보안 검색');
  assert.equal(shortLabel('보안 검색 뒤에 식음, 상점 (공항식)'),'보안 검색 뒤에 식음, 상점');
  assert.equal(shortLabel('보안 검색'),'보안 검색','a name with no note is kept');
  const screening=[{id:'after_amenities',label:'식음, 상점 뒤에 보안 검색 (연구의 동선)'},{id:'before_amenities',label:'보안 검색 뒤에 식음, 상점 (공항식)'}];
  // The play button's word is its first child (terminal_tycoon.js renderPlaybar).
  const document={...fakeDocument,createElement:tag=>Object.defineProperty(new FakeElement(tag),'firstChild',{get(){return this.children[0]??null;}})};
  const tycoon=new TerminalTycoon({host:new FakeElement('div'),document,window:{},api:{},screening,studio:{design:()=>({stands:[]})},
    toggles:new FakeElement('div'),primary:new FakeElement('div'),onStatus:()=>{}});
  // ↺ and ↻ were glyphs in a word's place: now marks, named by their tooltips, with their keys.
  const [left,right]=tycoon.view.children;
  for(const [button,title] of [[left,'왼쪽으로 돌려 보기 (Q)'],[right,'오른쪽으로 돌려 보기 (E)']]){
    assert.match(button.className,/adt-icon-btn/);assert.equal(button.textContent,'');
    assert.equal(button.getAttribute('title')??button.title,title);assert.equal(button.getAttribute('aria-label'),title);
  }
  assert.doesNotMatch(read('solutions/aam/integrated_operations/ui/vertiport_studio/terminal_tycoon.js'),/[↺↻]/);
  assert.match(read('platform/web/shell/icons.js'),/rotate_left:'/);
  tycoon.terminal={passengers:{arrive_before_min:[30,15],kiosk_share:.1,fnb_share:1,fnb_min:[15,5],shop_share:.25,restroom_share:.2,
    boarding_call_min:10,screening:'after_amenities'},congestion:{weights:[.1,.5,.4],very_congested:.7},facilities:[],floor:{width_m:40,depth_m:30}};
  tycoon.renderSide();
  const order=tycoon.side.querySelectorAll('select').find(select=>select.getAttribute('aria-label')==='여객 동선');
  assert.deepEqual(order.children.map(option=>[option.textContent,option.getAttribute('title')]),
    [['식음, 상점 뒤에 보안 검색','식음, 상점 뒤에 보안 검색 (연구의 동선)'],['보안 검색 뒤에 식음, 상점','보안 검색 뒤에 식음, 상점 (공항식)']]);
  assert.equal(order.getAttribute('title')??order.title,'식음, 상점 뒤에 보안 검색 (연구의 동선)','the whole name of the choice in its tooltip');
  assert.match(order.parent.className,/tt-field--choice/,'its row gives the choice the room its short label leaves');
  assert.match(read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css'),/\.tt-field--choice\{grid-template-columns:auto minmax\(0,1fr\)\}/);
  tycoon.destroy();
});

test('the terminal\'s results read at every moment: one whole line before a run, the last run\'s figures readable, notes broken between words',async()=>{
  const {TerminalTycoon}=await import('../../../solutions/aam/integrated_operations/ui/vertiport_studio/terminal_tycoon.js');
  const document={...fakeDocument,createElement:tag=>Object.defineProperty(new FakeElement(tag),'firstChild',{get(){return this.children[0]??null;}})};
  const tycoon=new TerminalTycoon({host:new FakeElement('div'),document,window:{},api:{},studio:{design:()=>({stands:[]})},
    toggles:new FakeElement('div'),primary:new FakeElement('div'),onStatus:()=>{}});
  // Before a run: no figures, one line.
  assert.deepEqual([tycoon.hud.children.length,tycoon.resultBody.textContent],[0,'운영 결과 없음']);
  const css=read('solutions/aam/integrated_operations/ui/vertiport_studio/vertiport_studio.css');
  const terminal=css.slice(css.indexOf('/* ---- the terminal:'));
  // That line stays whole beside a long 설정 in the same dock (2026-11-24: it was cut in half when 설정 grew).
  assert.match(terminal,/\.tt-root \.adt-float\[data-panel="result"\]:has\(\.tt-hud:empty\)\{flex-shrink:0\}/);
  // After an edit the figures are the last run's: said by the panel's head and a dashed edge, never faded under the
  // contrast the tokens keep (they stood at 55% opacity before).
  tycoon.result={summary:{passengers:{mean:1272},departing:{mean:631},arriving:{mean:641},mean_wait_s:{mean:4},replications:10,
    satisfaction:{mean:100},late_flights:{mean:0},missed:{mean:0},bottleneck:{label:'식음',mean_wait_s:12}},
    economics:{net:1385500,fnb:{mean:3887100},shop:{mean:770400}}};
  tycoon.stale=true;tycoon.renderHud();
  assert.equal(tycoon.hud.dataset.stale,'true');
  assert.equal(tycoon.hud.children[3].querySelector('.tt-kpi__note').textContent,'식음 3,887,100원, 상점 770,400원');
  assert.doesNotMatch(terminal,/\.tt-hud\[data-stale=true\][^{]*\{[^}]*opacity/,'not faded');
  assert.match(terminal,/\.tt-hud\[data-stale=true\] \.tt-kpi\{border-style:dashed;background:transparent\}/);
  assert.match(terminal,/\.tt-hud\[data-stale=true\] \.tt-kpi \.tt-kpi__value\{color:var\(--adt-color-text-2\)\}/);
  // A note breaks between words, never inside one (상 / 점), and reads on the tile's raised face in both themes.
  assert.match(terminal,/\.tt-kpi__note\{[^}]*color:var\(--adt-color-text-2\);[^}]*word-break:keep-all\}/);
  tycoon.destroy();
});
