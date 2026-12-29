import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {emptyNetwork,starterNetwork,addVertiport,addWaypoint,updateVertiport,connect,moveItem,removeItem,findItem,fixOf,fatoId,turnFix,fitFixes,knowFixes,shapesOf,
  projector,distanceM,bearingDeg,destination,hitTest,countsOf,positionOf,endpointPositions,SEOUL,FIX_DISTANCE_M,FATO_PRESETS}
  from '../../../solutions/aam/integrated_operations/ui/route_studio/network_model.js';
import {positionsAt,clockOfDay,waysOf} from '../../../solutions/aam/integrated_operations/ui/route_studio/traffic_playback.js';
import {MapView,backdropFrom} from '../../../solutions/aam/integrated_operations/ui/route_studio/map_view.js';
import {surfaceHistory} from '../../../solutions/aam/integrated_operations/ui/route_studio/facility_catalog.js';
import {RouteStudio} from '../../../solutions/aam/integrated_operations/ui/route_studio/route_studio.js';
import {StudioShell} from '../../../platform/web/shell/studio_shell.js';
import {FakeElement,fakeDocument} from './fake_dom.mjs';
import {parseRoute,formatRoute} from '../../../platform/web/shell/route.js';

const read=path=>readFileSync(new URL('../../../'+path,import.meta.url),'utf8');

test('the existing environment is a copyable preset that retains a dirty draft and the saved study options',async()=>{
  const existing={...emptyNetwork(),name:'기존 운항망'},draft={...emptyNetwork(),name:'편집 중인 배치'};
  const traffic={daily_flights:50},studio=Object.create(RouteStudio.prototype);
  const calls=[];
  Object.assign(studio,{document:fakeDocument,options:{traffic},traffic:{daily_flights:5},
    history:{present:draft,reset(network){this.present=network;}},studyId:'RD001',studyLoadSeq:0,dirty:true,
    studySelect:new FakeElement('select'),status:new FakeElement('span'),nameInput:new FakeElement('input'),
    catalogPanel:new FakeElement('section'),newPanel:new FakeElement('section'),saveButton:new FakeElement('button'),
    map:{selected:null,setOverlay(){},fit(){}},renderAll(){},stopPlayback(){},checkTimer:null,checkSeq:0,
    api:{studies:async()=>({studies:[{id:'RD001',name:'보존 연구',vertiports:1}]}),
      existing:async()=>{calls.push('existing');return {network:existing,checks:[]};},
      create:async body=>{calls.push('create');return {study:{id:'RD002',name:body.network.name}};}}});

  await studio.refreshStudies();
  assert.deepEqual(studio.studySelect.children.map(option=>option.value),['','existing','RD001']);
  assert.equal(studio.studySelect.disabled,false);
  await studio.openStudy('existing');
  assert.equal(studio.network.name,'기존 운항망');
  assert.equal(studio.studySelect.value,'existing');
  assert.equal(studio.studyId,null);
  assert.deepEqual(studio.catalogDrafts,[{network:draft,traffic:{daily_flights:5},studyId:'RD001',presetId:undefined}]);
  assert.deepEqual(studio.traffic,traffic);
  assert.notEqual(studio.traffic,traffic);
  assert.match(studio.status.textContent,/기존 시뮬레이션 환경 사본/);
  await studio.save();
  assert.deepEqual(calls,['existing','create']);
  assert.equal(studio.studyId,'RD002');
  assert.equal(studio.studySelect.value,'RD002');
});

