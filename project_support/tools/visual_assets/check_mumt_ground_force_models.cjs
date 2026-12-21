// Validate and draw the MUM-T MissionSim ground targets built by build_mumt_ground_force_models.py,
// and write the evidence that tool reads back: a Khronos validator report (gltf/<id>.json) and a
// browser receipt with the thumbnail it rendered (browser/<id>.json|.jpg) under
// data/workspace/visual_assets.
//
//   node check_mumt_ground_force_models.cjs <folder with <id>.glb> [id,id,...]
//
// Adapted from check_mumt_uav_models.cjs (left as it is): these are ground models, so there are
// no navigation lights and no control surfaces. The browser part is three.js r180 in headless Edge
// (SwiftShader) for the thumbnail and the measured size, then CesiumJS 1.143 (the dashboard's
// release, from its CDN) loading the same bytes the way the MUM-T layers draw models:
// Model.fromGltfAsync, forwardAxis X, upAxis Y, the environment map off. A receipt passes only if
// both load without a page error, the file's +X lands on local east and its -Z on local north at
// heading 0, the model stands on its origin (y = 0 is the ground: the ground skirt below it is no
// deeper than 1.6 m and the model rises above it), and Cesium finds every node the file records
// in aerodt_ground_part and turns each of them (train 30 degrees, elevate from rest to max).
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('../../environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../../..');
const vendor=path.join(root,'project_support/environment/visual_assets/node_modules/three');
const validator=require(path.join(root,'project_support/environment/visual_assets/node_modules/gltf-validator'));
const evidence=path.join(root,'data/workspace/visual_assets');
const IDS=['tank_like','apc_like','mrl_truck_like','howitzer_like','aa_gun_like','infantry_squad_like'];
const CESIUM='https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/';

async function threeRender(){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const model=(await new GLTFLoader().loadAsync('/model.glb')).scene;
  model.updateMatrixWorld(true);
  const box=new T.Box3(),above=new T.Box3(),point=new T.Vector3();let triangles=0;
  model.traverseVisible(o=>{
    const positions=o.geometry?.attributes.position;
    if(!positions)return;
    triangles+=(o.geometry.index?o.geometry.index.count:positions.count)/3;
    for(let i=0;i<positions.count;i++){
      point.fromBufferAttribute(positions,i).applyMatrix4(o.matrixWorld);
      box.expandByPoint(point);
      if(point.y>=-0.01)above.expandByPoint(point);
    }
  });
  const size=box.getSize(new T.Vector3()),seen=above.getSize(new T.Vector3()),centre=above.getCenter(new T.Vector3());
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.setSize(480,340);
  const scene=new T.Scene();
  scene.background=new T.Color('#121f35');
  scene.environment=new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.6;
  const sun=new T.DirectionalLight(0xfff4e6,3.0);sun.position.set(4,9,6);scene.add(sun);
  scene.add(new T.HemisphereLight(0xbfd4f0,0x3a3328,.45),model);
  // The thumbnail shows what stands above the ground; the skirt below is cut off by a ground disc.
  const reach=Math.max(seen.x,seen.y,seen.z);
  const ground=new T.Mesh(new T.CircleGeometry(reach*3,64),new T.MeshStandardMaterial({color:0x4a5040,roughness:1}));
  ground.rotation.x=-Math.PI/2;ground.position.y=-0.005;scene.add(ground);
  const camera=new T.PerspectiveCamera(26,480/340,reach/400,reach*40);
  const d=new T.Vector3(.75,.42,.62).normalize();
  camera.position.copy(centre).addScaledVector(d,reach*.5/Math.tan(13*Math.PI/180)*.92);
  camera.lookAt(centre);
  renderer.render(scene,camera);
  return {jpeg:renderer.domElement.toDataURL('image/jpeg',.9).split(',')[1],triangles,
    min:[box.min.x,box.min.y,box.min.z],max:[box.max.x,box.max.y,box.max.z],size:[size.x,size.y,size.z],
    visible:[seen.x,seen.y,seen.z]};
}

