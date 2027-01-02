import test from 'node:test';
import assert from 'node:assert/strict';
import {flightShaderModels,loadVisualModel,visualRotors} from '../../../visualization/web/visual_asset_loader.js';

const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve();};
// Cesium's own behaviour in small: every model of an address waits for one download, which ends when its request is
// cancelled, and then all of them fail together.
function engine() {
  const made=[],downloads=new Map();
  class Request {cancelled=false;cancel(){this.cancelled=true;downloads.get(this.url)?.fail();}}
  class Resource {constructor({url,request}){Object.assign(this,{url,request});request.url=url;}}
  const C={Axis:{X:0,Y:1},Request,Resource,
    CustomShader:class {constructor(options){Object.assign(this,options);}setUniform(){}destroy(){}},
    UniformType:{VEC4:'vec4',MAT4:'mat4'},Cartesian4:class {constructor(x=0,y=0,z=0,w=0){Object.assign(this,{x,y,z,w});}},Matrix4:class extends Array {},
    Model:{fromGltfAsync:({url:address,gltfCallback})=>{
      const url=address.url;
      if(!downloads.has(url)){
        const download={request:address.request};
        download.over=new Promise((resolve,reject)=>{
          download.finish=gltf=>{downloads.delete(url);resolve(gltf);};
          download.fail=()=>{downloads.delete(url);reject(new Error('cancelled'));};
        });
        download.over.catch(()=>{});
        downloads.set(url,download);
      }
      return downloads.get(url).over.then(gltf=>{
        gltfCallback?.(gltf);
        const model={url,destroy(){this.destroyed=true;}};made.push(model);return model;
      });
    }}};
  return {C,made,downloads};
}

test('a download is given up only when nobody waits for it, and lives long enough for the next try',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {C,made,downloads}=engine(),file={uri:'/cabin.glb'};
  const gone=new AbortController();
  const first=loadVisualModel(C,file,'a',null,20000,1,{signal:gone.signal}),second=loadVisualModel(C,file,'b',null,20000);
  const request=downloads.get('/cabin.glb').request;
  gone.abort();await assert.rejects(first,/no longer wanted/);
  t.mock.timers.tick(5000);await flush();
  assert.equal(request.cancelled,false,'the second aircraft still waits for the same file');
  t.mock.timers.tick(15000);await assert.rejects(second,/timeout/);
  t.mock.timers.tick(5000);await flush();
  const retry=loadVisualModel(C,file,'b',null,20000);
  assert.equal(downloads.get('/cabin.glb').request,request,'25 s of a slow line are not thrown away');
  t.mock.timers.tick(14000);downloads.get('/cabin.glb').finish({nodes:[]});await flush();
  const model=await retry;
  assert.equal(model.destroyed,undefined);
  assert.equal(made.filter(m=>m.destroyed).length,2,'the two that came too late are released');
  t.mock.timers.tick(60000);assert.equal(request.cancelled,false);
});

test('a file nobody asks for again is taken off the line: soon when its aircraft has gone, later after a time-out',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  for(const [why,early,late] of [['gone',1400,100],['time-out',11900,200]]){
    const {C,downloads}=engine(),stop=new AbortController();
    const wait=loadVisualModel(C,{uri:`/${why}.glb`},'a',null,20000,1,{signal:stop.signal});
    const {request}=downloads.get(`/${why}.glb`);
    if(why==='gone')stop.abort();else t.mock.timers.tick(20000);
    await assert.rejects(wait);
    t.mock.timers.tick(early);assert.equal(request.cancelled,false,why);
    t.mock.timers.tick(late);assert.equal(request.cancelled,true,why);
    await flush();assert.equal(downloads.size,0);
    // What is asked for after that is a download of its own.
    const again=loadVisualModel(C,{uri:`/${why}.glb`},'a',null,20000);
    assert.notEqual(downloads.get(`/${why}.glb`).request,request);
    downloads.get(`/${why}.glb`).finish({nodes:[]});await flush();await again;
  }
  const stopped=new AbortController();stopped.abort();
  const {C,downloads}=engine();
  await assert.rejects(loadVisualModel(C,{uri:'/never.glb'},'a',null,20000,1,{signal:stopped.signal}));
  assert.equal(downloads.size,0,'nothing is begun for an aircraft that has already gone');
});