test('map links and replay share the imported FATO offset while older studies use the centre',()=>{
  const network=addVertiport(emptyNetwork(),{latitude:60,longitude:127}).network,v=network.vertiports[0];
  const id=fatoId(v.id,'F1'),wp=network.nodes[0].id;
  assert.deepEqual(positionOf(network,id),{latitude:60,longitude:127});
  v.deck={fatos:[{id:'F1',center_m:[111.32,222.64]}]};
  const expected={latitude:60.002,longitude:127.002};
  assert.deepEqual(positionOf(network,id),expected);assert.deepEqual(endpointPositions(network).get(id),expected);
  const result={network,replay:{flights:[{id:'A1',nodes:[id,wp],times:[100,120],lift_off_s:100,touchdown_s:122}]}};
  const [start]=positionsAt(result,100);
  assert.deepEqual([start.latitude,start.longitude],[expected.latitude,expected.longitude]);
});
// Routes a flight could fly: C and G one way, F both ways, never through a FATO.
function reachable(network,origin){
  const out=new Map();
  for(const l of network.links){
    (out.get(l.from)??out.set(l.from,[]).get(l.from)).push(l.to);
    if(l.segment==='F')(out.get(l.to)??out.set(l.to,[]).get(l.to)).push(l.from);
  }
  const starts=network.vertiports.find(v=>v.id===origin).fatos.filter(f=>f.role!=='landing').map(f=>fatoId(origin,f.id));
  const seen=new Set(starts),queue=[...starts],found=new Set();
  while(queue.length){
    const here=queue.shift();
    if(here.startsWith('fato:')&&!starts.includes(here)){found.add(here.split(':')[1]);continue;}
    for(const next of out.get(here)??[])if(!seen.has(next)){seen.add(next);queue.push(next);}
  }
  found.delete(origin);return [...found].sort();
}

test('a vertiport placed on the map comes with its departure and arrival points, linked to the FATOs that can use them',()=>{
  const made=addVertiport(emptyNetwork(),{latitude:37.5,longitude:127},{name:'가',preset:'split'}),network=made.network;
  assert.equal(made.id,'VP001');
  const exit=fixOf(network,'VP001','exit'),entry=fixOf(network,'VP001','entry');
  assert.equal(Math.round(distanceM(network.vertiports[0],exit)),FIX_DISTANCE_M);
  assert.ok(Math.abs(bearingDeg(network.vertiports[0],exit))<.5||Math.abs(bearingDeg(network.vertiports[0],exit)-360)<.5,'the departure point is on the departure bearing');
  assert.equal(Math.round(bearingDeg(network.vertiports[0],entry)),180);
  const links=network.links.map(l=>`${l.from}>${l.to}:${l.segment}`).sort();
  assert.deepEqual(links,[`${entry.id}>fato:VP001:F2:G`,`fato:VP001:F1>${exit.id}:C`].sort(),
    'the take-off FATO leaves by the departure point, the landing FATO is reached from the arrival point');
  // Turning the bearing moves the point; changing the FATOs relinks them.
  const turned=updateVertiport(network,'VP001',{departure_deg:90});
  assert.equal(Math.round(bearingDeg(turned.vertiports[0],fixOf(turned,'VP001','exit'))),90);
  assert.equal(fixOf(network,'VP001','exit').latitude,exit.latitude,'the earlier network is untouched');
  const shared=updateVertiport(turned,'VP001',{fatos:JSON.parse(JSON.stringify(FATO_PRESETS.shared.fatos))});
  assert.deepEqual(shared.links.filter(l=>l.segment!=='F').map(l=>`${l.from}>${l.to}`).sort(),
    [`${entry.id}>fato:VP001:F1`,`fato:VP001:F1>${exit.id}`].sort());
  const moved=moveItem(shared,'VP001',{latitude:37.6,longitude:127.1});
  assert.equal(Math.round(distanceM(moved.vertiports[0],fixOf(moved,'VP001','exit'))),FIX_DISTANCE_M,'the points follow the vertiport');
  assert.equal(moveItem(shared,exit.id,{latitude:0,longitude:0}),shared,'an automatic point is not dragged by itself');
});

