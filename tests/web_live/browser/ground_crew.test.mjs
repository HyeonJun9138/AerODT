// The stand's ground crew on the day's screen (ground_crew.py, scenario_passengers.js crewPlace, 2026-11-25): each one
// walks out through the door when there is something to do and returns to the lounge afterwards. A job
// first heard of after it began is drawn from its start and catches up, never jumped to; and a stair comes out only once
// its stair hand is beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {ScenarioPassengerLayer,crewPlace,CATCH_UP_RATE} from '../../../visualization/web/scenario_passengers.js';
import {stairTimes,stepsUnfold,crewAt,walkersAt} from '../../../visualization/web/passenger_boarding.js';

import {guideCue,facePilot,guidePose,guidePost,watchGuide} from '../../../visualization/web/stand_guidance.js';
import {loungeStations} from '../../../visualization/web/vertiport_layer.js';

test('quiet stands use no uniforms, isolated from live walks across seeks and visibility changes',async()=>{
  let loads=0;
  const layer=new ScenarioPassengerLayer(C,scene,{load:async()=>{loads++;return {};},displayAnchor:()=>({epoch:2})});
  const crew_m={spots:[[1,2],[2,2],[3,2]],bearing_deg:42};
  const layout={frame:{latitude:37,longitude:127},boarding_points:[{gate:'G1',lounge:{crew_m}}]};
  layer.setShown(true);
  layer.setWatchStations(loungeStations([{id:'VP002',layout}]));
  await layer.refresh();
  assert.equal(loads,0);
  const people=layer.people(scene.camera.positionWC);
  assert.equal(people.length,0);
  layer.setShown(false);layer.setShown(true);
  assert.equal(layer.people(scene.camera.positionWC).length,0);
  layer.setWatchStations(null);
  await layer.refresh();
  assert.equal(loads,1);
  assert.equal(layer.people(scene.camera.positionWC).length,0);
});

test('one flight tells its own crew, and whoever another layer draws at work leaves the place empty',()=>{
  const clock={time:0,epoch:0};
  const layer=new ScenarioPassengerLayer(C,scene,{roles:['crew','staff'],displayAnchor:()=>clock});
  assert.equal(layer.budget,14,'no bodies are kept for passengers');
  layer.setWatchStations({VP:{stands:{G1:[...at(0,0),1e-5,0,15]}}});
  layer.setShown(true);
  const owners=()=>layer.people(scene.camera.positionWC).map(p=>p.owner).sort();
  assert.deepEqual(owners(),[]);
  layer.away=new Set(['stair:VP:G1']);
  assert.ok(!owners().includes('stair:VP:G1'));
  clock.time=100;
  layer.tell([row([walkSeg('walk',100,[0,0],[20,0])])],100);
  clock.time=110;
  const worker=layer.people(scene.camera.positionWC).find(p=>p.owner==='charger:VP:G1');
  assert.equal(worker.walking,true);
  layer.tell([],111);
  assert.deepEqual(owners(),[]);
});

class Point {constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}static fromDegrees(x,y,z){return new Point(x,y,z);}static distance(a,b){return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z);}}
const C={Cartesian3:Point,PrimitiveCollection:class{}};
const scene={primitives:{add:x=>x,remove:()=>{}},camera:{positionWC:new Point()}};
// metres east and north of a stand at 37 N as [lon, lat]
const LAT=37,DEG=1/111320;
const at=(e,n)=>[127+e*DEG/Math.cos(LAT*Math.PI/180),LAT+n*DEG];