const cesiumPage=`<!doctype html><html><head><meta charset="utf-8">
<link href="${CESIUM}Widgets/widgets.css" rel="stylesheet"><script src="${CESIUM}Cesium.js"></script>
<style>html,body,#v{margin:0;width:100%;height:100%;overflow:hidden}</style></head><body><div id="v"></div>
<script type="module">
const C=window.Cesium;
const viewer=new C.Viewer('v',{baseLayer:false,animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,
  sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false});
viewer.scene.globe.baseColor=C.Color.fromCssColorString('#4a5a46');
viewer.clock.currentTime=C.JulianDate.fromIso8601('2026-11-20T03:30:00Z');viewer.clock.shouldAnimate=false;
const position=C.Cartesian3.fromDegrees(127.5,38.0,0);
const matrix=C.Transforms.headingPitchRollToFixedFrame(position,new C.HeadingPitchRoll(0,0,0));
const model=await C.Model.fromGltfAsync({url:'/model.glb',modelMatrix:matrix,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,
  environmentMapOptions:{enabled:false},minimumPixelSize:0});
viewer.scene.primitives.add(model);
await new Promise(r=>{const f=()=>model.ready?r():requestAnimationFrame(f);f();});
const local=(x,y,z)=>{
  const m=C.Matrix4.multiply(matrix,C.Axis.Y_UP_TO_Z_UP,new C.Matrix4());
  const p=C.Matrix4.multiplyByPoint(m,new C.Cartesian3(x,y,z),new C.Cartesian3());
  const enu=C.Matrix4.inverse(C.Transforms.eastNorthUpToFixedFrame(position),new C.Matrix4());
  return C.Matrix4.multiplyByPoint(enu,p,new C.Cartesian3());
};
const nose=local(1,0,0),port=local(0,0,-1),up=local(0,1,0);
const radius=model.boundingSphere.radius;
viewer.camera.lookAt(C.Cartesian3.fromDegrees(127.5,38.0,1),new C.HeadingPitchRange(C.Math.toRadians(35),C.Math.toRadians(-28),radius*2.6));
// The ground parts: found by name, each turned as the map turns it (on top of its authored matrix).
const records=window.__records??[];
const found=[],moved=[];
for(const r of records){
  const node=model.getNode(r.node);
  if(!node)continue;
  found.push(r.node);
  const authored=C.Matrix4.clone(node.originalMatrix??node.matrix);
  const angle=r.role==='train'?30:(Number(r.max_deg)||0)-(Number(r.rest_deg)||0);
  const axis=C.Cartesian3.normalize(new C.Cartesian3(...r.axis),new C.Cartesian3());
  const q=C.Quaternion.fromAxisAngle(axis,C.Math.toRadians(angle));
  node.matrix=C.Matrix4.multiplyByMatrix3(authored,C.Matrix3.fromQuaternion(q),new C.Matrix4());
  if(!C.Matrix4.equalsEpsilon(authored,node.matrix,1e-9))moved.push(r.node);
}
// The below-ground skirt is its own node, so a map that does not depth-test models against the
// terrain can hide it: hidden here too, as such a map would draw the model.
const skirt=window.__skirt?model.getNode(window.__skirt):null;
if(skirt)skirt.show=false;
viewer.scene.requestRender();
window.__state={ready:true,radius,nose:[nose.x,nose.y,nose.z],port:[port.x,port.y,port.z],up:[up.x,up.y,up.z],
  parts:{expected:records.length,found:found.length,moved},skirt:{expected:window.__skirt??null,found:Boolean(skirt)}};
</script></body></html>`;

function skirtNode(glb){
  const json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString('utf8'));
  return json.nodes.find(node=>node.extras?.aerodt_ground_skirt)?.name??null;
}

function groundRecords(glb){
  // The parts as the file records them on its nodes (the same records asset.json carries).
  const json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString('utf8'));
  return json.nodes.map(node=>node.extras?.aerodt_ground_part).filter(Boolean);
}