test('joining makes the links a designer means, and a chain of vertiports is one network',()=>{
  let network=emptyNetwork();
  for(const [name,lon] of [['가',126.9],['나',127.0],['다',127.1]])network=addVertiport(network,{latitude:37.5,longitude:lon},{name}).network;
  assert.deepEqual(reachable(network,'VP001'),[]);
  const first=connect(network,'VP001','VP002');
  assert.equal(first.links.length,2,'one cruise link each way');
  assert.deepEqual(first.network.links.filter(l=>first.links.includes(l.id)).map(l=>l.segment),['F','F']);
  assert.equal(connect(first.network,'VP002','VP001').links.length,0,'joining twice adds nothing');
  network=connect(first.network,'VP002','VP003').network;
  assert.deepEqual(reachable(network,'VP001'),['VP002','VP003'],'traffic passes the middle vertiport without landing');
  assert.deepEqual(reachable(network,'VP003'),['VP001','VP002']);
  // A waypoint on the way is linked to both of a vertiport's points.
  const way=addWaypoint(network,{latitude:37.56,longitude:127.05}),bend=connect(way.network,'VP001',way.id);
  assert.equal(bend.links.length,2);assert.equal(connect(bend.network,way.id,'VP003').links.length,2);
  const cut=removeItem(network,'VP002');
  assert.equal(cut.vertiports.length,2);assert.ok(!cut.nodes.some(n=>n.fix?.vertiport==='VP002'));
  assert.ok(!cut.links.some(l=>l.from.includes('VP002')||l.to.includes('VP002')));
  assert.deepEqual(reachable(cut,'VP001'),[],'its links went with it');
  assert.equal(removeItem(network,fixOf(network,'VP001','exit').id),network,'an automatic point is removed only with its vertiport');
});

const line=(...lons)=>lons.reduce((network,longitude,i)=>{
  const next=addVertiport(network,{latitude:37.5,longitude},{name:'가나다라'[i]}).network;return i?connect(next,`VP00${i}`,`VP00${i+1}`).network:next;
},emptyNetwork());
const points=(network,port,role)=>{const v=network.vertiports.find(item=>item.id===port);
  return network.nodes.filter(n=>n.fix?.vertiport===port&&n.fix.role===role).map(n=>[n.name,Math.round(bearingDeg(v,n)),Math.round(distanceM(v,n))]);};
const within=(network,port)=>network.links.filter(l=>l.segment==='F'&&[l.from,l.to].every(id=>findItem(network,id).item.fix?.vertiport===port));

test('the points of a vertiport turn to its traffic, two for each direction it comes from',()=>{
  let network=line(126.9,127,127.1);
  assert.deepEqual([points(network,'VP001','exit'),points(network,'VP001','entry')],[[['가 출항점',96,FIX_DISTANCE_M]],[['가 입항점',84,FIX_DISTANCE_M]]],
    'the way out is on the right of the way in');
  assert.deepEqual(points(network,'VP002','exit'),[['나 출항점 1',96,FIX_DISTANCE_M],['나 출항점 2',276,FIX_DISTANCE_M]]);
  assert.deepEqual(points(network,'VP002','entry').map(p=>p[1]),[84,264]);
  assert.equal(within(network,'VP002').length,2,'one way past in each direction');assert.equal(within(network,'VP001').length,0,'nobody passes the end of a line');
  assert.ok(network.links.filter(l=>l.segment==='C'&&l.from==='fato:VP002:F1').length===2,'the FATO is left both ways');
  // A route between the two ends: nobody has to pass the middle any more.
  assert.equal(within(connect(network,'VP001','VP003').network,'VP002').length,0);
  // Places close together share a direction, and the curve there takes room: the points lie as far out as it needs.
  let fork=network;for(const [name,latitude,longitude] of [['라',37.55,127.09],['마',37.45,127.09]]){
    const made=addVertiport(fork,{latitude,longitude},{name});fork=connect(made.network,'VP002',made.id).network;}
  assert.equal(points(fork,'VP002','exit').length,2);assert.equal(points(fork,'VP002','exit')[0][1],96);
  assert.ok(points(fork,'VP002','exit')[0][2]>FIX_DISTANCE_M);
  // A route taken away takes its direction with it.
  const cut=removeItem(network,'VP003');
  assert.deepEqual(points(cut,'VP002','exit'),[['나 출항점',276,FIX_DISTANCE_M]]);assert.equal(within(cut,'VP002').length,0);
  assert.ok(cut.links.every(l=>[l.from,l.to].every(id=>id.startsWith('fato:')||findItem(cut,id))),'no link hangs in the air');
  // An edited corridor stays the same link when its points turn.
  const cruise=network.links.find(l=>l.segment==='F'&&findItem(network,l.from).item.fix.vertiport==='VP001');cruise.width_m=450;
  const moved=moveItem(network,'VP003',{latitude:37.6,longitude:127.05});
  assert.equal(moved.links.find(l=>l.id===cruise.id).width_m,450);
});

