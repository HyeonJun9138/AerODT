// Validate and draw the MUM-T FighterSim ground targets and jammers built by
// build_mumt_target_models.py, and write the evidence that tool reads back: a Khronos validator
// report (gltf/<id>.json) and a browser receipt with the thumbnail it rendered
// (browser/<id>.json|.jpg) under data/workspace/visual_assets.
//
//   node check_mumt_target_models.cjs <folder with <id>.glb> [id,id,...]
//
// The browser part is three.js r180 in headless Edge (SwiftShader) for the thumbnail and the
// measured size, then CesiumJS 1.143 (the dashboard's release, from its CDN) loading the same
// bytes the way the MUM-T map draws models: Model.fromGltfAsync, forwardAxis X, upAxis Y, the
// environment map off. A receipt passes only if both load without a page error, the file's +X
// (front) lands on local east and its -Z (port) on local north at heading 0, and Cesium finds
// every ground part the file records and moves it (turns it about its axis, or hides a round).
// Adapted from check_mumt_uav_models.cjs, which checks aircraft (lights, control surfaces).
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('../../environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../../..');
const vendor=path.join(root,'project_support/environment/visual_assets/node_modules/three');
const validator=require(path.join(root,'project_support/environment/visual_assets/node_modules/gltf-validator'));
const evidence=path.join(root,'data/workspace/visual_assets');
const IDS=['tel_ballistic_like','lra_gun_like','lra_mrl_like','command_post_like','gnss_jammer_like','datalink_jammer_like'];
const CESIUM='https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/';
// Where the thumbnail looks: the tunnel positions frame the vehicle at the mouth, not the hill.
const FOCUS={lra_gun_like:{centre:[2.5,2.2,0],reach:19},lra_mrl_like:{centre:[1.5,2.4,0],reach:14}};