(async()=>{
  const folder=process.argv[2];
  if(!folder)throw new Error('Usage: node check_mumt_ground_force_models.cjs <folder with <id>.glb> [ids]');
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
        if(p.startsWith('/vendor/'))return route.fulfill({contentType:'text/javascript',path:path.join(vendor,p.slice(8))});
        return route.abort();
      });
      await page.goto('http://asset.local/three.html');
      const drawn=await page.evaluate(threeRender);
      const records=groundRecords(glb);
      const skirt=skirtNode(glb);
      await page.addInitScript(([r,s])=>{window.__records=r;window.__skirt=s;},[records,skirt]);
      await page.goto('http://asset.local/cesium.html');
      await page.waitForFunction(()=>window.__state?.ready,null,{timeout:180000});
      await page.waitForTimeout(2500);
      const cesium=await page.evaluate(()=>window.__state);
      await page.screenshot({path:path.join(evidence,'browser',`${id}_cesium.png`)});
      await page.close();
      const noseEast=cesium.nose[0]>0.99,portNorth=cesium.port[1]>0.99,upUp=cesium.up[2]>0.99;
      const grounded=drawn.min[1]>=-1.6&&drawn.min[1]<=0.01&&drawn.max[1]>0.5;
      const partsOk=cesium.parts.found===cesium.parts.expected&&cesium.parts.moved.length===cesium.parts.expected
        &&(cesium.skirt.expected===null||cesium.skirt.found);
      const status=errors.length===0&&report.issues.numErrors===0&&noseEast&&portNorth&&upUp&&grounded&&partsOk?'passed':'failed';
      if(status!=='passed')failed++;
      await fs.writeFile(path.join(evidence,'browser',`${id}.jpg`),Buffer.from(drawn.jpeg,'base64'));
      const receipt={asset_id:id,sha256,status,
        scope:'three.js r180 in headless Microsoft Edge (SwiftShader): GLB load, shader compilation, the thumbnail and the measured bounds (the model stands on y = 0, its ground skirt no deeper than 1.6 m). CesiumJS 1.143.0 in headless Edge: Model.fromGltfAsync with forwardAxis X, upAxis Y and the environment map off, as the MUM-T layers draw models; at heading 0 the file\'s +X (front) points along local east, its -Z (port) along local north and +Y up; every node recorded in aerodt_ground_part is found and turned about its axis (train 30 degrees, elevate from rest to max), and the below-ground skirt node (aerodt_ground_skirt) is found and can be hidden. Not an animation or terrain check.',
        renderer:'three.js r180 WebGL and CesiumJS 1.143.0 in headless Microsoft Edge (SwiftShader)',
        triangles:drawn.triangles,native_extent:Math.max(drawn.visible[0],drawn.visible[2]),
        scene_bounds:{min:drawn.min,max:drawn.max},visible_size:drawn.visible,
        cesium:{bounding_radius:cesium.radius,nose_enu:cesium.nose,port_enu:cesium.port,up_enu:cesium.up},
        ground_parts:cesium.parts,ground_skirt:cesium.skirt,
        gltf_errors:report.issues.numErrors,gltf_warnings:report.issues.numWarnings,errors};
      await fs.writeFile(path.join(evidence,'browser',`${id}.json`),JSON.stringify(receipt,null,2)+'\n');
      console.log(JSON.stringify({id,status,triangles:drawn.triangles,visible:drawn.visible.map(v=>+v.toFixed(3)),
        min_y:+drawn.min[1].toFixed(3),gltf:{errors:report.issues.numErrors,warnings:report.issues.numWarnings,infos:report.issues.numInfos},
        cesium_radius:+cesium.radius.toFixed(2),parts:`${cesium.parts.found}/${cesium.parts.expected} found, ${cesium.parts.moved.length} moved`,skirt:cesium.skirt,
        axes:{noseEast,portNorth,upUp},errors:errors.slice(0,3)}));
    }
  }finally{await browser.close();}
  process.exitCode=failed?1:0;
})().catch(err=>{console.error(err);process.exitCode=1;});
