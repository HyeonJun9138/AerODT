// Offline only: node project_support/tools/visual_assets/build_loading_aircraft.mjs [asset_id ...]
// Requires project_support/environment/visual_assets, Edge and ffmpeg with libwebp_anim.
// The Web dashboard never imports Three or starts a second renderer for its loading dialog.
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs';
import {join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from '../../environment/visual_assets/node_modules/playwright/index.mjs';

const root=fileURLToPath(new URL('../../../',import.meta.url));
const python=process.env.PYTHON || (process.platform==='win32'
  ? join(root,'project_support/environment/web_venv/Scripts/python.exe') : 'python3');
const ffmpeg=process.env.FFMPEG || 'ffmpeg';
const assets=join(root,'digital_twin/model_library/visual_assets/aircraft/civilian');
const branding=join(root,'user_application/web/shell/branding');
const out=join(branding,'rotors');
const readJson=file=>JSON.parse(readFileSync(file,'utf8'));

// Use the flight catalog's signed rotation, including its handedness correction for
// the original quads. The two KP2C attitudes share one wooden-propeller model.
const models=JSON.parse(execFileSync(python,['-c',`
import json
from pathlib import Path
from communication.python.drone_conventional_runtime import load_profiles as runway_profiles
from communication.python.drone_runtime import load_profiles
from user_application.drone_mission.catalog import read_catalog, read_runway_catalog
assets = Path("digital_twin/model_library/visual_assets/aircraft/civilian")
sites = Path("data/simulation/drone")
models = read_catalog(sites / "gwangnaru_rotor.json", load_profiles(), assets)["models"]
models += read_runway_catalog(sites / "gwangnaru_runway.json", runway_profiles(), assets)["models"]
print(json.dumps([{k: model.get(k) for k in ("model_url", "propellers", "tilt", "front_tilt_default_deg")} for model in models]))
`],{cwd:root,encoding:'utf8'}));
const rigs=models.map(model=>{
  const path=model.model_url.split('?')[0].split('/civilian/')[1];
  const runway=Boolean(model.tilt && model.front_tilt_default_deg===0);
  const hinges=(model.tilt?.nodes??[]).map(node=>({node,axis:model.tilt.axis,angle:model.front_tilt_default_deg}));
  return {id:path.split('/')[0]+(runway?'_runway':''),path,hinges,runway,props:model.propellers};
});

function axis(name){return [...'xyz'].map(letter=>Number(letter===name));}
for(const id of ['kp2a','kp2a_skid','joby_s4','amvlab_evtol','projectairsim_airtaxi']){
  const {flight_visual:visual}=readJson(join(assets,id,'asset.json'));
  const {nodes,axis:main,tilt}=visual.rotors;
  // Tilt from vertical is zero. The offsets move the authored cruise poses up.
  const hinges=tilt.nodes.map(h=>({node:h.name??h,axis:axis(h.axis??tilt.axis),angle:h.offset_deg??0}));
  const props=nodes.map(p=>({node:p.name,axis:axis(p.axis??main),turn:p.turn,blur:p.blur_node}));
  rigs.push({id,path:id+'/'+visual.path,forwardX:true,props,hinges,links:tilt.links});
}

async function prepare(rig){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const {scene:aircraft}=await new GLTFLoader().loadAsync('/model.glb');
  function find(name){
    const node=aircraft.getObjectByName(name);
    if(!node)throw new Error('Missing part '+name);
    return node;
  }
  function unit(axis){
    const vector=new T.Vector3(...axis);
    if(vector.lengthSq()!==1)throw new Error('Invalid shaft axis');
    return vector;
  }
  for(const hinge of rig.hinges){
    find(hinge.node).rotateOnWorldAxis(unit(hinge.axis),T.MathUtils.degToRad(hinge.angle));
  }
  if(rig.links?.length){
    const {RotorLinkage}=await import('/rotor_linkage.js');
    const {RIG_MATH,rigModel}=await import('/rig_math.js');
    new RotorLinkage(RIG_MATH,rig.links).attach(rigModel(aircraft));
  }
  const parts=rig.props.map(spec=>{
    const node=find(spec.node);
    if(spec.blur)find(spec.blur).visible=false;
    if(Math.abs(spec.turn)!==1)throw new Error('Invalid turn on '+spec.node);
    return {node,axis:unit(spec.axis),turn:spec.turn,rest:node.quaternion.clone()};
  });
  function rotate(phase){
    for(const {node,axis,turn,rest} of parts){
      node.quaternion.copy(rest);
      node.rotateOnAxis(axis,turn*phase);
    }
  }

  const scene=new T.Scene();
  scene.add(aircraft);
  const renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;
  renderer.toneMappingExposure=.84;
  const environment=new T.PMREMGenerator(renderer);
  scene.environment=environment.fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.53;
  // A softbox reflection keeps the thin carbon blades readable on the night
  // skyline. Leave wood, blade tips and the airframe finish as authored.
  for(const part of parts)part.node.traverseVisible(mesh=>{
    if(!mesh.isMesh || !/satin_carbon_blade|Carbon propeller|EVTOL_blade_composite/i.test(mesh.material.name))return;
    mesh.material=mesh.material.clone();
    mesh.material.envMap=scene.environment;
    mesh.material.envMapIntensity=2.6;
  });
  scene.add(new T.HemisphereLight(0xe6f4ff,0x93bee2,.58));
  const light=(colour,power,x,y,z)=>{
    const sun=new T.DirectionalLight(colour,power);
    sun.position.set(x,y,z);scene.add(sun);
  };
  light(0xfff8ec,1.65,2,5,3);
  light(0x8fdaff,2.6,-2,1,-3);
  const bounds=new T.Box3().setFromObject(aircraft,true);
  const center=bounds.getCenter(new T.Vector3()),radius=bounds.getSize(new T.Vector3()).length()*.65;
  const camera=new T.OrthographicCamera(-radius,radius,radius,-radius,.001,radius*8);
  const view=rig.forwardX?new T.Vector3(1.6,.8,-1.4):new T.Vector3(1.4,.8,1.6);
  camera.position.copy(center).addScaledVector(view,radius);camera.lookAt(center);
  // Fit the union of swept silhouettes, including the prop tips. Keep the camera
  // fixed through the loop so it never pumps in and out as the blades turn.
  const width=768,height=432,n=384;
  renderer.setSize(n,n);
  const gl=renderer.getContext(),pixels=new Uint8Array(n*n*4);
  let left=n,right=0,bottom=n,top=0;
  for(let i=0;i<8;i++){
    rotate(i*Math.PI/8);renderer.render(scene,camera);
    gl.readPixels(0,0,n,n,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      if(!pixels[(y*n+x)*4+3])continue;
      left=Math.min(left,x);right=Math.max(right,x);
      bottom=Math.min(bottom,y);top=Math.max(top,y);
    }
  }
  if(right<=left||top<=bottom)throw new Error('Empty view '+rig.id);
  const x=(right+left+1-n)*radius/n,y=(top+bottom+1-n)*radius/n;
  const scale=1.065*radius/n*Math.max((right-left+1)/width,(top-bottom+1)/height);
  camera.left=x-scale*width;camera.right=x+scale*width;
  camera.top=y+scale*height;camera.bottom=y-scale*height;camera.updateProjectionMatrix();
  renderer.setSize(width,height);
  window.renderFrame=phase=>{
    rotate(phase);renderer.render(scene,camera);
    return renderer.domElement.toDataURL().split(',')[1];
  };
}

const three=resolve(root,'project_support/environment/visual_assets/node_modules/three');
const html='<script type="importmap">'+JSON.stringify({imports:{
  'three':'/three/build/three.module.js','three/addons/':'/three/examples/jsm/'
}})+'</script>';
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--enable-unsafe-swiftshader']});
async function render(rig){
  const page=await browser.newPage();
  try{
    // All requests stay inside the local builder.
    const files=new Map([
      ['/model.glb',join(assets,rig.path)],
      ['/rotor_linkage.js',join(root,'digital_twin/visualization/web/rotor_linkage.js')],
      ['/rig_math.js',join(root,'user_application/web/library/model_gallery/rig_math.js')],
    ]);
    await page.route('**/*',route=>{
      const {pathname}=new URL(route.request().url());
      if(pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      const path=files.get(pathname)??resolve(three,'..','.'+pathname);
      if(!files.has(pathname)&&!path.startsWith(three+sep))return route.abort();
      return route.fulfill({path});
    });
    await page.goto('http://render.local/');
    await page.evaluate(prepare,rig);
    const frames=[];
    for(let i=0;i<30;i++){
      const data=await page.evaluate(angle=>window.renderFrame(angle),2*Math.PI*i/30);
      frames.push(Buffer.from(data,'base64'));
    }
    const webp=execFileSync(ffmpeg,['-loglevel','error','-f','image2pipe','-framerate','30','-i','pipe:0',
      '-an','-c:v','libwebp_anim','-pix_fmt','bgra','-quality','82','-compression_level','5','-loop','0','-f','webp','pipe:1'],
      {input:Buffer.concat(frames),maxBuffer:12*1024*1024});
    if(!webp.includes('ANMF'))throw new Error('No animated parts on '+rig.id);
    writeFileSync(join(out,rig.id+'.webp'),webp);
    console.log(rig.id,rig.props.length+' propellers',webp.length+' bytes');
  }finally{await page.close();}
}
try{
  mkdirSync(out,{recursive:true});
  const selected=process.argv.slice(2);
  for(const id of selected)if(!rigs.some(rig=>rig.id===id))throw new Error('Unknown aircraft '+id);
  for(const rig of rigs)if(!selected.length||selected.includes(rig.id))await render(rig);
}finally{await browser.close();}
