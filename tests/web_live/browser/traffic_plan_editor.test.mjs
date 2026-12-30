import test from 'node:test';
import assert from 'node:assert/strict';
import {DesignPage} from '../../../solutions/aam/integrated_operations/ui/vertiport_studio/design_page.js';
import {trafficParts} from '../../../solutions/aam/integrated_operations/ui/route_studio/traffic_editor.js';
import {positionsAt,clockOfDay} from '../../../solutions/aam/integrated_operations/ui/route_studio/traffic_playback.js';
import {starterNetwork,fixOf,fatoId,pointOnDeck} from '../../../solutions/aam/integrated_operations/ui/route_studio/network_model.js';
import {fakeDocument,FakeElement} from './fake_dom.mjs';

function editor(patch){
  const s=new DesignPage(),base={demand_mode:'flights',start_minutes:390,end_minutes:1290,daily_flights:150,daily_passengers:500,
    hourly_weights:Array(24).fill(1),schedule:[],weights:{},altitude_layers:1,layer_spacing_m:120,seed:3,
    cruise_mps:65,terminal_mps:40,takeoff_s:15,landing_s:25,departure_separation_s:60,arrival_separation_s:90,link_separation_m:1200,
    turnaround_s:600,max_hold_s:900,arrival_management:'hold',seats:4,load_factor:.8,on_time_s:300,fleet:null};
  Object.assign(s,{document:fakeDocument,folds:new Map(),operatePane:new FakeElement('section'),options:{traffic:base,arrival_management:[]},
    network:{vertiports:Array.from({length:14},(_,i)=>({id:'VP'+i,name:'항구'+i,stands:4}))},traffic:{...base,...patch},
    setTraffic(changes){this.traffic={...this.traffic,...changes};},renderOperate(){this.operatePane.replaceChildren(...trafficParts(this).filter(Boolean));},say(){}});
  s.renderOperate();return s;
}
const field=(s,label)=>s.operatePane.querySelector('[aria-label='+label+']');
const button=(s,text)=>s.operatePane.querySelectorAll('button').find(b=>b.textContent===text);
const input=(s,label,value)=>{const f=field(s,label);assert.ok(f,label);f.value=String(value);f.onchange();};

test('manual flight rows survive switching demand modes and edits retain sibling rows and fleet fields',()=>{
  const rows=Array.from({length:8},(_,i)=>({origin:'VP'+i,destination:'VP13',departure_minutes:420+i,count:i+1,passengers:10,reference:'keep'}));
  const s=editor({demand_mode:'schedule',schedule:rows});
  assert.equal(field(s,'7번째 편수'),null);
  const search=field(s,'출발지와 도착지 찾기');search.value='항구7';search.oninput();
  input(s,'8번째 편수',3);input(s,'8번째 여객',7);
  assert.deepEqual(s.traffic.schedule[7],{...rows[7],count:3,passengers:7});assert.deepEqual(s.traffic.schedule[6],rows[6]);
  button(s,'여객').click();input(s,'하루 여객',900);button(s,'직접 편성').click();
  assert.equal(field(s,'8번째 편수').value,'3');assert.equal(s.traffic.daily_passengers,900);
  button(s,'운항 추가').click();assert.equal(s.traffic.schedule.length,9);
  input(s,'9번째 출발 시각','13:15');assert.equal(s.traffic.schedule.at(-1).departure_minutes,795);
});

test('mixed fleet supports a paged initial allocation and preserves each type across edits',()=>{
  const s=editor({fleet:[{id:'e4',name:'E4',count:4,seats:4,initial:{VP1:1},cruise_mps:60}]});
  const query=field(s,'버티포트 찾기');query.value='항구13';query.oninput();
  input(s,'항구13',2);
  assert.deepEqual(s.traffic.fleet[0].initial,{VP1:1,VP13:2});
  button(s,'기종 추가').click();{const own=s.operatePane.querySelectorAll('input').filter(n=>n.getAttribute('aria-label')==='순항 속도')[1];own.value='82.5';own.onchange();}assert.equal(s.traffic.fleet[1].cruise_mps,82.5);
  field(s,'배치').children.find(b=>b.textContent==='자동').click();assert.equal(s.traffic.fleet,null);
  field(s,'배치').children.find(b=>b.textContent==='직접 편성').click();
  assert.equal(s.traffic.fleet[1].cruise_mps,82.5);
  input(s,'순항 고도층','2');input(s,'층 사이 높이',180);
  assert.deepEqual([s.traffic.altitude_layers,s.traffic.layer_spacing_m],[2,180]);
  // The taxi speed is typed with the turn at a vertiport (버티포트에서, turnaround_flow.js).
  input(s,'지상 이동 속도',2.3);assert.equal(s.traffic.taxi_speed_mps,2.3);
});