test('a bearing set by hand stays, one press turns the points back to the traffic, and a stored study goes on by itself',()=>{
  const network=line(126.9,127,127.1),exit=fixOf(network,'VP001','exit'),turned=turnFix(network,exit.id,50);
  assert.deepEqual(points(turned,'VP001','exit').map(p=>p[1]),[50]);assert.ok(points(turned,'VP001','exit')[0][2]>FIX_DISTANCE_M,'the turn to the traffic needs a curve');
  assert.equal(turned.vertiports[0].departure_deg,50);assert.equal(turned.vertiports[0].aim,undefined);
  const moved=moveItem(turned,'VP002',{latitude:37.55,longitude:127});
  assert.equal(points(moved,'VP001','exit')[0][1],50);assert.notEqual(points(moved,'VP002','exit')[0][1],96,'the others still follow');
  // Another place on the far side of the points that were set by hand gets points of its own.
  const both=turnFix(turned,fixOf(turned,'VP001','entry').id,84),west=addVertiport(both,{latitude:37.5,longitude:126.8},{name:'서'}),joined=connect(west.network,'VP001',west.id).network;
  assert.deepEqual(points(joined,'VP001','exit').map(p=>p[1]),[50,276]);assert.equal(within(joined,'VP001').length,2);
  const fitted=fitFixes(turned,new Set(['VP001']));
  assert.deepEqual(points(fitted,'VP001','exit'),points(network,'VP001','exit'));assert.equal(fitFixes(fitted,new Set(['VP001'])),fitted,'nothing left to turn');
  // What was taken out by hand stays out.
  const past=within(network,'VP002')[0],without=removeItem(network,past.id);
  assert.equal(within(without,'VP002').length,1);assert.equal(within(moveItem(without,'VP003',{latitude:37.51,longitude:127.1}),'VP002').length,1);
  // The server keeps no mark of it: read back, the points are known by where they lie.
  const stored=n=>JSON.parse(JSON.stringify(n,(key,value)=>key==='aim'?undefined:value));
  assert.deepEqual(knowFixes(stored(network)).vertiports.map(v=>v.aim),[true,true,true]);
  assert.deepEqual(knowFixes(stored(turned)).vertiports.map(v=>v.aim),[undefined,true,true]);
});

test('the starter network is fully connected and sits around Seoul',()=>{
  const network=starterNetwork(),counts=countsOf(network);
  assert.equal(counts.vertiports,3);assert.equal(counts.waypoints,0);assert.equal(counts.cruise,6,'two links for each of three joins');
  for(const v of network.vertiports){assert.equal(reachable(network,v.id).length,2);assert.equal(points(network,v.id,'exit').length,1);}
  const proj=projector(SEOUL);
  for(const v of network.vertiports){const [x,y]=proj.toXY(v);assert.ok(Math.abs(x)<25&&Math.abs(y)<30);}
  assert.equal(findItem(network,fixOf(network,'VP002','entry').id).kind,'fix');
});

