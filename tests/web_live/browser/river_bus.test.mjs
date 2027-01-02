import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {onTrack,readRiverBus,sailed,shipAt} from '../../../visualization/web/river_bus_track.js';
import {RiverBuses,RIVER_BUS_DETAIL,farMesh} from '../../../visualization/web/river_bus.js';
import {AFLOAT,MIRRORED,PLAIN,RIVER_BUS_FRAGMENT,RIVER_BUS_SLOTS,RIVER_BUS_VERTEX} from '../../../visualization/web/river_bus_shader.js';

const file=readFileSync(new URL('../../../models/visual_assets/environment/river_bus/river_bus.bin',import.meta.url));
const read=()=>readRiverBus(file.buffer.slice(file.byteOffset,file.byteOffset+file.length));
const data=await read();
const turn=a=>Math.atan2(Math.sin(a),Math.cos(a));
const rounds=Math.max(...data.lines.map(line=>line.round));

test('the file is small and whole',async()=>{
  assert.ok(file.length<120000,`${file.length} bytes`);
  assert.equal(data.vertices.length,data.corners*16);
  assert.equal(data.triangles.length,data.indices);
  for(const [name,mesh] of Object.entries(data.meshes)){
    let most=0;
    for(let k=0;k<mesh.indices;k++)most=Math.max(most,data.triangles[mesh.index+k]);
    assert.ok(most<mesh.vertices,name);
  }
  assert.ok(data.meshes.ship2.indices/3<20000&&data.meshes.ship1.indices/3<1500&&data.meshes.ship0.indices/3<400);
  await assert.rejects(readRiverBus(new ArrayBuffer(32)));
});

test('eight ships at eight piers, in the order of the river',()=>{
  assert.equal(data.ships.length,8);
  assert.deepEqual(data.piers.map(p=>p.name).sort(),['apgujeong','jamsil','magok','mangwon','oksu','seoulsup','ttukseom','yeouido']);
  for(const line of data.lines){
    // Every way begins where the one before it ended, and the round closes.
    line.legs.forEach(([way,departs,takes],k)=>{
      const [next,after]=line.legs[(k+1)%line.legs.length],wait=(k+1<line.legs.length?after:after+line.round)-departs-takes;
      assert.equal(way.split('>')[1],next.split('>')[0]);
      assert.ok(wait>=60&&wait<=(['magok','jamsil','yeouido'].includes(way.split('>')[1])?1700:150),`${way} waits ${wait} s`);     // longer at an end
    });
  }
  const east=data.lines.find(line=>line.name==='east').legs.map(([way])=>way.split('>')[0]);
  for(const by of ['apgujeong','oksu'])assert.ok(east.includes(by));
  // To the east the piers come from west to east, and back the other way round.
  const x=Object.fromEntries(data.piers.map(p=>[p.name,p.x]));
  let turns=0;
  east.forEach((name,k)=>{const next=east[(k+1)%east.length],before=east[(k+east.length-1)%east.length];if((x[next]-x[name])*(x[name]-x[before])<0)turns++;});
  assert.equal(turns,4);      // two rounds, each with one end at Yeouido and one at Jamsil
});

test('a ship never jumps in place, heading or speed',()=>{
  const now={},then={};
  for(let k=0;k<8;k++){
    shipAt(data,k,-1,then);
    for(let t=0;t<=rounds;t+=1){
      shipAt(data,k,t,now);
      assert.ok(Math.hypot(now.x-then.x,now.y-then.y)<7.2,`ship ${k} at ${t}`);
      assert.ok(Math.abs(turn(now.heading-then.heading))<.07,`ship ${k} turns at ${t}`);
      assert.ok(Math.abs(now.speed-then.speed)<.11,`ship ${k} speeds at ${t}`);
      assert.ok(Math.abs(now.level-then.level)<.02,`ship ${k} rises at ${t}`);
      Object.assign(then,now);
    }
  }
});

test('the round closes and any clock finds its place',()=>{
  for(let k=0;k<8;k++){
    const {line}=data.ships[k],a=shipAt(data,k,1234,{}),b=shipAt(data,k,1234+line.round*1e5,{}),c=shipAt(data,k,1234-line.round*3,{});
    assert.ok(Math.hypot(a.x-b.x,a.y-b.y)<.1&&Math.hypot(a.x-c.x,a.y-c.y)<.1);
  }
});

test('ships keep clear of one another and most of them are under way',()=>{
  let least=Infinity,moving=0,moments=0;
  for(let t=0;t<rounds;t+=3){
    const at=Array.from({length:8},(_,k)=>shipAt(data,k,t,{}));
    moments++;moving+=at.filter(s=>s.speed>1).length;
    for(let i=0;i<8;i++)for(let j=0;j<i;j++)least=Math.min(least,Math.hypot(at[i].x-at[j].x,at[i].y-at[j].y));
  }
  assert.ok(least>15.5,`${least} m`);       // between the middles: hulls of nine and a half metres that pass
  assert.ok(moving/moments>4,`${moving/moments} under way`);
});