test('taxi replay follows each directed segment from stand to pad and pad to stand including minute boundaries',()=>{
  const network=starterNetwork(),[a,b]=network.vertiports;
  const nodes=[fatoId(a.id,a.fatos[0].id),fixOf(network,a.id,'exit').id,fixOf(network,b.id,'entry').id,fatoId(b.id,b.fatos[0].id)];
  const flight={id:'F1',aircraft_id:'A8',type_id:'e6',origin:a.id,destination:b.id,altitude_layer:1,
    taxi_out_s:114,lift_off_s:122,touchdown_s:230,taxi_in_s:230,at_stand_s:245,
    nodes,times:[125,130,210,226],taxi_out_points_m:[[-10,0],[-10,8],[-2,8]],taxi_in_points_m:[[10,3],[10,3],[20,3],[20,-17]]};
  const result={network,traffic:{taxi_speed_mps:2},replay:{flights:[flight]}};
  const at=t=>positionsAt(result,t)[0];
  const pose=(t,state,port,x,y,heading)=>{
    const r=at(t),ll=pointOnDeck(port,x,y);
    assert.deepEqual([r.state,r.surface_port,r.local_x_m,r.local_y_m,r.heading,r.ground_location],[state,port.id,x,y,heading,'path']);
    assert.deepEqual([r.longitude,r.latitude,r.altitude_m,r.altitude_layer],[ll.longitude,ll.latitude,0,null]);
  };
  assert.equal(at(113.9),undefined);pose(114,'taxi_out',a,-10,0,0);pose(118,'taxi_out',a,-10,8,90);pose(121,'taxi_out',a,-4,8,90);
  const depPad=pointOnDeck(a,-2,8);
  assert.equal(at(122).state,'flying');assert.deepEqual([at(122).longitude,at(122).latitude],[depPad.longitude,depPad.latitude]);
  pose(230,'taxi_in',b,10,3,90);pose(240,'taxi_in',b,20,-7,180);assert.equal(at(245),undefined);
  const coarse={...flight,taxi_out_points_m:[],taxi_in_points_m:[]};
  const [unknown]=positionsAt({...result,replay:{flights:[coarse]}},119);
  assert.deepEqual([unknown.state,unknown.ground_location,unknown.local_x_m,unknown.local_y_m,unknown.latitude,unknown.longitude,unknown.heading],
    ['taxi_out','port',null,null,a.latitude,a.longitude,null]);
});

test('flight replay uses tail identity, node altitudes, cruise layer and day rollover',()=>{
  const network=starterNetwork(),[a,b]=network.vertiports;
  const nodes=[fatoId(a.id,a.fatos[0].id),fixOf(network,a.id,'exit').id,fixOf(network,b.id,'entry').id,fatoId(b.id,b.fatos[0].id)];
  const result={network,replay:{flights:[{id:'F1',aircraft_id:'A8',type_id:'e6',passengers:5,altitude_layer:2,
    lift_off_s:86300,touchdown_s:86600,nodes,times:[86315,86350,86550,86575],altitudes_m:[0,400,500,0]}]}};
  const [at]=positionsAt(result,86450);
  assert.deepEqual([at.id,at.aircraft_id,at.type_id,at.altitude_layer,at.altitude_m,at.altitude_reference,at.passengers],['F1','A8','e6',2,450,'agl',5]);
  assert.deepEqual(positionsAt(result,86600),[]);assert.equal(clockOfDay(86460),'+1일 00:01');
});