test('the flat map and what is under the pointer',()=>{
  const proj=projector(SEOUL),[x,y]=proj.toXY({latitude:SEOUL.latitude+.1,longitude:SEOUL.longitude+.1});
  assert.ok(Math.abs(y-11.06)<.05&&Math.abs(x-8.83)<.05,'kilometres north and east');
  const back=proj.toPoint(x,y);assert.ok(Math.abs(back.latitude-SEOUL.latitude-.1)<1e-6);
  assert.equal(Math.round(distanceM(SEOUL,destination(SEOUL,45,5000))),5000);
  const network=starterNetwork(),[vx,vy]=proj.toXY(network.vertiports[1]);
  assert.deepEqual([hitTest(network,proj,vx+.2,vy).kind,hitTest(network,proj,vx+.2,vy).id],['vertiport','VP002']);
  const exit=fixOf(network,'VP002','exit'),[ex,ey]=proj.toXY(exit);
  assert.equal(hitTest(network,proj,ex,ey,.3).id,exit.id);
  const cruise=network.links.find(l=>l.segment==='F'&&positionOf(network,l.from)&&distanceM(positionOf(network,l.from),positionOf(network,l.to))>5000);
  const a=proj.toXY(positionOf(network,cruise.from)),b=proj.toXY(positionOf(network,cruise.to));
  assert.equal(hitTest(network,proj,(a[0]+b[0])/2,(a[1]+b[1])/2).kind,'link');
  assert.equal(hitTest(network,proj,0,40),null);
  // The routes turn along curves, on the map and under the pointer.
  const bend=connect(connect(addWaypoint(line(126.9,127.1),{latitude:37.56,longitude:127},'굽이').network,'VP001','WP005').network,'WP005','VP002').network;
  const corner=proj.toXY(positionOf(bend,'WP005')),drawn=[...shapesOf(bend,proj)].filter(([id])=>{const l=bend.links.find(item=>item.id===id);return [l.from,l.to].includes('WP005');});
  assert.equal(drawn.length,4);assert.ok(drawn.every(([,shape])=>shape.arcs.length>=1&&shape.straight));
  const [{x:cx,y:cy,radius}]=drawn[0][1].arcs;assert.ok(Math.abs(radius-2000)<1);
  assert.ok(Math.hypot(cx/1000-corner[0],cy/1000-corner[1])>2.1,'the curve passes inside the corner');
  assert.equal(shapesOf(bend,proj),shapesOf(bend,proj),'worked out once');
  const shapes=backdropFrom({features:[{properties:{name:'서울'},geometry:{type:'Polygon',coordinates:[[[126.9,37.5],[127.1,37.5],[127.1,37.6],[126.9,37.5]]]}},
    {properties:{name:'부산'},geometry:{type:'Polygon',coordinates:[[[129,35.1],[129.1,35.1],[129.1,35.2],[129,35.1]]]}}]},proj);
  assert.deepEqual(shapes.map(s=>s.name),['서울','부산'],'regional sources remain available when the analyst moves to another city');
});

test('regional replay moves identified aircraft while keeping the facility and corridor map mounted',()=>{
  const document={...fakeDocument,createElementNS(_,tag){
    const node=new FakeElement(tag);node.addEventListener=()=>{};
    Object.defineProperty(node,'firstElementChild',{get:()=>node.children[0]});
    return node;
  }};
  const network=starterNetwork();
  const map=new MapView({document,host:new FakeElement('div'),history:{present:network},proj:projector(SEOUL)});
  map.fit();
  const port=map.layer.querySelector('.rs-vertiport'),link=map.layer.querySelector('.rs-link');
  assert.equal(link.tagName.toLowerCase(),'path');assert.match(map.layer.querySelectorAll('.rs-link--F')[0].getAttribute('d'),/^M[-\d.]+ [-\d.]+L.*A2\.0000 2\.0000 0 0 [01] /,'straight, then a curve of 2 km');
  const craft={...network.vertiports[0],id:'F1',aircraft_id:'AC0012',altitude_layer:1,altitude_m:450,altitude_reference:'agl',state:'cruise'};
  map.setAircraft([craft]);
  const mark=map.fleet.querySelector('.rs-aircraft'),before=mark.getAttribute('transform');
  map.setAircraft([{...craft,longitude:craft.longitude+.012,heading:90}]);
  assert.equal(map.layer.querySelector('.rs-link'),link);assert.equal(map.layer.querySelector('.rs-vertiport'),port);
  assert.equal(map.fleet.querySelector('.rs-aircraft'),mark);assert.notEqual(mark.getAttribute('transform'),before);
  assert.match(mark.getAttribute('aria-label'),/AC0012.*2층.*450 m AGL/);
  map.setAircraft([]);assert.equal(map.aircraftMarks.size,0);assert.equal(map.fleet.children.length,0);
});

