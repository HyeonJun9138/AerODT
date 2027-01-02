// The vertiports seen from high up: their lights and their names (vertiport_lights.js, vertiport_names.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {BEAM_METRES,VertiportLights,beamMetres,lightSize,movedPorts,presenceMap} from '../../../visualization/web/vertiport_lights.js';
import {arrangeNames,beyondTheEdge,besideRing,SIDES} from '../../../visualization/web/vertiport_names.js';

test('only the aircraft-centre pick ignores the shaft of a port light',()=>{
  const scene={},port=Object.assign(Object.create(VertiportLights.prototype),{scene,screen:{},commands:['shaft']});
  const frame={passes:{pick:true},commandList:[]};
  scene.aerodtBeadPick={};port.update(frame);
  assert.equal(frame.commandList.length,0);
  scene.aerodtBeadPick=undefined;port.update(frame);
  assert.deepEqual(frame.commandList,['shaft']);
});

test('a beam is a kilometre or two high from far and shorter as one comes near',()=>{
  const [low,high]=BEAM_METRES.heights;
  assert.ok(beamMetres(low*.5)<beamMetres((low+high)/2)&&beamMetres((low+high)/2)<beamMetres(high));
  assert.ok(beamMetres(high,1)<=2800&&beamMetres(high,0)>=1000);
  assert.ok(beamMetres(high,1)>beamMetres(high,0),'a busy vertiport stands a little higher');
  assert.equal(beamMetres(high*3,.5),beamMetres(high,.5));
});

test('a light is smaller where a whole region lies on a small screen',()=>{
  assert.equal(lightSize(25),1,'over the city, on a desktop');
  assert.ok(lightSize(125)<.65&&lightSize(125)>=.56,'the region on a phone');
  assert.equal(lightSize(5000),.56);
});

test('a vertiport breathes when somebody lands or takes off there, and for nothing else',()=>{
  const port=(here,inbound,outbound)=>({here,inbound,outbound});
  const before=new Map([['landed',port(1,2,0)],['left',port(3,0,0)],['calm',port(4,1,1)],['more',port(1,0,0)]]);
  const after=new Map([['landed',port(2,1,0)],['left',port(2,0,1)],['calm',port(5,1,1)],['more',port(1,1,0)]]);
  assert.deepEqual([...movedPorts(before,after)].sort(),['landed','left']);
});

test('numbers may come as a map or as a plain object',()=>{
  assert.equal(presenceMap({a:{here:2,inbound:0,outbound:0}}).get('a').here,2);
  assert.equal(presenceMap(new Map([['a',{here:1}]])).get('a').here,1);
  assert.equal(presenceMap(null).size,0);
});

const port=(id,x,y,more={})=>({id,at:{x,y},width:60,height:20,ring:8,flat:4,beam:60,weight:0,on:false,side:null,...more});
const box=(p,side)=>{const place=besideRing(side,p.width,p.height,p.ring,p.flat);return {x:p.at.x+place.x,y:p.at.y+place.y,w:p.width,h:p.height};};
const meets=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;

test('no plate lies over another, over a light or over a beam',()=>{
  const ports=[];
  for(let i=0;i<24;i++)ports.push(port('p'+i,100+(i%6)*52,100+Math.floor(i/6)*34,{weight:i%5}));
  const sides=arrangeNames(ports),shown=ports.filter(p=>sides.get(p)).map(p=>[p,box(p,sides.get(p))]);
  assert.ok(shown.length>4&&shown.length<24,'some wait until there is room');
  for(const [p,a] of shown)for(const [q,b] of shown)if(p!==q){
    assert.ok(!meets(a,b),`${p.id} over ${q.id}`);
    assert.ok(!meets(a,{x:q.at.x-3,y:q.at.y-q.beam*.82,w:6,h:q.beam*.82}),`${p.id} over the beam of ${q.id}`);
  }
});

test('alone, a name stands under its light; the busier one keeps the better place',()=>{
  const one=port('a',100,100);assert.equal(arrangeNames([one]).get(one),SIDES[0]);
  const calm=port('calm',100,100),busy=port('busy',130,100,{weight:9}),sides=arrangeNames([calm,busy]);
  assert.equal(sides.get(busy),SIDES[0]);assert.notEqual(sides.get(calm),SIDES[0]);
});

test('while the map moves a plate keeps its side: it may step back, and none changes over',()=>{
  const a=port('a',100,100,{on:true,side:'below',weight:5}),b=port('b',104,100,{on:true,side:'below'}),c=port('c',400,100);
  const moving=arrangeNames([a,b,c],{rest:false,look:false});
  assert.equal(moving.get(a),'below');assert.equal(moving.get(b),null,'the less important one waits');
  assert.equal(moving.get(c),null,'and one that waits comes in once somebody has looked for room');
  assert.equal(arrangeNames([a,b,c],{rest:false,look:true}).get(c),'below');
});

test('no name goes under a window that stands over the map',()=>{
  const one=port('a',100,100),strip={x:0,y:104,width:400,height:60};
  const side=arrangeNames([one],{taken:[strip]}).get(one),at=box(one,side);
  assert.ok(!meets(at,{x:strip.x,y:strip.y,w:strip.width,h:strip.height}));
  const under=port('b',200,130);
  assert.equal(arrangeNames([under],{taken:[strip]}).get(under),null);
  // Nor is one cut in two by the edge of the picture.
  const edges=beyondTheEdge(1000,600),near=port('near',20,300);
  const kept=box(near,arrangeNames([near],{taken:edges}).get(near));
  assert.ok(kept.x>=2&&kept.x+kept.w<=998,'it goes to the side that lies inside');
  const out=port('out',-30,300);
  assert.equal(arrangeNames([out],{taken:edges}).get(out),null);
});
