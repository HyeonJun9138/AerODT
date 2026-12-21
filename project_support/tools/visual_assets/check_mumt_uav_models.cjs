// Validate and draw the MUM-T unmanned models built by build_mumt_uav_models.py, and write the
// evidence that tool reads back: a Khronos validator report (gltf/<id>.json) and a browser
// receipt with the thumbnail it rendered (browser/<id>.json|.jpg) under data/workspace/visual_assets.
//
//   node check_mumt_uav_models.cjs <folder with <id>.glb> [id,id,...]
//
// The browser part is three.js r180 in headless Edge (SwiftShader) for the thumbnail and the
// measured size, then CesiumJS 1.143 (the dashboard's release, from its CDN) loading the same
// bytes the way the MUM-T layers do: Model.fromGltfAsync, forwardAxis X, upAxis Y, the
// environment map off. A receipt passes only if both load without a page error and Cesium
// finds every moving part the file records (moving_parts.js turns them through a roll right
// with the nose coming up, and the propellers through part of a turn).
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('../../environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../../..');
const vendor=path.join(root,'project_support/environment/visual_assets/node_modules/three');
const validator=require(path.join(root,'project_support/environment/visual_assets/node_modules/gltf-validator'));
const evidence=path.join(root,'data/workspace/visual_assets');
const IDS=['lowus_like','ew_uav_like','swarm_drone','rq4_global_hawk'];
const CESIUM='https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/';

async function threeRender(){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const model=(await new GLTFLoader().loadAsync('/model.glb')).scene;
  model.updateMatrixWorld(true);
  const box=new T.Box3(),point=new T.Vector3();let triangles=0;
  model.traverseVisible(o=>{
    const positions=o.geometry?.attributes.position;
    if(!positions)return;
    triangles+=(o.geometry.index?o.geometry.index.count:positions.count)/3;
    for(let i=0;i<positions.count;i++)box.expandByPoint(point.fromBufferAttribute(positions,i).applyMatrix4(o.matrixWorld));
  });
  const size=box.getSize(new T.Vector3()),centre=box.getCenter(new T.Vector3());
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.setSize(480,340);
  const scene=new T.Scene();
  scene.background=new T.Color('#121f35');
  scene.environment=new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.6;
  const sun=new T.DirectionalLight(0xfff4e6,3.0);sun.position.set(4,9,6);scene.add(sun);
  scene.add(new T.HemisphereLight(0xbfd4f0,0x3a3328,.45),model);
  const reach=Math.max(size.x,size.y,size.z);
  const camera=new T.PerspectiveCamera(26,480/340,reach/400,reach*40);
  const d=new T.Vector3(.75,.42,.62).normalize();
  camera.position.copy(centre).addScaledVector(d,reach*.5/Math.tan(13*Math.PI/180)*.92);
  camera.lookAt(centre);
  renderer.render(scene,camera);
  return {jpeg:renderer.domElement.toDataURL('image/jpeg',.9).split(',')[1],triangles,
    min:[box.min.x,box.min.y,box.min.z],max:[box.max.x,box.max.y,box.max.z],size:[size.x,size.y,size.z]};
}