test('a stand becomes free at taxi out and is occupied after the next inbound taxi finishes',()=>{
  const result={fleet:[{id:'A1',initial_vertiport:'P',initial_stand:'P:G1'}],replay:{flights:[
    {aircraft_id:'A1',origin:'P',origin_stand:'P:G1',taxi_out_s:60,lift_off_s:85,destination:'Q'},
    {aircraft_id:'A2',origin:'R',destination:'P',destination_stand:'P:G1',touchdown_s:90,at_stand_s:110}]}};
  const at=surfaceHistory(result,'P');
  assert.equal(at('G1',59),'A1');assert.equal(at('G1',60),null);
  assert.equal(at('G1',100),null);assert.equal(at('G1',110),'A2');
  assert.equal(at('G1',10),'A1','seeking back restores the initial occupant');
  result.replay.truncated=true;assert.equal(surfaceHistory(result,'P')('G1',110),null);
});

test('replay reads positions off the timetable, with the hold spent at the last waypoint',()=>{
  const network=starterNetwork(),v1=network.vertiports[0],v2=network.vertiports[1];
  const nodes=[fatoId(v1.id,'F1'),fixOf(network,v1.id,'exit').id,fixOf(network,v2.id,'entry').id,fatoId(v2.id,'F2')];
  const result={network,replay:{flights:[{id:'FPL000001',lift_off_s:1000,touchdown_s:1500,hold_s:100,nodes,times:[1014,1050,1300,1477]}]}};
  assert.deepEqual(positionsAt(result,900),[]);assert.deepEqual(positionsAt(result,1500),[]);
  const cruising=positionsAt(result,1175)[0],a=positionOf(network,nodes[1]),b=positionOf(network,nodes[2]);
  assert.equal(cruising.state,'flying');
  assert.ok(Math.abs(distanceM(cruising,a)-distanceM(cruising,b))<200&&distanceM(a,cruising)+distanceM(cruising,b)-distanceM(a,b)<.1,'halfway along the cruise link');
  assert.ok(Math.abs(cruising.heading-bearingDeg(a,b))<.5);
  const holding=positionsAt(result,1350)[0];
  assert.deepEqual([holding.state,holding.latitude,holding.longitude],['hold',b.latitude,b.longitude]);
  assert.equal(positionsAt(result,1450)[0].state,'flying','then down the last link');
  assert.deepEqual(waysOf({replay:{flights:[{nodes},{nodes:[...nodes]},{nodes:nodes.slice(1)},{id:'none'}]}}),[nodes,nodes.slice(1)],'each way once');
  // Over the departure point it turns along the curve of the map, inside the corner.
  const turning=positionsAt(result,1050)[0],pad=positionOf(network,nodes[0]),turn=Math.abs((bearingDeg(a,b)-bearingDeg(pad,a)+540)%360-180);
  assert.ok(turn>20&&Math.abs(distanceM(turning,a)-2000*(1/Math.cos(turn*Math.PI/360)-1))<2);
  assert.ok(Math.abs((turning.heading-bearingDeg(pad,a)+540)%360-180)>turn*.3&&Math.abs((turning.heading-bearingDeg(a,b)+540)%360-180)>turn*.3,'half way round');
  assert.equal(clockOfDay(8.5*3600),'08:30');
});

