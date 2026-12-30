import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {buildStreetPaths,laneOffset} from '../../../visualization/web/street_paths.js';
import {StreetFlow} from '../../../visualization/web/street_flow.js';
import {StreetFrames} from '../../../visualization/web/street_traffic_worker.js';
import {trafficHeight,attachBridgeLanes} from '../../../visualization/web/street_traffic_data.js';
import {selectTraffic} from '../../../visualization/web/street_visibility.js';
import {trafficClock,trafficView,TrafficBudget,StreetTraffic} from '../../../visualization/web/street_traffic.js';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';
import {roadOffset} from '../../../visualization/web/road_pavement.js';

const request=async url=>new Response(await readFile(
  new URL('../../../models'+url.replace('visual-assets','visual_assets'),import.meta.url)));
const [x,y,z]=siteFrame(127.0265,37.49198).point;
const eye={};
roadOffset({x,y,z},eye);
const near=(p,d)=>Math.hypot(p.x-eye.x,p.y-eye.y)<d;

test('Seoi intersection has turning cars, queues and a clear pedestrian phase on the shipped map',async()=>{
  const frames=new StreetFrames(false,request);
  await frames.sample({eye,seconds:0});
  const {flow}=frames,turns=new Set();
  let braking=0,walking=0,driving=0;
  for(let tick=0;tick<384;tick++){
    const t=tick/4,actors=flow.frame(t,eye);
    const people=actors.filter(p=>p.kind==='walk'&&p.step!=null&&near(p,40));
    const cars=flow.cars.filter(c=>near(c,52));
    walking+=people.length;
    for(const c of cars){
      if(c.path.turn)turns.add(c.path.turn);
      if(c.braking&&c.v<.1)braking++;
      if(c.v>4)driving++;
      for(const p of people){
        const dx=p.x-c.x,dy=p.y-c.y,u=Math.cos(c.angle),v=Math.sin(c.angle);
        assert.ok(Math.abs(dx*u+dy*v)>c.half+.17||Math.abs(dx*v-dy*u)>1.14);
      }
    }
    if(t===70){
      // Other cars can still approach the queue on a pedestrian green.
      const first=cars.filter(c=>c.path.controls.some(k=>Math.abs(k.at-c.s-c.half)<1));
      assert.ok(first.length>=2);
      assert.ok(first.every(c=>c.v<.2));
    }
  }
  assert.deepEqual(turns,new Set(['left','right']));
  assert.ok(braking>0&&driving>0&&walking>0);
});

test('paused and reduced-motion clocks do not move, replay seeks reset the local flow',async()=>{
  assert.equal(trafficClock(null,4500,false),4.5);
  assert.equal(trafficClock({hasClockRate:true,clockTime:()=>0},5000,false),0);
  assert.equal(trafficClock(null,6000,true),trafficClock(null,9500,true));
  const f=new StreetFrames(true,request);
  const a=await f.sample({eye,seconds:50});
  assert.ok(a.actors.length>0);
  assert.deepEqual(a,await f.sample({eye,seconds:50}));
  const b=await f.sample({eye,seconds:3});
  assert.ok(b.actors.every(p=>Number.isFinite(p.x+p.y+p.angle)));
  assert.ok(f.flow.cars.length<=255);
  assert.notDeepEqual(a.actors,b.actors);
});

const [u,v,w]=siteFrame(126.85,37.55).up;
const camera={positionCartographic:{height:62},directionWC:{x:-u,y:-v,z:-w},frustum:{fov:1.3}};
test('camera quotas independently limit people, cars and lights before any terrain lookup',()=>{
  const actors=Array.from({length:280},(_,id)=>['car','walk','signal'].map(kind=>
    ({x:eye.x+id/10,y:eye.y,kind,id}))).flat();
  for(const [small,counts] of [[true,[78,26,40]],[false,[230,72,100]]]){
    const list=selectTraffic(actors,eye,trafficView(camera),small);
    assert.deepEqual(['car','walk','signal'].map(k=>list.filter(p=>p.kind===k).length),counts);
  }
});

test('a released street worker cannot repopulate a high-altitude or disabled scene',()=>{
  const jobs=[],worker={postMessage:m=>jobs.push(m),terminate(){this.dead=true;}};
  const mesh={destroy(){this.dead=true;}};
  const C={Cartesian3:{clone:p=>p,dot:()=>1}};
  const scene={camera:{...camera}};
  const layer={realistic:true,pavement:{eye:{...eye,z:1}}};
  const t=new StreetTraffic(C,scene,{createWorker:()=>worker,createMesh:()=>mesh});
  t.update(0,1,layer,true);
  t.update(250,2,layer,true);
  assert.equal(jobs.length,1);
  scene.camera.positionCartographic={height:1200};
  t.update(500,3,layer,true);
  assert.ok(mesh.dead&&worker.dead);
  worker.onmessage({data:{...jobs[0],actors:[]}});
  assert.equal(t.current,null);
  assert.equal(layer.carRange,0);
});

