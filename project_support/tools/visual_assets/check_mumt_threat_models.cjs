// Validate and draw the FighterSim air-defence sites built by build_mumt_threat_models.py, and
// write the evidence that tool reads back: a Khronos validator report (gltf/<id>.json) and a
// browser receipt with the thumbnail it rendered (browser/<id>.json|.jpg) under
// data/workspace/visual_assets.
//
//   node check_mumt_threat_models.cjs <folder with <id>.glb> [id,id,...] [folder for close-up views]
//
// The browser part is three.js r180 in headless Edge (SwiftShader) for the thumbnail and the
// measured size, then CesiumJS 1.143 (the dashboard's release, from its CDN) loading the same
// bytes the way the MUM-T layers draw models: Model.fromGltfAsync, forwardAxis X, upAxis Y, the
// environment map off. A receipt passes only if both load without a page error, the file's +X
// lands on local east and its -Z on local north at heading 0, and Cesium finds every ground part
// the file records and moves each one (a radar head swept, a launcher trained, rails elevated,
// an erector raised, a round hidden). Close-up views (optional) are three.js renders centred
// on the radar head and the first launcher, for looking at, not evidence.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('../../environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../../..');
const vendor=path.join(root,'project_support/environment/visual_assets/node_modules/three');
const validator=require(path.join(root,'project_support/environment/visual_assets/node_modules/gltf-validator'));
const evidence=path.join(root,'data/workspace/visual_assets');
const IDS=['sam_site_a_like','sam_site_b_like','sam_battery_c_like','manpads_team_like'];
const CESIUM='https://cesium.com/downloads/cesiumjs/releases/1.143/Build/Cesium/';

// Runs in the page: the thumbnail (and close-ups when `views` asks for them).
async function threeRender(views){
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
  const shoot=(w,h,focus,reach,dir,fov=26)=>{
    const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
    renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
    renderer.setSize(w,h);
    const scene=new T.Scene();
    scene.background=new T.Color('#121f35');
    scene.environment=new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(),.04).texture;
    scene.environmentIntensity=.6;
    const sun=new T.DirectionalLight(0xfff4e6,3.0);sun.position.set(40,90,60);scene.add(sun);
    const ground=new T.Mesh(new T.CircleGeometry(Math.max(size.x,size.z)*3,64),new T.MeshStandardMaterial({color:0x56603f,roughness:1}));
    ground.rotation.x=-Math.PI/2;ground.position.y=-0.01;scene.add(ground);
    scene.add(new T.HemisphereLight(0xbfd4f0,0x3a3328,.45),model);
    const camera=new T.PerspectiveCamera(fov,w/h,Math.max(.05,reach/400),reach*40);
    const d=new T.Vector3(...dir).normalize();
    camera.position.copy(focus).addScaledVector(d,reach*.5/Math.tan(fov/2*Math.PI/180)*.92);
    camera.lookAt(focus);
    renderer.render(scene,camera);
    const jpeg=renderer.domElement.toDataURL('image/jpeg',.9).split(',')[1];
    renderer.dispose();
    return jpeg;
  };
  const reach=Math.max(size.x,size.z);
  const jpeg=shoot(480,340,new T.Vector3(centre.x,0,centre.z),reach*.95,[.75,.55,.62]);
  const extra=(views??[]).map(v=>shoot(1280,860,new T.Vector3(...v.focus),v.reach,v.dir??[.75,.42,.62]));
  return {jpeg,extra,triangles,min:[box.min.x,box.min.y,box.min.z],max:[box.max.x,box.max.y,box.max.z],size:[size.x,size.y,size.z]};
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
const position=C.Cartesian3.fromDegrees(127.5,37.0,0.5);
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
viewer.camera.lookAt(position,new C.HeadingPitchRange(C.Math.toRadians(35),C.Math.toRadians(-32),radius*1.9));
// The ground parts: found by name, then each moved the way the map moves it.
const record=window.__record??[];
const found=record.map(r=>({r,node:model.getNode(r.node)})).filter(p=>p.node);
window.__move=()=>{
  const moved=[];
  for(const {r,node} of found){
    if(r.role==='round'){node.show=false;if(node.show===false)moved.push(r.node);continue;}
    const before=C.Matrix4.clone(node.matrix);
    const angle=(r.role==='elevate'||r.role==='erect')?(r.max_deg-r.rest_deg):30;
    const axis=C.Cartesian3.normalize(new C.Cartesian3(...r.axis),new C.Cartesian3());
    const q=C.Quaternion.fromAxisAngle(axis,C.Math.toRadians(angle));
    node.matrix=C.Matrix4.multiplyByMatrix3(C.Matrix4.clone(node.originalMatrix??node.matrix),C.Matrix3.fromQuaternion(q),new C.Matrix4());
    if(!C.Matrix4.equalsEpsilon(before,node.matrix,1e-9))moved.push(r.node);
  }
  viewer.scene.requestRender();
  return moved;
};
window.__state={ready:true,radius,nose:[nose.x,nose.y,nose.z],port:[port.x,port.y,port.z],up:[up.x,up.y,up.z],
  parts:{expected:record.length,found:found.length}};
