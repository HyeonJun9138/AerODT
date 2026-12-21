// Render the deck views from the same local GLBs used by the WebGL replay.
// Run with Node and the visual-assets environment's Three.js, Playwright and Edge.
// Pass --model <asset id> to refresh one aircraft in the existing set.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {chromium}=require('../../environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../../..');
const library=path.join(root,'digital_twin/model_library/visual_assets/aircraft/civilian');
const target=path.join(root,'user_application/web/domains/uam/vertiport_studio');
const vendor=path.join(root,'project_support/environment/visual_assets/node_modules/three');
const models=[
  ['projectairsim_airtaxi','AirTaxi','airtaxi',false],
  ['kp2a','KP-2A','kp2a',true],
  ['nasa_lift_cruise','NASA Lift + Cruise','nasa_lift_cruise',false],
];

async function render({rotors}){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const model=(await new GLTFLoader().loadAsync('/model.glb')).scene;
  for(const part of rotors.nodes??[]){
    const blur=part.blur_node&&model.getObjectByName(part.blur_node);
    if(blur)blur.visible=false;
  }
  for(const spec of rotors.tilt?.nodes??[]){
    if(!spec.offset_deg)continue;
    const hinge=model.getObjectByName(spec.name);
    if(!hinge)throw new Error('Missing hover hinge '+spec.name);
    const axis=new T.Vector3();axis[spec.axis]=1;
    hinge.quaternion.premultiply(new T.Quaternion().setFromAxisAngle(axis,spec.offset_deg*Math.PI/180));
  }
  // Link barrels and pistons are independent root nodes. Pose them from the
  // same measured endpoints as Cesium before calculating any image bounds.
  const links=rotors.tilt?.links??[];
  let linkageError=0;
  if(links.length){
    const {RotorLinkage,linkEndpoints}=await import('/rotor_linkage.js');
    // RotorLinkage writes all sixteen column-major entries. Three accepts
    // those entries directly, in place of the authored cruise transform.
    const linkage=new RotorLinkage({Matrix4:Array},links);
    const count=linkage.attach({getNode(name){
      const node=model.getObjectByName(name);
      if(node)return {set matrix(columns){node.matrix.fromArray(columns);node.matrixAutoUpdate=false;}};
    }});
    if(count!==links.length)throw new Error('Incomplete hover actuator linkage');
    model.updateMatrixWorld(true);
    for(const spec of links){
      const ends=linkEndpoints(spec,0);
      const along=(p,s)=>p.map((v,i)=>v+s*ends.direction[i]);
      const checks=spec.style==='ema'
        ?[[spec.barrel_node,ends.fixed,along(ends.fixed,1)],[spec.piston_node,ends.moving,along(ends.moving,-1)]]
        :[[spec.barrel_node,ends.fixed,ends.barrelEnd],[spec.piston_node,ends.pistonStart,ends.pistonEnd]];
      for(const [name,start,end] of checks){
        const matrix=model.getObjectByName(name).matrixWorld;
        for(const [y,expected] of [[0,start],[1,end]]){
          const actual=new T.Vector3(0,y,0).applyMatrix4(matrix);
          linkageError=Math.max(linkageError,actual.distanceTo(new T.Vector3(...expected)));
        }
      }
    }
    if(linkageError>1e-6)throw new Error('Hover actuator endpoint error (metres): '+linkageError);
  }
  model.updateMatrixWorld(true);
  const box=new T.Box3(),point=new T.Vector3();
  model.traverseVisible(o=>{
    const positions=o.geometry?.attributes.position;
    if(!positions)return;
    for(let i=0;i<positions.count;i++)box.expandByPoint(point.fromBufferAttribute(positions,i).applyMatrix4(o.matrixWorld));
  });
  const centre=box.getCenter(new T.Vector3()),size=box.getSize(new T.Vector3()),span=Math.max(size.x,size.z);
  const frameWidth=size.z*1.10,frameHeight=size.x*1.10;
  // +X is the nose and +Z is starboard for these three flight-ready assets.
  const frame={left:centre.z-frameWidth/2,top:-centre.x-frameHeight/2,width:frameWidth,height:frameHeight};
  const scene=new T.Scene(),renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});
  renderer.setClearColor(0,0);renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
  const pmrem=new T.PMREMGenerator(renderer);
  scene.environment=pmrem.fromScene(new RoomEnvironment(),.04).texture;
  scene.add(model,new T.HemisphereLight(0xeaf4ff,0x586c80,1.1));
  const light=new T.DirectionalLight(0xfff2df,2.2);light.position.set(4,8,-3);scene.add(light);
  const camera=new T.OrthographicCamera(-frameWidth/2,frameWidth/2,frameHeight/2,-frameHeight/2,.01,span*20);
  camera.up.set(1,0,0);camera.position.set(centre.x,centre.y+span*3,centre.z);camera.lookAt(centre);
  renderer.setSize(960,Math.round(960*frameHeight/frameWidth));renderer.render(scene,camera);
  const thumb=document.createElement('canvas');thumb.width=480;thumb.height=Math.round(480*frameHeight/frameWidth);
  thumb.getContext('2d').drawImage(renderer.domElement,0,0,thumb.width,thumb.height);
  const plan=thumb.toDataURL('image/png').split(',')[1];
  // The no-WebGL renderer uses real oblique views too. Each square is centred
  // at the model origin, lifted halfway from skid to roof.
  const cell=160,pitches=[12,36,62],directions=12;
  const atlas=document.createElement('canvas');atlas.width=cell*directions;atlas.height=cell*pitches.length;
  const g=atlas.getContext('2d'),extent=2.1*Math.hypot(Math.max(Math.abs(box.min.x),Math.abs(box.max.x)),Math.max(Math.abs(box.min.z),Math.abs(box.max.z)),size.y/2);
  const focus=new T.Vector3(0,centre.y,0);
  camera.left=camera.bottom=-extent/2;camera.right=camera.top=extent/2;camera.up.set(0,1,0);camera.updateProjectionMatrix();
  renderer.setSize(cell*2,cell*2);
  for(let row=0;row<pitches.length;row++)for(let col=0;col<directions;col++){
    const pitch=pitches[row]*Math.PI/180,yaw=col*2*Math.PI/directions;
    camera.position.set(-Math.cos(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.sin(yaw)*Math.cos(pitch)).multiplyScalar(span*3).add(focus);
    camera.lookAt(focus);renderer.render(scene,camera);g.drawImage(renderer.domElement,col*cell,row*cell,cell,cell);
  }
  return {plan,atlas:atlas.toDataURL('image/png').split(',')[1],linkageError,frame,span,bottom:box.min.y,height:size.y,atlasExtent:extent};
}