function junction(){
  const node=(id,x,y,junction=false)=>({x,y,id,junction,out:[]});
  const west=node(1,-90,0),centre=node(2,0,0,true),north=node(3,0,90);
  const east=node(4,90,0),south=node(5,0,-90);
  const edge=(id,from,to,turns=[])=>{
    const road={id,from,to,turns,width:10.5,rank:2,lanes:3,opposite:0,speed:12};
    from.out.push(road);return road;
  };
  const edges=[edge(1,west,centre,[1,2,4]),edge(2,centre,north),
    edge(3,centre,east),edge(4,centre,south)];
  const stop={id:1,x:-13,y:0,angle:0,halfWidth:5,axis:0,offset:0,signal:true};
  return buildStreetPaths({edges},{stops:[stop],crossings:[]});
}
test('marked turn lanes connect only to their permitted exits and retain right-hand placement',()=>{
  const {lanes}=junction();
  const src=lanes.filter(l=>l.edge.id===1);
  assert.deepEqual(src.map(l=>l.links.map(link=>link.turn)),[['left'],[''],['right']]);
  for(const l of src){
    assert.equal(l.controls.length,1);
    assert.ok(Math.abs(l.path[0].y+laneOffset(l.edge,l.i))<.001);
    const link=l.links[0];
    assert.equal(link.target.i,l.i);
    assert.equal(link.path.at(-1).x,link.target.path[0].x);
    assert.equal(link.path.at(-1).y,link.target.path[0].y);
  }
});

test('red stops the bumper behind the bar, green releases through traffic before the left arrow',()=>{
  const network=junction(),flow=new StreetFlow(),centre={x:0,y:0};
  flow.install(network,centre,-12);
  flow.cars=[];
  const cells=new Map();
  for(const l of network.lanes.filter(l=>l.edge.id===1)){
    flow.add(l,l.controls[0].at-23,100+l.i,cells,false);
  }
  assert.equal(flow.cars.length,3);
  const [left,through,right]=flow.cars;
  const clearance=c=>c.path.controls[0].at-c.s-c.half;
  for(let k=-96;k<=0;k++)flow.frame(k/8,centre);
  for(const c of [left,through,right]){
    assert.ok(clearance(c)>0&&clearance(c)<1);
    assert.ok(c.braking&&c.v<.01);
  }
  for(let k=1;k<=4*8;k++)flow.frame(k/8,centre);
  assert.ok(through.x>-10&&right.x>-10);
  assert.ok(clearance(left)>0&&left.v<.01);
  for(let k=33;k<=22*8;k++)flow.frame(k/8,centre);
  assert.ok(left.y>0&&left.v>1);
});

test('shallow merging carriageways cannot both occupy the same estimated lanes upstream',()=>{
  const node=(id,x,y)=>({x,y,id,out:[],junction:true});
  const a=node(1,-120,10),b=node(2,-120,-10),c=node(3,0,0),d=node(4,80,0);
  const edges=[[a,c],[b,c],[c,d]].map(([from,to],i)=>{
    const e={id:i+1,from,to,width:10.5,rank:2,lanes:3,opposite:0,speed:13};
    from.out.push(e);return e;
  });
  const network=buildStreetPaths({edges},{stops:[],crossings:[]});
  const arrivals=network.lanes.filter(l=>l.end.to===c);
  assert.deepEqual(new Set(arrivals.map(l=>l.edge.from.id)),new Set([1,2]));
  assert.equal(new Set(arrivals.map(l=>l.links[0].target)).size,arrivals.length);
});