</script></body></html>`;

function groundRecord(glb){
  // The parts as the file records them on its nodes (the same record asset.json carries).
  const json=JSON.parse(glb.subarray(20,20+glb.readUInt32LE(12)).toString('utf8'));
  return json.nodes.map(node=>node.extras?.aerodt_ground_part).filter(Boolean);
}

function closeups(record){
  const head=record.find(r=>r.role==='scan'||r.role==='spin');
  const train=record.find(r=>r.role==='train'||r.role==='erect');
  const views=[];
  if(head)views.push({focus:[head.at[0],head.at[1]+1.5,head.at[2]],reach:16,dir:[.8,.38,.55]});
  if(train)views.push({focus:[train.at[0],train.at[1]+1.0,train.at[2]],reach:train.role==='train'&&train.node==='launcher_mount'?2.6:14,dir:[.55,.35,-.75]});
  return views;
}

(async()=>{
  const folder=process.argv[2];
  if(!folder)throw new Error('Usage: node check_mumt_threat_models.cjs <folder with <id>.glb> [ids] [close-up folder]');
  const ids=process.argv[3]?process.argv[3].split(','):IDS;
  const viewsOut=process.argv[4]??null;
  await fs.mkdir(path.join(evidence,'gltf'),{recursive:true});
  await fs.mkdir(path.join(evidence,'browser'),{recursive:true});
  if(viewsOut)await fs.mkdir(viewsOut,{recursive:true});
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
      const record=groundRecord(glb);
      await page.goto('http://asset.local/three.html');
      const drawn=await page.evaluate(threeRender,viewsOut?closeups(record):[]);
      await page.addInitScript(r=>{window.__record=r;},record);
      await page.goto('http://asset.local/cesium.html');
      await page.waitForFunction(()=>window.__state?.ready,null,{timeout:180000});
      await page.waitForTimeout(2500);
      await page.screenshot({path:path.join(evidence,'browser',`${id}_cesium.png`)});
      const moved=await page.evaluate(()=>window.__move());
      await page.waitForTimeout(1500);
      await page.screenshot({path:path.join(evidence,'browser',`${id}_cesium_moved.png`)});
      const cesium=await page.evaluate(()=>window.__state);
      cesium.parts.moved=moved;
      await page.close();
      const noseEast=cesium.nose[0]>0.99,portNorth=cesium.port[1]>0.99,upUp=cesium.up[2]>0.99;
      const partsOk=cesium.parts.found===cesium.parts.expected&&moved.length===cesium.parts.expected;
      const status=errors.length===0&&report.issues.numErrors===0&&noseEast&&portNorth&&upUp&&partsOk?'passed':'failed';
      if(status!=='passed')failed++;
      await fs.writeFile(path.join(evidence,'browser',`${id}.jpg`),Buffer.from(drawn.jpeg,'base64'));
      if(viewsOut)for(const [k,jpeg] of drawn.extra.entries())await fs.writeFile(path.join(viewsOut,`${id}_view${k}.jpg`),Buffer.from(jpeg,'base64'));
      const receipt={asset_id:id,sha256,status,
        scope:'three.js r180 in headless Microsoft Edge (SwiftShader): GLB load, shader compilation, the thumbnail and the measured bounds. CesiumJS 1.143.0 in headless Edge: Model.fromGltfAsync with forwardAxis X, upAxis Y and the environment map off, as the MUM-T layers draw models; at heading 0 the file\'s +X (front) points along local east, its -Z along local north and +Y up; every recorded ground part node is found and moved the way the map moves it (radar heads swept, launchers trained, rails elevated and erectors raised to their engage angle, rounds hidden). Not a terrain or animation-timing check.',
        renderer:'three.js r180 WebGL and CesiumJS 1.143.0 in headless Microsoft Edge (SwiftShader)',
        triangles:drawn.triangles,native_extent:Math.max(...drawn.size),scene_bounds:{min:drawn.min,max:drawn.max},
        cesium:{bounding_radius:cesium.radius,front_enu:cesium.nose,port_enu:cesium.port,up_enu:cesium.up},
        ground_parts:cesium.parts,
        gltf_errors:report.issues.numErrors,gltf_warnings:report.issues.numWarnings,errors};
      await fs.writeFile(path.join(evidence,'browser',`${id}.json`),JSON.stringify(receipt,null,2)+'\n');
      console.log(JSON.stringify({id,status,triangles:drawn.triangles,size:drawn.size.map(v=>+v.toFixed(3)),
        gltf:{errors:report.issues.numErrors,warnings:report.issues.numWarnings,infos:report.issues.numInfos},
        cesium_radius:+cesium.radius.toFixed(2),parts:`${cesium.parts.found}/${cesium.parts.expected} found, ${moved.length} moved`,
        errors:errors.slice(0,3)}));
    }
  }finally{await browser.close();}
  process.exitCode=failed?1:0;
})().catch(err=>{console.error(err);process.exitCode=1;});