async function threeRender(focus){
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
  const size=box.getSize(new T.Vector3());
  // Frame what stands above the ground (y > 0), or the given focus.
  const above=new T.Box3(new T.Vector3(box.min.x,Math.max(0,box.min.y),box.min.z),box.max.clone());
  const centre=focus?new T.Vector3(...focus.centre):above.getCenter(new T.Vector3());
  const aboveSize=above.getSize(new T.Vector3());
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.setSize(480,340);
  const scene=new T.Scene();
  scene.background=new T.Color('#121f35');
  scene.environment=new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.6;
  const sun=new T.DirectionalLight(0xfff4e6,3.0);sun.position.set(4,9,6);scene.add(sun);
  scene.add(new T.HemisphereLight(0xbfd4f0,0x3a3328,.45),model);
  const reach=focus?focus.reach:Math.max(aboveSize.x,aboveSize.y,aboveSize.z);
  const camera=new T.PerspectiveCamera(26,480/340,reach/400,reach*40);
  const d=new T.Vector3(.72,.5,.6).normalize();
  camera.position.copy(centre).addScaledVector(d,reach*.5/Math.tan(13*Math.PI/180)*.95);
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
const viewer=new C.Viewer('v',{baseLayer:false,animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,
  sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false});
viewer.scene.globe.baseColor=C.Color.fromCssColorString('#4a5a46');
viewer.clock.currentTime=C.JulianDate.fromIso8601('2026-11-20T03:30:00Z');viewer.clock.shouldAnimate=false;
const position=C.Cartesian3.fromDegrees(127.5,37.0,0);
const matrix=C.Transforms.headingPitchRollToFixedFrame(position,new C.HeadingPitchRoll(0,0,0));
const model=await C.Model.fromGltfAsync({url:'/model.glb',modelMatrix:matrix,forwardAxis:C.Axis.X,upAxis:C.Axis.Y,
  environmentMapOptions:{enabled:false},minimumPixelSize:0});
viewer.scene.primitives.add(model);
await new Promise(r=>{const f=()=>model.ready?r():requestAnimationFrame(f);f();});
// Where the file's +X (front) and -Z (port) land at heading 0, read from Cesium's own transforms.
const local=(x,y,z)=>{
  const m=C.Matrix4.multiply(matrix,C.Axis.Y_UP_TO_Z_UP,new C.Matrix4());
  const p=C.Matrix4.multiplyByPoint(m,new C.Cartesian3(x,y,z),new C.Cartesian3());
  const enu=C.Matrix4.inverse(C.Transforms.eastNorthUpToFixedFrame(position),new C.Matrix4());
  return C.Matrix4.multiplyByPoint(enu,p,new C.Cartesian3());
};
const front=local(1,0,0),port=local(0,0,-1),up=local(0,1,0);
const radius=model.boundingSphere.radius;
const focus=window.__focus;
const target=focus?C.Matrix4.multiplyByPoint(C.Matrix4.multiply(matrix,C.Axis.Y_UP_TO_Z_UP,new C.Matrix4()),new C.Cartesian3(...focus.centre),new C.Cartesian3()):position;
viewer.camera.lookAt(target,new C.HeadingPitchRange(C.Math.toRadians(focus?250:35),C.Math.toRadians(-24),focus?focus.reach*1.6:radius*2.2));
// The ground parts: found by name, then each turned 12 degrees about its axis (a round hidden).
const record=window.__record??[];
const moved=[],found=[];
for(const r of record){
  const node=model.getNode(r.node);
  if(!node)continue;
  found.push(r.node);
  if(r.role==='round'){node.show=false;if(node.show===false)moved.push(r.node);node.show=true;continue;}
  const before=C.Matrix4.clone(node.matrix);
  const axis=C.Cartesian3.normalize(new C.Cartesian3(...r.axis),new C.Cartesian3());
  const q=C.Quaternion.fromAxisAngle(axis,C.Math.toRadians(r.role==='erect'?60:r.role==='elevate'?25:40));
  node.matrix=C.Matrix4.multiplyByMatrix3(before,C.Matrix3.fromQuaternion(q),new C.Matrix4());
  if(!C.Matrix4.equalsEpsilon(before,node.matrix,1e-9))moved.push(r.node);
}
window.__state={ready:true,radius,front:[front.x,front.y,front.z],port:[port.x,port.y,port.z],up:[up.x,up.y,up.z],
  parts:{expected:record.length,found:found.length,moved}};
</script></body></html>`;

function groundRecord(glb){
  // The parts as the file records them on its nodes (the same record asset.json carries).
  const json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString('utf8'));
  return json.nodes.map(node=>node.extras?.aerodt_ground_part).filter(Boolean);
}

(async()=>{
  const folder=process.argv[2];
  if(!folder)throw new Error('Usage: node check_mumt_target_models.cjs <folder with <id>.glb> [ids]');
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
      const drawn=await page.evaluate(threeRender,FOCUS[id]??null);
      const record=groundRecord(glb);
      await page.addInitScript(([r,f])=>{window.__record=r;window.__focus=f;},[record,FOCUS[id]??null]);
      await page.goto('http://asset.local/cesium.html');
      await page.waitForFunction(()=>window.__state?.ready,null,{timeout:180000});
      await page.waitForTimeout(2500);
      const cesium=await page.evaluate(()=>window.__state);
      await page.screenshot({path:path.join(evidence,'browser',`${id}_cesium.png`)});
      await page.close();
      const frontEast=cesium.front[0]>0.99;
      const portNorth=cesium.port[1]>0.99;
      const upUp=cesium.up[2]>0.99;
      const partsOk=cesium.parts.found===cesium.parts.expected&&cesium.parts.moved.length===cesium.parts.expected;
      const status=errors.length===0&&report.issues.numErrors===0&&frontEast&&portNorth&&upUp&&partsOk?'passed':'failed';
      if(status!=='passed')failed++;
      await fs.writeFile(path.join(evidence,'browser',`${id}.jpg`),Buffer.from(drawn.jpeg,'base64'));
      const receipt={asset_id:id,sha256,status,
        scope:'three.js r180 in headless Microsoft Edge (SwiftShader): GLB load, shader compilation, the thumbnail and the measured bounds. CesiumJS 1.143.0 in headless Edge: Model.fromGltfAsync with forwardAxis X, upAxis Y and the environment map off, as the MUM-T map draws models; at heading 0 the file\'s +X (front) points along local east, its -Z (port) along local north and its +Y up; every recorded ground part node is found by name and moved (turned about its axis, or a round hidden). Not an animation or terrain-fit check.',
        renderer:'three.js r180 WebGL and CesiumJS 1.143.0 in headless Microsoft Edge (SwiftShader)',
        triangles:drawn.triangles,native_extent:Math.max(...drawn.size),scene_bounds:{min:drawn.min,max:drawn.max},
        cesium:{bounding_radius:cesium.radius,front_enu:cesium.front,port_enu:cesium.port,up_enu:cesium.up},
        ground_parts:cesium.parts,
        gltf_errors:report.issues.numErrors,gltf_warnings:report.issues.numWarnings,errors};
      await fs.writeFile(path.join(evidence,'browser',`${id}.json`),JSON.stringify(receipt,null,2)+'\n');
      console.log(JSON.stringify({id,status,triangles:drawn.triangles,size:drawn.size.map(v=>+v.toFixed(3)),
        gltf:{errors:report.issues.numErrors,warnings:report.issues.numWarnings,infos:report.issues.numInfos},
        cesium_radius:+cesium.radius.toFixed(2),parts:`${cesium.parts.found}/${cesium.parts.expected} found, ${cesium.parts.moved.length} moved`,
        errors:errors.slice(0,3)}));
    }
  }finally{await browser.close();}
  process.exitCode=failed?1:0;
})().catch(err=>{console.error(err);process.exitCode=1;});