test('a bridge must have two unique joints and cannot overwrite a parallel or existing lane',()=>{
  const node=(x,y)=>({x,y,out:[]}),a=node(0,0),b=node(12,0),parallel=node(0,.25);
  const graph={nodes:new Map([[1,a],[2,parallel]]),edges:[]};
  const deck={x:0,y:0,u:1/6,v:0,left:[0,1],heights:[34,35,35],slope:[.04,.02,0]};
  const stub={way:81,lanes:2,start:[0,0],end:[12,0],via:[[6,0]],approach:[],deck};
  attachBridgeLanes(graph,[stub]);
  assert.equal(graph.edges.length,0);
  graph.nodes.set(3,b);
  graph.nodes.set(4,node(0,0));
  attachBridgeLanes(graph,[stub]);
  assert.equal(graph.edges.length,0);
  graph.nodes.delete(4);
  attachBridgeLanes(graph,[stub,stub]);
  assert.equal(graph.edges.length,1);
  assert.equal(parallel.out.length,0);
  const [edge]=a.out;
  assert.equal(edge.to,b);
  // Halfway to the next station each outer lane has its own crossfall.
  assert.ok(Math.abs(trafficHeight(edge,3,-5,30)-34.35)<1e-6);
  assert.ok(Math.abs(trafficHeight(edge,3,5,30)-34.65)<1e-6);
  assert.equal(trafficHeight(edge,12,1,30),35);
  assert.equal(trafficHeight(edge,12.1,1,30),30);
});

test('visible river spans carry traffic on the correct grade, even if the map loaded first',async()=>{
  const {places}=JSON.parse(await readFile(new URL(
    '../../../models/visual_assets/environment/road_bridges/index.json',import.meta.url)));
  for(const [site,total,ways] of [['vp001',5,[453143060,453143057]],['vp002',6,[471814499,471814501]]]){
    const bridges=places[site].traffic;
    assert.deepEqual(bridges.map(b=>b.way),ways);
    const {x,y,u,v}=bridges[0].deck,n=Math.hypot(u,v);
    const eye={x:x+100*u/n,y:y+100*v/n};
    const frames=new StreetFrames(false,request);
    const before=await frames.sample({eye,seconds:6});
    const onDeck=p=>p.deck?.heights;
    assert.ok(!before.actors.some(onDeck));
    const joined=await frames.sample({eye,seconds:6,bridges});
    assert.ok(joined.actors.some(onDeck));
    const {flow}=frames,network=flow.network;
    const spans=network.lanes.filter(l=>l.edge.via);
    assert.equal(spans.length,total);
    for(const lane of spans){
      assert.ok(lane.inbound>0&&lane.links.length>0);
      assert.equal(lane.controls.length,0);
      const {x,y}=lane.path[4];
      const level=trafficHeight(lane.edge,x,y,30);
      assert.ok(level>37&&level<41);
      assert.equal(trafficHeight({},x,y,30),30);
    }
    if(site==='vp001'){
      assert.equal(network.lanes.filter(l=>onDeck(l.edge)&&!l.edge.via).length,10);
      assert.ok(spans.filter(l=>l.edge.id===-453143060).every(l=>l.links.every(k=>onDeck(k.target.edge))));
    }
    const moving=await frames.sample({eye,seconds:7});
    assert.equal(flow.network,network);
    assert.ok(moving.actors.some(a=>onDeck(a)&&joined.actors.some(b=>a.id===b.id&&Math.hypot(a.x-b.x,a.y-b.y)>1)));
    assert.ok(flow.cars.length<=flow.limit);
    const unloaded=await frames.sample({eye,seconds:7,bridges:null});
    assert.ok(!unloaded.actors.some(onDeck));
    assert.ok(!flow.network.lanes.some(l=>l.edge.via));
  }
});

test('a moving camera retains nearby routes without duplicating seeded vehicle IDs',async()=>{
  const f=new StreetFrames(true,request);
  let previous;
  for(const shift of [0,201,403,201,0]){
    const {actors}=await f.sample({eye:{x:eye.x+shift,y:eye.y},seconds:10});
    const cars=actors.filter(p=>['car','bus','van'].includes(p.kind));
    const ids=new Set(cars.map(p=>p.id));
    assert.equal(ids.size,cars.length);
    if(previous)assert.ok(cars.some(c=>previous.has(c.id)));
    previous=ids;
  }
});

test('traffic pressure ignores deliberate pacing, resists single hitches and restores slowly',()=>{
  const b=new TrafficBudget();
  for(let i=0;i<16;i++)assert.equal(b.observe(i*90,{paceMs:60,frameMs:62}),0);
  assert.equal(b.observe(2000,{frameMs:90}),0);
  assert.equal(b.observe(2100,{frameMs:33}),0);
  assert.equal(b.observe(3000,{frameMs:55}),0);
  assert.equal(b.observe(3450,{frameMs:55}),1);
  b.observe(3500,{frameMs:60});
  assert.equal(b.observe(3950,{frameMs:60}),2);
  b.observe(4000,{frameMs:33});
  assert.equal(b.observe(7500,{frameMs:33}),2);
  assert.equal(b.observe(7600,{frameMs:33}),1);
  b.observe(7700,{frameMs:33});
  assert.equal(b.observe(11300,{frameMs:33}),0);
  assert.equal(b.observe(11400,{flying:true,quality:true}),0);
  assert.equal(b.observe(11500,{flying:true}),1);
  assert.equal(b.observe(12100,{capture:true,frameMs:90}),1);
  assert.equal(b.observe(13200,{capture:true,frameMs:90}),1);
});