(async()=>{
  const args=process.argv.slice(2);
  const selected=args.length===2&&args[0]==='--model'?args[1]:null;
  if(args.length&&(!selected||!models.some(([id])=>id===selected))){
    throw new Error('Usage: node render_vertisim_aircraft.cjs [--model '+models.map(([id])=>id).join('|')+']');
  }
  const manifest=path.join(target,'aircraft_projections.js');
  const specs=selected?[...(await import(pathToFileURL(manifest).href)).PROJECTIONS]:[];
  if(selected&&!specs.some(s=>s.id===selected))throw new Error('Missing projection entry for '+selected);
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    for(const [id,name,prefix,useFlightRig] of models){
      if(selected&&id!==selected)continue;
      const meta=JSON.parse(await fs.readFile(path.join(library,id,'asset.json'),'utf8'));
      const source=useFlightRig?meta.flight_visual:meta.model,file=source.path;
      const glb=await fs.readFile(path.join(library,id,file));
      const sourceSha256=createHash('sha256').update(glb).digest('hex');
      if(source.sha256&&source.sha256!==sourceSha256)throw new Error(id+' asset.json SHA-256 does not match '+file);
      const displaySpan=meta.flight_visual?.display_extent_m??meta.display.reference_extent_m;
      const page=await browser.newPage();
      await page.route('http://asset.local/**',route=>{
        const p=new URL(route.request().url()).pathname;
        if(p==='/')return route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>'});
        if(p==='/model.glb')return route.fulfill({contentType:'model/gltf-binary',body:glb});
        if(p==='/rotor_linkage.js')return route.fulfill({contentType:'text/javascript',path:path.join(root,'digital_twin/visualization/web/rotor_linkage.js')});
        if(p.startsWith('/vendor/'))return route.fulfill({contentType:'text/javascript',path:path.join(vendor,p.slice(8))});
        return route.abort();
      });
      await page.goto('http://asset.local/');
      const {plan,atlas,linkageError,...measurements}=await page.evaluate(render,{rotors:useFlightRig?meta.flight_visual.rotors:meta.rotors});
      await page.close();
      await fs.writeFile(path.join(target,prefix+'_plan.png'),Buffer.from(plan,'base64'));
      await fs.writeFile(path.join(target,prefix+'_views.png'),Buffer.from(atlas,'base64'));
      const spec={id,name,prefix,file,sourceSha256,useFlightRig,displaySpan,...measurements};
      if(selected)specs[specs.findIndex(s=>s.id===id)]=spec;else specs.push(spec);
      console.log(name,file,sourceSha256,{span:spec.span,bottom:spec.bottom,hoverLinkErrorM:linkageError});
    }
    const json=JSON.stringify(specs,(_k,v)=>typeof v==='number'?Math.round(v*1e7)/1e7:v,2);
    await fs.writeFile(manifest,'// Generated by render_vertisim_aircraft.cjs from the local flight meshes in hover pose.\nexport const PROJECTIONS='+json+';\n');
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