const cesiumPage=`<!doctype html><html><head><meta charset="utf-8">
<link href="${CESIUM}Widgets/widgets.css" rel="stylesheet"><script src="${CESIUM}Cesium.js"></script>
<style>html,body,#v{margin:0;width:100%;height:100%;overflow:hidden}</style></head><body><div id="v"></div>
<script type="module">
const C=window.Cesium;
import {MovingParts} from '/moving_parts.js';
const viewer=new C.Viewer('v',{baseLayer:false,animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,
  sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false});
viewer.scene.globe.baseColor=C.Color.fromCssColorString('#4a5a46');
viewer.clock.currentTime=C.JulianDate.fromIso8601('2026-11-20T03:30:00Z');viewer.clock.shouldAnimate=false;
const position=C.Cartesian3.fromDegrees(127.5,37.0,3000);
const matrix=C.Transforms.headingPitchRollToFixedFrame(position,new C.HeadingPitchRoll(0,0,0));
const model=await C.Model.fromGltfAsync({url:'/model.glb',modelMatrix:matrix,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,
  environmentMapOptions:{enabled:false},minimumPixelSize:0});
viewer.scene.primitives.add(model);
await new Promise(r=>{const f=()=>model.ready?r():requestAnimationFrame(f);f();});
// Where the file's +X (nose) and -Z (port) land at heading 0, read from Cesium's own transforms.
const local=(x,y,z)=>{
  const m=C.Matrix4.multiply(matrix,C.Axis.Y_UP_TO_Z_UP,new C.Matrix4());
  const p=C.Matrix4.multiplyByPoint(m,new C.Cartesian3(x,y,z),new C.Cartesian3());
  const enu=C.Matrix4.inverse(C.Transforms.eastNorthUpToFixedFrame(position),new C.Matrix4());
  return C.Matrix4.multiplyByPoint(enu,p,new C.Cartesian3());
};
const nose=local(1,0,0),port=local(0,0,-1);
const radius=model.boundingSphere.radius;
viewer.camera.lookAt(position,new C.HeadingPitchRange(C.Math.toRadians(35),C.Math.toRadians(-28),radius*3.2));
// The moving parts: found by name, then a roll right with the nose coming up for half a second.
const record=window.__record??{surfaces:[],propellers:[]};
const parts=new MovingParts(C,model,record);
const before=new Map([...parts.surfaces,...parts.propellers].map(p=>[p.node,C.Matrix4.clone(p.node.matrix)]));
let attitude={roll:0,pitch:0};parts.update(1/30,attitude,true);
for(let k=0;k<15;k++){attitude={roll:attitude.roll+1.2,pitch:attitude.pitch+0.25};parts.update(1/30,attitude,true);}
const moved=[...parts.surfaces,...parts.propellers].filter(p=>!C.Matrix4.equalsEpsilon(before.get(p.node),p.node.matrix,1e-9)).map(p=>p.node.name);
const angles=Object.fromEntries(parts.surfaces.map(p=>[p.node.name,+(p.angle*180/Math.PI).toFixed(2)]));
window.__state={ready:true,radius,nose:[nose.x,nose.y,nose.z],port:[port.x,port.y,port.z],
  parts:{expected:record.surfaces.length+record.propellers.length,found:parts.size,moved,angles}};
</script></body></html>`;

function movingRecord(glb){
  // The parts as the file records them on its nodes (the same record asset.json carries).
  const json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString('utf8'));
  const out={surfaces:[],propellers:[]};
  for(const node of json.nodes){
    const part=node.extras?.aerodt_moving_part;
    if(part)(part.role==='propeller'?out.propellers:out.surfaces).push(part);
  }
  return out;
}

async function lightSides(glb){
  // Centre z of each primitive drawn with a light material, from the file's accessor bounds.
  const json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString('utf8'));
  const out={};
  for(const mesh of json.meshes)for(const prim of mesh.primitives){
    const name=json.materials[prim.material]?.name;
    if(!/^light_(red|green)$/.test(name))continue;
    const acc=json.accessors[prim.attributes.POSITION];
    out[name]=(acc.min[2]+acc.max[2])/2;
  }
  return out;
}