test('the watch sends the right guide out for an actual departure, turns and stops for traffic, and walks back',()=>{
  const crew_m={spots:[[7.95,-1.35],[7.95,-2.15],[7.95,-2.95]],way:[[7.6,-.85],[6.75,-.45],[6.75,.5]],bearing_deg:0};
  const room={gate:'G1',lounge:{crew_m}};
  const layout={frame:{latitude:37,longitude:127}, gates:[{id:'G1',center_m:[6,17],radius_m:7}],boarding_points:[room]};
  const flight={aircraft:'A',origin:'VP',destination:'VP',departure:100,departure_stand:'G1',stand:'G1',stand_cleared:109,arrival:180,in_block:210};
  const track={flight,phase:'gate_out',ground:true,lon:at(6,17)[0],lat:at(6,17)[1],hdg:0,speed:2,points:{}};
  const idle={...track,phase:'parked',speed:0,points:null};
  const next=()=>({lon:at(9,19)[0],lat:at(9,19)[1]});
  const layer=new ScenarioPassengerLayer(C,scene,{});
  layer.setWatchStations(loungeStations([{id:'VP',layout}])); layer.setShown(true);
  const atTime=(t,others=[])=>{
    const parked=t<100||t>=210;
    layer.setWatchTraffic(parked?[]:[track],parked?[idle]:others,t,next,()=>t<100?flight:null);
    return layer.people(scene.camera.positionWC).map(p=>p.person);
  };
  assert.deepEqual(atTime(50),[]);
  assert.equal(atTime(98)[0].action,'out');
  const first=atTime(101);
  assert.equal(first[0].cue,'right');
  assert.equal(atTime(101,[{...idle,flight:{...flight,aircraft:'B',stand:'G2'},lon:at(12,21)[0],lat:at(12,21)[1]}])[0].cue,'stop');
  assert.equal(atTime(111)[0].action,'home');
  assert.deepEqual(atTime(120),[]);
  assert.equal(atTime(210)[0].cue,'stop');
  assert.equal(atTime(212)[0].action,'home');
  assert.deepEqual(atTime(222),[]);
  assert.deepEqual(atTime(101),first,'rewinding restores the same gesture');
  assert.equal(guidePost({...layout,edges:[{points_m:[[8,-20],[8,20]],width_m:8}]},room),null);
  const otherSide=guidePost({...layout,dimensions:{vehicle_d_m:16},edges:[{points_m:[[16,-20],[16,20]],width_m:10}]},room);
  assert.ok(otherSide.path.at(-1)[0]<at(5,.5)[0],'the far jamb clears the rotor span, not only the pavement');
  const post=guidePost(layout,room);
  let crossings=0;
  for(let t=95;t<115;t+=.025){
    const p=watchGuide(post,track,t,next,[]);
    if(!p?.walking)continue;
    const [x,y]=metres(p);
    if(Math.abs(y)<.1){assert.ok(Math.abs(x-6.75)<.01);crossings++;}
  }
  assert.ok(crossings>=10,'through the door in both directions');
});

test('the live signal agrees with the next directed taxi segment and dock limits',()=>{
  const pilot={id:'A',deck:'VP',point:at(0,0),heading:359,drive:{bearing_deg:1,speed_mps:3,remaining_m:18}};
  const indicate=(drive={},traffic=[])=>guideCue({...pilot,drive:{...pilot.drive,...drive}},traffic);
  assert.equal(indicate(),'ahead');
  assert.equal(indicate({bearing_deg:330}),'left');
  assert.equal(indicate({bearing_deg:180}),'reverse');
  assert.equal(indicate({remaining_m:4}),'slow');
  for(const event of [{blocked:true},{can_dock:true},{remaining_m:4,dock_radius_m:5}])assert.equal(indicate(event),'stop');
  const traffic={id:'B',deck:'VP',point:at(0,13)};
  assert.equal(indicate({},[traffic]),'stop');
  assert.equal(indicate({},[{...traffic,deck:'other'},{...traffic,point:at(0,-1)}]),'ahead');
  const place={longitude:127,latitude:at(0,18)[1],action:'idle'};
  const signal=facePilot(place,pilot,[],22);
  assert.equal(signal.cue,'ahead');assert.equal(Math.abs(signal.heading),180);
  assert.equal(facePilot({...place,latitude:37},pilot,[],22).cue,'stop');
  assert.equal(facePilot({...place,latitude:at(0,75)[1]},pilot,[],22).action,'idle');
});

test('hand signals move all four joints and give them back when the worker walks home',()=>{
  const nodes={},slot={model:{ready:true,getNode:name=>nodes[name]??={originalMatrix:{}}}};
  const cesium={Matrix3:{fromRotationX:x=>({x}),fromRotationZ:z=>({z}),multiply:(a,b,out)=>Object.assign(out,a,b)},
    Matrix4:{fromRotationTranslation:r=>r,multiply:(_,r)=>r}};
  guidePose(cesium,slot,{cue:'right',seconds:1});
  assert.ok(Math.abs(nodes.shoulder_l.matrix.z)>Math.abs(nodes.shoulder_r.matrix.z));
  guidePose(cesium,slot,{cue:'stop',seconds:1});
  assert.equal(nodes.shoulder_l.matrix.x,nodes.shoulder_r.matrix.x);
  assert.ok(Object.values(nodes).every(n=>n.matrix));
  guidePose(cesium,slot,null);
  assert.ok(Object.values(nodes).every(n=>n.matrix===undefined));
});
const metres=p=>[(p.longitude-127)/DEG*Math.cos(LAT*Math.PI/180),(p.latitude-LAT)/DEG];
const near=(p,e,n,slack=1e-3)=>{const [x,y]=metres(p);assert.ok(Math.hypot(x-e,y-n)<slack,`${x.toFixed(3)}, ${y.toFixed(3)} is not ${e}, ${n}`);};

