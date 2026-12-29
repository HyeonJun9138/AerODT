import {test} from 'node:test';
import assert from 'node:assert/strict';
import {StreetTrafficMesh} from '../../../visualization/web/street_traffic_mesh.js';
import {trafficTemplate,ROAD_SIZES} from '../../../visualization/web/street_traffic_mesh_shapes.js';

function harness(small=false){
  const resources=[];
  class Resource{
    constructor(options){Object.assign(this,options);resources.push(this);}
    destroy(){assert.ok(!this.closed);this.closed=true;}
    isDestroyed(){return !!this.closed;}
    copyFromArrayView(array){
      assert.ok(array.byteLength<=this.sizeInBytes);
      this.uploaded=array.slice();this.uploads=(this.uploads??0)+1;
    }
  }
  class Cartesian3{
    constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
    static clone(p,out){return Object.assign(out,p);}
    static subtract(a,b,out){return Object.assign(out,{x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});}
  }
  class BoundingSphere{constructor(center,radius){Object.assign(this,{center,radius});}}
  class Record{constructor(data){Object.assign(this,data);}}
  const C={Cartesian3,BoundingSphere,SceneMode:{SCENE3D:3},ComponentDatatype:{FLOAT:1},PrimitiveType:{TRIANGLES:1},
    Buffer:{createVertexBuffer:data=>new Resource(data)},BufferUsage:{STATIC_DRAW:0,DYNAMIC_DRAW:1},
    VertexArray:Resource,ShaderProgram:{fromCache:data=>new Resource(data)},ShaderSource:Record,
    DrawCommand:Record,Pass:{OPAQUE:0,TRANSLUCENT:1},RenderState:{fromCache:data=>data},BlendingState:{ALPHA_BLEND:1}};
  const members=new Set();
  const scene={camera:{positionWC:new Cartesian3(6000000,4300000,-2600000)},primitives:{
    add(p){members.add(p);return p;},remove(p){assert.ok(members.delete(p));p.destroy();},
  }};
  const mesh=new StreetTrafficMesh(C,{scene},{small});
  function frame(render=true){
    const commandList=[];
    for(const p of members)p.update({context:{},mode:3,camera:scene.camera,passes:{render},commandList});
    return commandList;
  }
  return {mesh,scene,frame,resources,members};
}
function actor(kind,id=1,extra={}){
  return {kind,id,position:{x:6000000.125,y:4300002,z:-2599999.75},angle:Math.PI/2,distance:24,...extra};
}
const uploaded=command=>command.vertexArray.attributes[2].vertexBuffer.uploaded;

test('all six instanced templates stay finite and small in both budgets',()=>{
  for(const kind of Object.keys(ROAD_SIZES)){
    const high=trafficTemplate(kind),mobile=trafficTemplate(kind,true);
    assert.ok(high.length>=mobile.length&&high.length/24<900&&mobile.length/24<500);
    for(const vertices of [high,mobile]){
      assert.equal(vertices.length%24,0);
      assert.ok(vertices.every(Number.isFinite));
      assert.ok(vertices.some((v,i)=>i%8===2&&v>1));
    }
  }
});

test('the fitted walker keeps its articulated joints and triangle budget',()=>{
  const high=trafficTemplate('walk'),mobile=trafficTemplate('walk',true);
  assert.ok(high.length/24<=336&&mobile.length/24<=196);
  for(const walker of [high,mobile]){
    const joints=new Set();
    for(let i=0;i<walker.length;i+=24){
      const joint=walker[i+3];
      joints.add(joint);
      assert.equal(walker[i+11],joint);
      assert.equal(walker[i+19],joint);
      if(Math.abs(joint)===5)assert.ok(walker[i+2]>=0&&walker[i+2]<.16);
    }
    assert.deepEqual([...joints].sort((a,b)=>a-b),[-5,-3,-2,-1,1,2,3,4,5]);
  }
});

test('one draw per occupied kind and a shared contact pass, with sub-metre precision',()=>{
  const {mesh,frame,scene,members,resources}=harness();
  const actors=Object.keys(ROAD_SIZES).map(kind=>actor(kind));
  mesh.draw(actors,1);
  assert.equal(frame(false).length,0);
  const draws=frame();
  assert.equal(draws.length,7);
  assert.equal(draws.filter(d=>d.pass===1&&d.instanceCount===6&&d.count===30).length,1);
  assert.deepEqual(Array.from(uploaded(draws[0]).slice(0,3)),[.125,2,.25]);
  assert.equal(uploaded(draws[0])[7],1);
  assert.equal(draws[0].uniformMap.u_night(),1);
  const count=resources.length;
  scene.camera.positionWC.x+=8;
  assert.equal(frame()[0].uniformMap.u_origin().x,-8);
  assert.equal(draws[0].vertexArray.attributes[2].vertexBuffer.uploads,1);
  mesh.draw(Array.from({length:230},(_,i)=>actor('car',i)),.5);
  const next=frame();
  assert.equal(next.length,2);
  assert.equal(next[0].instanceCount,230);
  assert.equal(next[0],draws[0]);
  assert.equal(resources.length,count);
  mesh.draw([],0);
  assert.equal(frame().length,0);
  mesh.destroy();mesh.destroy();
  assert.equal(members.size,0);
  assert.ok(resources.every(r=>r.closed));
});

