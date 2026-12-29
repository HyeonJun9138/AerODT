import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {TrafficSource,trafficHeight} from '../../../visualization/web/street_traffic_data.js';
import {siteFrame} from '../../../visualization/web/skyline_mesh.js';
import {roadOffset} from '../../../visualization/web/road_pavement.js';

const file=await readFile(new URL('../../../models/visual_assets/environment/street_lights/capital_traffic.bin',import.meta.url));
const ports=JSON.parse(await readFile(new URL('../../../data/simulation/examples/seoul_uam/vertiports.json',import.meta.url)))
  .vertiports.filter(v=>v.group==='수도권');

function centre(port){
  const [x,y,z]=siteFrame(port.longitude,port.latitude).point,p={};
  roadOffset({x,y,z},p);
  return [p.x,p.y];
}

function ranges(){
  const reads=[];
  const source=new TrafficSource(async(url,{headers})=>{
    assert.match(url,/capital_traffic\.bin$/);
    const [first,last]=headers.Range.slice(6).split('-').map(Number);
    if(first)assert.equal(headers['If-Range'],'"test"');
    reads.push(last-first+1);
    return new Response(file.subarray(first,last+1),{status:206,
      headers:{'Content-Range':'bytes '+first+'-'+last+'/'+file.length,ETag:'"test"'}});
  });
  return {reads,source};
}

function summary({edges}){
  return edges.map(e=>[e.id,e.from.id,e.from.x,e.from.y,e.to.id,e.to.x,e.to.y,e.width,e.lanes,e.opposite,
    e.from.junction,e.to.crossing,e.to.signal,e.bus,e.turns,e.rank,e.speed,e.bridge,e.ramp,e.deck,e.abutment]);
}

test('all capital sites read the same directed graph by ranges and in full',async()=>{
  assert.equal(ports.length,18);
  const full=new TrafficSource(async()=>new Response(file));
  const {source,reads}=ranges();
  for(const p of ports){
    const point=centre(p),offset=reads.length;
    const graph=await source.around(...point,1450);
    assert.ok(graph.edges.some(e=>e.length>100),p.id);
    assert.deepEqual(summary(graph),summary(await full.around(...point,1450)),p.id);
    assert.ok(reads.slice(offset).reduce((a,b)=>a+b,0)<file.length/8);
    const n=reads.length;
    const small=await source.around(...point,825);
    if(p.id!=='VP015')assert.ok(small.edges.length,p.id);
    assert.equal(reads.length,n);
    assert.ok(source.map.cells.size<=12);
    for(const e of graph.edges){
      assert.ok(graph.nodes.get(e.from.id)===e.from&&graph.nodes.get(e.to.id)===e.to&&e.from.out.includes(e));
      assert.ok(e.lanes>=1&&e.lanes+e.opposite<=10&&e.turns.length===e.lanes);
      assert.ok(e.speed>=10/3.6&&e.speed<=120/3.6);
      if(e.opposite)assert.ok(e.to.out.some(r=>r.to===e.from&&r.lanes===e.opposite));
    }
  }
});

test('IDs are stable across a moving window and a reload, including turns and controls',async()=>{
  const [x,y]=centre(ports.find(p=>p.id==='VP012'));
  const {source}=ranges();
  const [first,second]=await Promise.all([source.around(x,y),source.around(x+400,y-400)]);
  const same=new Map(second.edges.map(e=>[e.id,e]));
  assert.ok(first.edges.some(e=>e.turns.some(mask=>mask&1)));
  assert.ok(first.edges.some(e=>e.to.signal)&&first.edges.some(e=>e.to.crossing)&&first.edges.some(e=>e.to.junction));
  const common=first.edges.filter(e=>same.has(e.id));
  assert.ok(common.length>500);
  for(const e of common){
    const other=same.get(e.id);
    assert.equal(other.from.id,e.from.id);
    assert.equal(other.to.id,e.to.id);
    assert.deepEqual(other.turns,e.turns);
  }
  assert.deepEqual(summary(first),summary(await ranges().source.around(x,y)));
});

test('traffic stops before pavement coverage ends at the map boundary',async()=>{
  const {source}=ranges();
  for(const [x,y] of [[-4671,20480],[23018,-20480]]){
    const {edges}=await source.around(x,y);
    assert.ok(edges.length);
    for(const e of edges)assert.ok(Math.max(Math.abs(e.from.y),Math.abs(e.to.y))<=20480-129);
  }
});

test('only the two actual decks rise above the independent lower street',async()=>{
  const {source}=ranges();
  const graph=await source.around(...centre(ports.find(p=>p.id==='VP013')));
  const spans=graph.edges.filter(e=>e.bridge);
  assert.equal(spans.length,2);
  for(const e of spans){
    assert.equal(e.lanes,4);
    assert.equal(e.opposite,0);
    assert.equal(e.bus,2);
    assert.ok(e.deck>51.4&&e.deck<51.6);
    const ramp=e.to.out.find(r=>r.ramp);
    assert.ok(ramp);
    const {x,y}=ramp.abutment;
    assert.ok(Math.hypot(x-e.to.x,y-e.to.y)<.2);
    assert.equal(trafficHeight(ramp,x,y,40),trafficHeight(e,x,y,40));
    assert.ok(trafficHeight(ramp,x+52.5,y,40)>45);
    assert.ok(trafficHeight(ramp,x+105,y,40)<40.1);
    assert.ok(e.to.out.every(r=>r.deck===e.deck));
  }
  const lower=graph.edges.find(e=>!e.deck);
  assert.equal(trafficHeight(lower,lower.from.x,lower.from.y,40),40);
});

test('a changed validator discards partial cells, and missing or corrupt maps fail cleanly',async()=>{
  const point=centre(ports[0]);
  let fallback=0;
  const source=new TrafficSource(async(url,options)=>{
    if(!options){fallback++;return new Response(file);}
    const [a,b]=options.headers.Range.slice(6).split('-').map(Number);
    return new Response(file.subarray(a,b+1),{status:206,headers:{
      ETag:a?'"changed"':'"old"','Content-Range':'bytes '+a+'-'+b+'/'+file.length}});
  });
  const empty=await source.around(400000,10000);
  assert.equal(empty.edges.length,0);
  assert.equal(fallback,0);
  assert.ok((await source.around(...point)).edges.length);
  assert.equal(fallback,1);
  assert.ok(source.map.full);
  await assert.rejects(source.around(NaN,0),/Invalid traffic/);
  await assert.rejects(new TrafficSource(async()=>new Response(file.subarray(0,35))).around(...point));
  await assert.rejects(new TrafficSource(async()=>new Response('',{status:404})).around(...point));
});