test('the studio shell opens one page a mode, keeps it, and hands the way back',async()=>{
  const title=new FakeElement('h1'),body=new FakeElement('div'),back=new FakeElement('button'),theme=new FakeElement('button');
  back.append(new FakeElement('span'));
  const root={hidden:true,dataset:{},addEventListener(){},
    querySelector:selector=>({'[data-studio-title]':title,'[data-studio-body]':body,'[data-studio-back]':back,'[data-studio-theme]':theme})[selector]??null};
  const made=[],events=[];
  const page=name=>host=>{const studio={name,host,activate(){events.push(`${name}:on`);},deactivate(){events.push(`${name}:off`);},destroy(){events.push(`${name}:gone`);}};made.push(studio);return studio;};
  const returned=[];
  const shell=new StudioShell({document:{...fakeDocument,documentElement:{dataset:{theme:'dark'}}},root,pages:{vertiport:page('v'),routes:page('r')},onBack:solution=>returned.push(solution.id)});
  const solution={id:'design_analysis',domain:'uam',label:'OpsSim'};
  assert.equal(shell.can({opens:'vertiport'}),true);assert.equal(shell.can({opens:'simulation'}),false);
  assert.equal(await shell.open(solution,{id:'x',label:'없음',opens:'simulation'}),null);assert.equal(root.hidden,true);
  const first=await shell.open(solution,{id:'vertiport',label:'버티포트',opens:'vertiport'});
  assert.equal(root.hidden,false);assert.equal(title.textContent,'버티포트 설계');assert.equal(back.querySelector('span').textContent,'운용');
  assert.equal(back.title,'운용으로 돌아가기');
  await shell.open(solution,{id:'routes',label:'운항 항로',opens:'routes'});
  assert.equal(back.querySelector('span').textContent,'운용');
  assert.equal(back.title,'운용으로 돌아가기');
  assert.equal(body.children.length,2);assert.deepEqual(body.children.map(c=>c.hidden),[true,false]);
  assert.equal(await shell.open(solution,{id:'vertiport',label:'버티포트',opens:'vertiport'}),first,'the same page comes back, not a new one');
  assert.equal(made.length,2);assert.deepEqual(body.children.map(c=>c.hidden),[false,true]);
  back.onclick();
  assert.equal(root.hidden,true);assert.deepEqual(returned,['design_analysis']);assert.ok(events.includes('v:off'));
  shell.destroy();assert.ok(events.includes('v:gone')&&events.includes('r:gone'));
});

test('in the studio frame the map fills the page: the bar holds the document and the steps, the panels float, the credits go to the frame',()=>{
  const credits=[];
  const listening=node=>{node.addEventListener=()=>{};node.removeEventListener=()=>{};return node;};
  const document={...fakeDocument,createElement:tag=>listening(new FakeElement(tag)),createElementNS:(_namespace,tag)=>listening(new FakeElement(tag)),
    dispatchEvent:event=>{credits.push(event.detail);return true;}};
  const host=new FakeElement('div'),views=new FakeElement('div'),tools=new FakeElement('div');let scene=0;
  host.studioFrame={views,tools,key:'routes',scene:()=>{scene++;}};
  const s=new RouteStudio({document,window:{},host,api:{}});
  assert.equal(scene,1,'the page asks for the whole place under the bar');
  assert.equal(s.root.querySelector('.vs-bar'),null,'no second bar inside the page');
  assert.deepEqual(views.querySelector('.vs-doc').children,[s.nameInput,s.newButton,s.saveButton,s.catalogButton]);
  assert.deepEqual(views.querySelector('.vs-modes').children.map(button=>button.getAttribute('title')),['항로 설계','교통 설정','분석']);
  const toggles=tools.querySelectorAll('.adt-float-toggle');
  assert.deepEqual(toggles.map(button=>button.title),['항로망','분석 결과','재생']);
  assert.ok(tools.querySelector('.vs-frame__primary').children.includes(s.runButton));
  assert.equal(s.layoutPanels.isOpen('inspector'),true);
  assert.equal(s.inspectorPanel.head.querySelector('.adt-float__title').textContent,'항로망 전체');
  toggles[0].click();assert.equal(s.layoutPanels.isOpen('inspector'),false);toggles[0].click();
  // The map carries no credit and no 출처 button: the city outlines' sources go to the frame while they are drawn.
  assert.equal(s.root.querySelector('.adt-sources'),null);assert.equal(s.board.querySelector('.rs-sources'),null);
  s.activate();assert.equal(credits.length,1);assert.equal(credits[0].shown,false,'nothing to credit before the outlines are drawn');
  s.backdropReady=true;s.credit();
  assert.deepEqual(credits.at(-1),{owner:'routes',shown:true,nodes:[s.sources],ion:false,lines:[]});
  assert.match(s.sources.textContent,/통계청 SGIS.*CC BY 4\.0/);
  s.deactivate();assert.deepEqual(credits.at(-1),{owner:'routes',shown:false});
  // 교통 설정 is a form on the page: the step's panels and their buttons go.
  s.activate();s.setMode('operate');
  assert.deepEqual([s.layoutPanels.root.hidden,s.analysisPanels.root.hidden,s.catalogButton.hidden],[true,true,true]);
  assert.equal(s.operatePane.parent,s.page);
  assert.deepEqual(credits.at(-1),{owner:'routes',shown:false},'the form shows no map, so it credits none');
  s.setMode('analysis');
  assert.equal(credits.at(-1).shown,true,'back on the map, its credits are back');
  assert.deepEqual(['results','transport'].map(id=>s.analysisPanels.panels.get(id).toggle.hidden),[false,true],'no replay before a result');
  s.destroy();
  assert.deepEqual([views.children.length,tools.children.length],[0,0]);
  assert.deepEqual(credits.at(-1),{owner:'routes',shown:false},'leaving takes its credits from the frame');
});