test('signal phases, turn lamps, braking and walking joints change without rebuilding models',()=>{
  const {mesh,frame}=harness(true);
  const models=light=>[actor('signal',2,{light}),actor('pedSignal',3,{light}),
    actor('car',4,{turn:'right',braking:true,pitch:.08}),actor('walk',5,{step:Math.PI/2}),actor('walk',6,{step:null})];
  for(const [light,value] of [['red',10],['amber',11],['left',12],['green',13]]){
    mesh.draw(models(light),.48);
    const [vehicleSignal,pedestrianSignal,car,walk]=frame().filter(d=>d.pass===0);
    assert.equal(uploaded(vehicleSignal)[9],value);
    assert.equal(uploaded(pedestrianSignal)[9],value);
    assert.equal(uploaded(car)[10],6);
    assert.equal(uploaded(car)[11],1);
    assert.ok(Math.abs(uploaded(car)[12]-.08)<1e-6);
    assert.equal(uploaded(walk)[8],1);
    assert.equal(uploaded(walk)[24],0);
    assert.equal(uploaded(walk)[25],0);
  }
  mesh.destroy();
});

test('distant vehicles retain silhouettes and lamps without processing full wheel detail',()=>{
  for(const kind of ['car','van','bus']){
    const coarse=trafficTemplate(kind,false,true);
    assert.ok(coarse.length/24<120);
    for(const lamp of [3,4,5,6])assert.ok(coarse.some((v,i)=>i%8===7&&v===lamp));
  }
  const {mesh,frame}=harness();
  mesh.draw([actor('car'),actor('car',2,{distance:270}),actor('signal')],0);
  const draws=frame();
  assert.equal(draws.filter(d=>d.pass===1&&d.instanceCount===2&&d.count===6).length,1);
  assert.equal(draws.filter(d=>d.pass===0&&d.count<360).length,1);
  mesh.destroy();
});

test('pressure changes detail and shadow range independently without removing actors',()=>{
  for(const small of [false,true]){
    const {mesh,frame}=harness(small);
    const distances=small?[16,54,85,108,140,180]:[16,88,150,190,270,350];
    const vehicles=distances.map((distance,i)=>actor('car',i,{distance}));
    const full=trafficTemplate('car',small).length/8;
    const coarse=trafficTemplate('car',small,true).length/8;
    let close;
    for(const [level,detail,shadows] of [[undefined,3,5],[1,2,4],[2,1,2],[0,3,5]]){
      mesh.draw(vehicles,.7,level);
      const commands=frame();
      const near=commands.find(c=>c.count===full);
      const far=commands.find(c=>c.count===coarse);
      assert.equal(near.instanceCount,detail);
      assert.equal(far.instanceCount,vehicles.length-detail);
      assert.equal(commands.find(c=>c.pass===1).instanceCount,shadows);
      close??=uploaded(near).slice(0,16);
      assert.deepEqual(uploaded(near).slice(0,16),close);
    }
    mesh.destroy();
  }
});

test('idle frames only rebase cached positions and empty draws clear pending and visible traffic',()=>{
  const {mesh,frame,scene,resources}=harness();
  const a=actor('walk',1,{step:.5});
  mesh.draw([a],0,2);
  const commands=frame(),instances=commands.map(c=>c.vertexArray.attributes[2].vertexBuffer);
  const n=resources.length;
  a.position.y+=10;
  for(let i=0;i<15;i++){
    scene.camera.positionWC.y+=.25;
    assert.equal(frame(false).length,0);
    const next=frame();
    assert.equal(next.length,commands.length);
    for(let j=0;j<next.length;j++){
      assert.equal(next[j],commands[j]);
      assert.equal(next[j].uniformMap.u_origin().y,-.25*(i+1));
      assert.equal(instances[j].uploads,1);
      assert.equal(instances[j].uploaded[1],2);
    }
  }
  assert.equal(resources.length,n);
  mesh.draw([a],1,1);
  assert.equal(frame()[0],commands[0]);
  assert.equal(instances[0].uploads,2);
  assert.equal(instances[0].uploaded[1],8.25);
  mesh.draw([a],1);
  mesh.draw([],1);
  assert.equal(frame().length,0);
  assert.equal(instances[0].uploads,2);
  mesh.destroy();
});

test('growing a batch invalidates the old GPU buffer and its upload view',()=>{
  const {mesh,frame,resources}=harness(true);
  mesh.draw([actor('pedSignal',0,{light:'green'})],0);
  const first=frame()[0].vertexArray.attributes[2].vertexBuffer;
  mesh.draw(Array.from({length:210},(_,i)=>actor('pedSignal',i,{light:'red'})),0);
  const next=frame()[0];
  assert.equal(first.isDestroyed(),true);
  assert.equal(next.instanceCount,210);
  assert.equal(uploaded(next).length,16*210);
  assert.equal(uploaded(next)[16*209+9],10);
  mesh.destroy();
  assert.ok(resources.every(r=>r.closed));
});