const row=(segments)=>({role:'charger',vertiport:'VP',stand:'G1',owner:'charger:VP:G1',spot:at(0,0),heading:15,deck_m:0,segments});
const walkSeg=(action,t0,from,to,speed=1)=>{const d=Math.hypot(to[0]-from[0],to[1]-from[1]);
  return {action,t0,t1:t0+d/speed,path:[at(...from),at(...to)],d:[0,d],cable:action==='walk'};};

test('a member of the crew stands in their place, walks the served path, stands at the job, and is back in their place', () => {
  const r=row([walkSeg('out',100,[0,0],[0,10]),{action:'plug',t0:110,t1:116,path:[at(0,10)],d:[0],heading:90},walkSeg('back',116,[0,10],[0,0])]);
  let p=crewPlace(r,90);
  near(p,0,0);assert.equal(p.action,'standby');assert.equal(p.heading,15);assert.ok(!p.walking,'standing');
  p=crewPlace(r,104);near(p,0,4);assert.ok(p.walking);assert.ok(Math.abs(p.heading)<.5,'facing the way they walk (north)');
  p=crewPlace(r,112);near(p,0,10);assert.ok(!p.walking);assert.equal(p.heading,90);assert.equal(p.action,'plug');
  p=crewPlace(r,121);near(p,0,5);assert.ok(Math.abs(Math.abs(p.heading)-180)<.5,'walking back the way they came');
  p=crewPlace(r,140);near(p,0,0);assert.equal(p.action,'standby');
  const waiting=row([walkSeg('out',100,[0,0],[3,4]),{action:'ready',t0:105,t1:null,path:[at(3,4)],d:[0],heading:200}]);
  p=crewPlace(waiting,500);near(p,3,4);assert.equal(p.heading,200);assert.equal(p.action,'ready');
});

test('a job heard of after it began is drawn from its start and catches up; a page opened mid-job is not held back', async () => {
  let time=200,answer={state_time:200,time_s:100,crew_schema:2,aircraft:[],crew:[row([])]};
  const l=new ScenarioPassengerLayer(C,scene,{load:async()=>answer,displayAnchor:()=>({time,epoch:1})});
  l.setShown(true);await l.refresh();
  const where=()=>{const p=l.people(scene.camera.positionWC).find(x=>x.crew);return p?metres(p.person):[0,0];};
  assert.equal(l.people(scene.camera.positionWC).length,0,'nobody on the deck before dispatch');
  // the screen keeps drawing them there until the next answer, which says they set off eight seconds ago
  for(;time<208;time+=8/60)where();
  time=208;answer={state_time:208,time_s:108,crew_schema:2,aircraft:[],crew:[row([walkSeg('out',100,[0,0],[0,20])])]};
  await l.refresh();
  let last=where();
  assert.ok(Math.hypot(...last)<.3,`drawn from (within a step of) the start, not 8 m along: ${last}`);
  let steps=0;
  for(;time<240;time+=1/30){
    const now=where(),step=Math.hypot(now[0]-last[0],now[1]-last[1]);
    assert.ok(step<1*(1+CATCH_UP_RATE)/30+1e-6,`never more than the catching-up pace: ${step}`);
    last=now;steps++;
  }
  near(l.people(scene.camera.positionWC).find(x=>x.crew).person,0,20,.05);  // caught up: where the walk ends
  // A page opened while they are walking draws them where they are.
  const fresh=new ScenarioPassengerLayer(C,scene,{load:async()=>({state_time:308,time_s:108,crew_schema:2,aircraft:[],
    crew:[row([walkSeg('out',100,[0,0],[0,20])])]}),displayAnchor:()=>({time:308,epoch:1})});
  fresh.setShown(true);await fresh.refresh();
  const [e,n]=metres(fresh.people(scene.camera.positionWC).find(x=>x.crew).person);
  assert.ok(Math.abs(Math.hypot(e,20-n)-12)<.05,'twelve seconds from the job, as the plan says');
});