test('workers send only the selected view and keep nearby cars across pressure changes',async()=>{
  for(const small of [false,true]){
    const f=new StreetFrames(small,request);
    const start=await f.sample({eye,seconds:3,view:trafficView(camera)});
    const all=f.flow.frame(3,eye);
    assert.deepEqual(start.actors,selectTraffic(all,eye,trafficView(camera),small));
    assert.ok(start.actors.length>0&&start.actors.length<all.length);
    const network=f.flow.network;
    const ids=f.flow.cars.filter(c=>near(c,80)).map(c=>c.id);
    const reduced=await f.sample({eye,seconds:3,view:trafficView(camera,2),level:2});
    assert.equal(network,f.flow.network);
    assert.equal(f.flow.time,3);
    assert.ok(ids.length>0&&ids.every(id=>f.flow.cars.some(c=>c.id===id)));
    assert.ok(reduced.actors.length<=(small?62:145));
    for(let i=1;i<=16;i++)await f.sample({eye,seconds:3+i/4,view:trafficView(camera,2),level:2});
    assert.ok(f.flow.cars.length<=(small?108:336));
    const seek=await f.sample({eye,seconds:30000,view:trafficView(camera,2),level:2});
    assert.equal(seek.seconds,30000);
    assert.ok(seek.actors.length>0&&seek.actors.every(p=>Number.isFinite(p.x+p.y+p.angle)));
  }
});

test('an empty region does not fetch map files or tick the street worker while stationary',async()=>{
  const frames=new StreetFrames(false,async()=>assert.fail('off map request'));
  const far=await frames.sample({eye:{x:65000,y:0},seconds:1,view:trafficView(camera)});
  assert.ok(far.empty);
  assert.deepEqual(far.actors,[]);
  const jobs=[],worker={postMessage:m=>jobs.push(m),terminate(){}};
  const mesh={draw(){},destroy(){}};
  const C={Cartesian3:{clone:p=>p,dot:()=>1}};
  const layer={realistic:true,pavement:{eye:{...eye,z:1}}};
  const t=new StreetTraffic(C,{camera,scene:{requestRender(){}}},
    {createWorker:()=>worker,createMesh:()=>mesh});
  t.update(0,0,layer,true);
  worker.onmessage({data:{...jobs[0],actors:[],empty:true}});
  t.update(1200,1,layer,true);
  assert.equal(jobs.length,1);
  layer.pavement.eye.x+=390;
  t.update(1400,2,layer,true);
  assert.equal(jobs.length,2);
  t.destroy();
});

test('stationary vehicles keep their terrain contacts across replies and idle draws reuse GPU data',()=>{
  const jobs=[],worker={postMessage:m=>jobs.push(m),terminate(){}};
  let draws=0,reads=0;
  const mesh={draw(){draws++;},destroy(){}};
  class Cartesian3 {
    static dot(){return 1;}
    static clone(p){return p;}
    static distance(){return 25;}
    static fromRadians(lon,lat,h,ellipsoid,p){p.x=1;p.y=1;p.z=h;}
  }
  const C={Cartesian3,Cartographic:{fromCartesian:()=>({longitude:0,latitude:0})}};
  const viewer={camera:{...camera,positionWC:{x:0,y:0,z:20}},
    scene:{globe:{getHeight(){reads++;return 4;}},requestRender(){}}};
  const layer={realistic:true,pavement:{eye:{...eye,z:1}},level:0};
  const t=new StreetTraffic(C,viewer,{createWorker:()=>worker,createMesh:()=>mesh});
  const send=(time,x=eye.x)=>{
    worker.onmessage({data:{eye,seconds:time,actors:[{kind:'car',id:1,x,y:eye.y,angle:0}]}});
    t.received=time*1000;
  };
  t.update(0,0,layer,true);send(0);
  t.update(75,0,layer,true);
  assert.equal(reads,3);
  assert.equal(draws,1);
  t.update(115,0,layer,true);
  assert.equal(draws,1);
  t.update(135,.14,layer,true);send(.14);
  t.update(220,.14,layer,true);
  assert.equal(reads,3);
  t.update(235,.24,layer,true);send(.24,eye.x+4);
  t.update(320,.24,layer,true);
  assert.equal(reads,6);
  t.update(900,.24,layer,true);
  assert.equal(reads,9);
  t.destroy();
});