(async()=>{
  const folder=process.argv[2];
  if(!folder)throw new Error('Usage: node check_mumt_uav_models.cjs <folder with <id>.glb> [ids]');
  const ids=process.argv[3]?process.argv[3].split(','):IDS;
  await fs.mkdir(path.join(evidence,'gltf'),{recursive:true});
  await fs.mkdir(path.join(evidence,'browser'),{recursive:true});
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist']});
  let failed=0;
  try{
    for(const id of ids){
      const glb=await fs.readFile(path.join(folder,`${id}.glb`));
      const sha256=createHash('sha256').update(glb).digest('hex');
      const report=await validator.validateBytes(new Uint8Array(glb),{uri:`${id}.glb`,maxIssues:1000});
      await fs.writeFile(path.join(evidence,'gltf',`${id}.json`),JSON.stringify({asset_id:id,sha256,validator:validator.version(),
        issues:report.issues,info:report.info},null,2)+'\n');
      const errors=[];
      const page=await browser.newPage({viewport:{width:1280,height:800}});
      page.on('pageerror',e=>errors.push(String(e)));
      page.on('console',m=>{if(m.type()==='error')errors.push(m.text().slice(0,300));});
      await page.route('http://asset.local/**',route=>{
        const p=new URL(route.request().url()).pathname;
        if(p==='/three.html')return route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>'});
        if(p==='/cesium.html')return route.fulfill({contentType:'text/html',body:cesiumPage});
        if(p==='/model.glb')return route.fulfill({contentType:'model/gltf-binary',body:glb});
        if(p==='/moving_parts.js')return route.fulfill({contentType:'text/javascript',path:path.join(root,'digital_twin/visualization/web/moving_parts.js')});
        if(p.startsWith('/vendor/'))return route.fulfill({contentType:'text/javascript',path:path.join(vendor,p.slice(8))});
        return route.abort();
      });
      await page.goto('http://asset.local/three.html');
      const drawn=await page.evaluate(threeRender);
      const record=movingRecord(glb);
      await page.addInitScript(r=>{window.__record=r;},record);
      await page.goto('http://asset.local/cesium.html');
      await page.waitForFunction(()=>window.__state?.ready,null,{timeout:180000});
      await page.waitForTimeout(2500);
      const cesium=await page.evaluate(()=>window.__state);
      await page.screenshot({path:path.join(evidence,'browser',`${id}_cesium.png`)});
      await page.close();
      const lights=await lightSides(glb);
      const noseEast=cesium.nose[0]>0.99;
      const portNorth=cesium.port[1]>0.99&&(lights.light_red??-1)<0&&(lights.light_green??1)>0;
      const partsOk=cesium.parts.found===cesium.parts.expected&&cesium.parts.moved.length===cesium.parts.expected;
      const status=errors.length===0&&report.issues.numErrors===0&&noseEast&&portNorth&&partsOk?'passed':'failed';
      if(status!=='passed')failed++;
      await fs.writeFile(path.join(evidence,'browser',`${id}.jpg`),Buffer.from(drawn.jpeg,'base64'));
      const receipt={asset_id:id,sha256,status,
        scope:'three.js r180 in headless Microsoft Edge (SwiftShader): GLB load, shader compilation, the thumbnail and the measured bounds. CesiumJS 1.143.0 in headless Edge: Model.fromGltfAsync with forwardAxis X, upAxis Y and the environment map off, as the MUM-T layers draw aircraft; at heading 0 the file\'s +X (nose) points along local east and its -Z (port, where the red light is) along local north; moving_parts.js finds every recorded control surface and propeller node and moves each of them through a roll right with the nose coming up. Not a flight check.',
        renderer:'three.js r180 WebGL and CesiumJS 1.143.0 in headless Microsoft Edge (SwiftShader)',
        triangles:drawn.triangles,native_extent:Math.max(...drawn.size),scene_bounds:{min:drawn.min,max:drawn.max},
        cesium:{bounding_radius:cesium.radius,nose_enu:cesium.nose,port_enu:cesium.port,lights_z:lights},
        moving_parts:cesium.parts,
        gltf_errors:report.issues.numErrors,gltf_warnings:report.issues.numWarnings,errors};
      await fs.writeFile(path.join(evidence,'browser',`${id}.json`),JSON.stringify(receipt,null,2)+'\n');
      console.log(JSON.stringify({id,status,triangles:drawn.triangles,size:drawn.size.map(v=>+v.toFixed(3)),
        gltf:{errors:report.issues.numErrors,warnings:report.issues.numWarnings,infos:report.issues.numInfos},
        cesium_radius:+cesium.radius.toFixed(2),parts:`${cesium.parts.found}/${cesium.parts.expected} found, ${cesium.parts.moved.length} moved`,
        angles:cesium.parts.angles,errors:errors.slice(0,3)}));
    }
  }finally{await browser.close();}
  process.exitCode=failed?1:0;
})().catch(err=>{console.error(err);process.exitCode=1;});