test('a boarding that began between answers starts from the queue instead of jumping people along their walk', async () => {
  const walk=(phase,elapsed)=>({aircraft_id:'A',flight_id:'F1',phase,elapsed_s:elapsed,deck_m:0,duration_s:40,
    walk:{count:1,path:[at(0,0),at(0,20)],distances_m:[0,20],release_s:[2],walk_mps:1,walk_s:20,enter_s:1,duration_s:40}});
  let time=100,answer={state_time:100,time_s:100,aircraft:[walk('gathering',-.5)]};
  const l=new ScenarioPassengerLayer(C,scene,{load:async()=>answer,displayAnchor:()=>({time,epoch:1})});
  l.setShown(true);await l.refresh();
  time=112;answer={state_time:112,time_s:112,aircraft:[walk('boarding',11.7)]};await l.refresh();
  const person=()=>l.people(scene.camera.positionWC).find(x=>!x.crew)?.person;
  assert.ok(!person() || metres(person())[1]<.5,'at the start of the walk, not ten metres along it');
  time=125;assert.ok(metres(person())[1]>2,'and walking');
});

test('the stair comes out once its stair hand is beside it, and the people getting off wait for it', () => {
  const schedule={count:2,release_s:[2,4],duration_s:20,walk_mps:1.15,alighting:true,passenger_routes:[{},{}],
    crew:{path:[at(0,0),at(0,7)],distances_m:[0,7],walk_mps:1.4,wait_m:4,at_post_s:3/1.4,hold_s:1.5,face:at(3,7)}};
  const {open,close}=stairTimes(schedule);
  assert.ok(Math.abs(open-3/1.4)<1e-9 && Math.abs(close-(20-1.2+1.5))<1e-9);
  assert.equal(stepsUnfold(schedule,open-.01),0,'not before the hand is there');
  assert.ok(stepsUnfold(schedule,open+.8)>.4 && stepsUnfold(schedule,open+5)===1);
  // the hand: waiting 4 m along their way while the aircraft taxis in, then to the stair
  near(crewAt(schedule,-1),0,4);assert.equal(crewAt(schedule,-1).action,'idle');
  near(crewAt(schedule,0),0,4);near(crewAt(schedule,3/1.4+.1),0,7);
  // nobody steps out until the hold is over (a person released at 2 s is still aboard at 3 s)
  const state=walkersAt({...schedule,path:[at(0,7),at(0,0)],distances_m:[0,7],walk_s:7,enter_s:1.2,
    passenger_routes:undefined},3);
  assert.equal(state.passengers[0].elapsed,3-1.5-2);
});

test('only workers with an active job are on deck', async () => {
  const stations={VP:{deck_m:0,stands:{G1:[...at(0,0),...at(0,.8).map((v,i)=>v-at(0,0)[i]),15]}}};
  const answer={state_time:200,time_s:100,crew_schema:2,crew_stations:stations,crew_asset_id:'kenney_blocky_person_q',aircraft:[],
    crew:[{...row([walkSeg('out',90,[0,0],[0,20])]),owner:'charger:VP:G1'}]};
  const l=new ScenarioPassengerLayer(C,scene,{load:async()=>answer,displayAnchor:()=>({time:200,epoch:1})});
  l.setShown(true);await l.refresh();
  const people=l.people(scene.camera.positionWC);
  const by=Object.fromEntries(people.map(p=>[p.owner,p]));
  assert.deepEqual(Object.keys(by),['charger:VP:G1']);
  const [e,n]=metres(by['charger:VP:G1'].person);assert.ok(n>8&&n<20&&Math.abs(e)<2);assert.ok(by['charger:VP:G1'].walking,'the charging hand is out on the job');
});

test('crew keeps turning and striding through consecutive day jobs, then faces equipment and returns',()=>{
  const job=row([{action:'out',t0:10,t1:14,path:[at(0,0),at(0,3),at(3,3)],d:[0,3,6]},
    walkSeg('walk',14,[3,3],[3,7],1.6), {action:'plug',t0:16.5,t1:20,path:[at(3,7)],d:[0],heading:270},
    walkSeg('back',20,[3,7],[0,0],1.2)]);
  let prior=crewPlace(job,9), worst=0;
  for(let i=1;i<=18*60;i++){
    const p=crewPlace(job,9+i/60);
    worst=Math.max(worst,Math.abs(((p.heading-prior.heading+540)%360)-180));
    prior=p;
  }
  assert.ok(worst<6.5,'degrees per frame '+worst);
  assert.equal(crewPlace(job,18).heading,270);
  assert.equal(crewPlace(job,12).stride_m,3);
  assert.ok(Math.abs(crewPlace(job,14.2).stride_m-6.32)<1e-6);
  assert.equal(crewPlace(job,27).heading,15);
});