test('places outside the criteria are named with a press that turns the points to their traffic',()=>{
  const document={...fakeDocument,createElement:tag=>{const node=new FakeElement(tag);node.addEventListener=()=>{};return node;},
    createElementNS:(_namespace,tag)=>{const node=new FakeElement(tag);node.addEventListener=()=>{};node.removeEventListener=()=>{};return node;},dispatchEvent:()=>true};
  const timers=[],s=new RouteStudio({document,window:{},host:new FakeElement('div'),api:{footprint:()=>new Promise(()=>{})},setTimer:fn=>timers.push(fn),clearTimer(){}});
  const network=line(126.9,127,127.1),exit=fixOf(network,'VP001','exit').id,turned=turnFix(network,exit,0);
  const press=()=>s.checkList.querySelectorAll('button').find(button=>button.textContent.includes('이착륙 방향 맞춤'));
  s.load(turned,[{level:'warning',code:'criteria_turn',message:'가 출항점 선회각 122°, 기준 120° 이하',ids:[exit]}]);
  assert.match(s.checkList.textContent,/항로 기준.*가 출항점 선회각 122°/);
  assert.match(s.steps.textContent,/항로 기준1곳 기준 밖/);
  press().click();
  assert.deepEqual(points(s.network,'VP001','exit'),points(network,'VP001','exit'));assert.equal(s.history.canUndo,true);
  // A finding that no turning helps has no button.
  s.load(network,[{level:'warning',code:'criteria_turn',message:'지점 선회각',ids:[exit]}]);assert.equal(press(),undefined);
  // The panel shows a bearing for every direction, and changes the one it stands for.
  s.selected='VP002';s.renderInspector();
  const field=label=>s.inspector.querySelectorAll('input').filter(input=>input.getAttribute('aria-label')===label);
  assert.deepEqual([field('나가는 쪽 방위').length,field('들어오는 쪽 방위').length],[2,2]);
  s.destroy();
});

test('an address can name a mode, and the route studio is wired as OpsSim\'s second mode',()=>{
  assert.deepEqual(parseRoute('#/uam/design_analysis/routes'),{view:'workspace',domain:'uam',solution:'design_analysis',item:'routes'});
  assert.deepEqual(parseRoute('#/uam/design_analysis'),{view:'workspace',domain:'uam',solution:'design_analysis'});
  assert.equal(formatRoute({view:'workspace',domain:'uam',solution:'design_analysis',item:'routes'}),'#/uam/design_analysis/routes');
  assert.deepEqual(parseRoute('#/uam/design_analysis/<script>'),{view:'workspace',domain:'uam',solution:'design_analysis'});
  const app=read('platform/web/app.js'),html=read('platform/web/index.html');
  assert.match(app,/routes:\(\)=>import\('\.\.\/\.\.\/solutions\/aam\/integrated_operations\/ui\/route_studio\/route_studio\.js/);assert.match(app,/routes:host=>pageModules\.routes\(\)/);
  assert.match(html,/route_studio\/route_studio\.css/);
  const studio=read('solutions/aam/integrated_operations/ui/route_studio/route_studio.js');
  assert.doesNotMatch(studio,/localStorage|sessionStorage|setInterval/);
  assert.match(studio,/const BASE='\/api\/v1\/route-studio'/);
  assert.doesNotMatch(studio+read('solutions/aam/integrated_operations/ui/route_studio/map_view.js'),/Cesium|liveGlobe/,'the route studio never touches the globe');
});