const sweep=(name,channel)=>({name,turn:1,blur_node:`${name}_blur`,blade_node:`${name}_blade`,exposure_channel:channel});
const nodes=(...names)=>({nodes:names.map(name=>({name}))});
test('a flight model has its rotor shader before its first draw, chosen by the file itself',async()=>{
  const {C,downloads}=engine(),scene={},rotors={nodes:[sweep('r1',0)]};
  const load=async(uri,gltf,options)=>{
    const wait=loadVisualModel(C,{uri},'a',null,20000,1,options);
    downloads.get(uri).finish(gltf);await flush();return wait;
  };
  const exterior=await load('/light.glb',nodes('r1','r1_blur','r1_blade'),{rotors,scene});
  assert.deepEqual(Object.keys(exterior.customShader.uniforms),['u_aircraftWeather','u_snowCover','u_rotorExposure']);
  const cabin=await load('/full.glb',nodes('r1','r1_blur','r1_blade','KP2A_cabin_precision_trim'),{rotors,scene});
  assert.ok(cabin.customShader.uniforms.u_kp2Sky,'the detailed finish of the full rig');
  const wide=await load('/eighteen.glb',nodes('r1','r1_blur','r1_blade'),{rotors:{nodes:[sweep('r1',0),sweep('r9',9)]},scene});
  assert.ok(wide.customShader.uniforms.u_rotorExposureWide);
  const shell=await load('/bare.glb',nodes('r1'),{rotors,scene});
  assert.deepEqual(Object.keys(shell.customShader.uniforms),['u_aircraftWeather','u_snowCover'],'solid blades have no exposure channels');
  assert.notEqual(shell.customShader.uniforms.u_snowCover.value,cabin.customShader.uniforms.u_snowCover.value);
  assert.equal(shell.customShader.uniforms.u_aircraftWeather.value,cabin.customShader.uniforms.u_aircraftWeather.value);
  assert.equal((await load('/other.glb',nodes('r1','r1_blur','r1_blade'),{rotors})).customShader,undefined,
    'without its scene the finish would miss the light of the day: attached later, as before');
});

test('the record of moving parts belongs to the file that is drawn',()=>{
  const full={nodes:[sweep('r1',0)]},asset={rotors:{nodes:['base']},flight_visual:{rotors:full,distant_rotors:{axis:'y',nodes:[{name:'r1',exposure_channel:0}]}}};
  assert.equal(visualRotors(asset,{flight:true}),full);
  assert.deepEqual(visualRotors(asset,{flight:true,distant:true}),{axis:'y',nodes:full.nodes},'an earlier catalogue leaves the surface names out');
  asset.flight_visual.distant_rotors=full;assert.equal(visualRotors(asset,{flight:true,distant:true}),full);
  delete asset.flight_visual.distant_rotors;assert.equal(visualRotors(asset,{flight:true,distant:true}),null);
  assert.equal(visualRotors(asset,{flight:false}),asset.rotors);
  assert.equal(visualRotors(undefined,{}),null);
});

test('the loading screen warms the exteriors of a day, then its compact models, and no cabin rig',()=>{
  const rig=(id,extra={})=>[id,{uri:`/${id}.glb`,flight_visual:{uri:`/${id}-full.glb`,distant_uri:`/${id}-light.glb`,...extra}}];
  const assets=new Map([rig('a',{compact_uri:'/a-fleet.glb',distant_rotors:{nodes:[sweep('r1',0)]}}),rig('b'),['c',{uri:'/c.glb'}]]);
  const items=['a','b','c','a'].map(visual_asset_id=>({entity:{kind:'uam',source:'scenario',visual_asset_id}}));
  const models=flightShaderModels(assets,items);
  assert.deepEqual(models.map(m=>m.url),['/a-light.glb','/b-light.glb','/c.glb','/a-fleet.glb']);
  assert.equal(models[0].rotors.nodes[0].blur_node,'r1_blur','with the shader the aircraft will carry');
  assert.equal(models[1].rotors,null);
});