test('a ship lies alongside its pier, by its rail and not in it',()=>{
  for(const [way,track] of Object.entries(data.tracks)){
    const [from,to]=way.split('>');
    for(const [share,name] of [[0,from],[1,to]]){
      const pier=data.piers.find(p=>p.name===name),s=onTrack(track,share),dx=s.x-pier.x,dy=s.y-pier.y;
      const c=Math.cos(pier.heading),n=Math.sin(pier.heading),along=dx*c+dy*n,out=-dx*n+dy*c;
      const edge=pier.kind==='large'?10.5:7.2;
      assert.ok(Math.abs(along)<8,`${way} ${along}`);
      assert.ok(out-4.75>edge-.2&&out-4.75<edge+2.4,`${way} lies ${out-4.75-edge} m off`);
      assert.ok(Math.abs(Math.sin(s.heading-pier.heading))<.03,way);
    }
  }
});

test('ships that meet keep to the right',()=>{
  for(const [there,back] of [['yeouido>apgujeong','apgujeong>yeouido'],['mangwon>magok','magok>mangwon'],['mangwon>yeouido','yeouido>mangwon'],['seoulsup>ttukseom','ttukseom>seoulsup']]){
    const a=data.tracks[there],b=data.tracks[back];
    let right=0,all=0;
    for(let u=.25;u<.76;u+=.02){
      const s=onTrack(a,u,{});let best=Infinity,side=0;
      for(let v=.1;v<.9;v+=.002){
        const o=onTrack(b,v,{}),d=Math.hypot(o.x-s.x,o.y-s.y);
        if(d<best){best=d;side=(o.x-s.x)*-Math.sin(s.heading)+(o.y-s.y)*Math.cos(s.heading);}
      }
      all++;if(side>0)right++;           // the other lane is to port
    }
    assert.ok(right/all>.85,`${there}: ${right} of ${all}`);
  }
});

test('way is gathered and lost softly',()=>{
  assert.equal(sailed(0,100,20,30,500).metres,0);
  assert.ok(Math.abs(sailed(100,100,20,30,500).metres-500)<1e-9);
  assert.equal(sailed(100,100,20,30,500).speed,0);
  assert.ok(sailed(50,100,20,30,500).speed>sailed(10,100,20,30,500).speed);
});

test('the far picture of all is one mesh with a slot for each',()=>{
  const far=farMesh(data),slots=new Set();
  for(let k=15;k<far.vertices.length;k+=16)slots.add(far.vertices[k]&15);
  assert.equal(slots.size,RIVER_BUS_SLOTS);
  assert.ok(far.vertices.length/16<65536);
  assert.equal(far.indices.length,2*far.count+far.plain);
  assert.ok(far.indices.every(i=>i<far.vertices.length/16));
});

test('the covered map primes a clipped bus triangle and retires just its scratch array',()=>{
  for(const end of ['linked','opened','arrived','limit','release']){
    let retired=0,released=0;
    const scene={aerodtCovered:false,requestRender(){}};
    const fleet=Object.assign(Object.create(RiverBuses.prototype),{
      scene,C:{SceneMode:{SCENE3D:3}},batches:new Map(),drawing(){
        this.program={destroy(){released++;}};
        return {
          make:(v,i)=>{assert.equal(v.byteLength,16);assert.deepEqual([...i],[0,0,0]);return {destroy(){retired++;}};},
          command:()=>({command:{},draw:{},part:{}}),
        };
      },
    });
    const frame={passes:{render:true},mode:3,commandList:[],useLogDepth:true};
    fleet.prepareOverview();assert.equal(fleet.program,undefined);
    scene.aerodtCovered=true;fleet.prepareOverview();fleet.prepareOverview();
    fleet.draw(frame);
    assert.equal(frame.commandList.length,1);
    assert.equal(fleet.starting,undefined);
    assert.equal(fleet.clock,undefined);
    if(end==='linked')frame.commandList[0].derivedCommands={logDepth:{command:{shaderProgram:{_program:{}}}}};
    if(end==='opened')scene.aerodtCovered=false;
    if(end==='arrived')fleet.active=true;
    if(end==='limit')for(let i=1;i<32;i++)fleet.draw(frame);
    if(end==='release')fleet.release();
    fleet.draw(frame);
    assert.equal(frame.commandList.length,end==='limit'?32:1);
    assert.equal(retired,1);assert.equal(released,end==='release'?1:0);
    fleet.release();fleet.release();
    assert.equal(retired,1);assert.equal(released,1);
  }
});

test('what floats is told to the air pass by an opacity it holds for solid',()=>{
  const air=readFileSync(new URL('../../../visualization/web/atmosphere_pass.js',import.meta.url),'utf8');
  for(const mark of [AFLOAT,MIRRORED,PLAIN])assert.match(air,new RegExp(`base\\.a\\*255\\.-${Math.round(mark*255)}\\.`));
  assert.ok(MIRRORED>Number(air.match(/held=base\.a>(\.\d+)/)[1]));
  for(const source of [RIVER_BUS_VERTEX,RIVER_BUS_FRAGMENT])assert.doesNotMatch(source,/undefined|NaN|\$\{/);
  assert.equal(RIVER_BUS_DETAIL.handheld.ships,1);
});
