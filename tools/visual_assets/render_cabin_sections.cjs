// Cut a model open and draw the cut orthographically, to see the room a cockpit has: a side
// section on the centre line, a plan section at a height, and cross sections at stations.
// Grid lines every 0.1 m (bold every 0.5 m) are drawn in the model's own coordinates.
//
//   node render_cabin_sections.cjs --model <glb> --out <folder> [--box x0,x1,y0,y1,z0,z1] [--plan y] [--stations x,x,...]
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('../../data/workspace/environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../..');
const vendor=path.join(root,'data/workspace/environment/visual_assets/node_modules/three');

async function render({box,plan,stations,markers}){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {DRACOLoader}=await import('three/addons/loaders/DRACOLoader.js');
  const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
  const loader=new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('/vendor/examples/jsm/libs/draco/gltf/')).setMeshoptDecoder(MeshoptDecoder);
  const model=(await loader.loadAsync('/model.glb')).scene;
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.localClippingEnabled=true;renderer.outputColorSpace=T.SRGBColorSpace;
  const scene=new T.Scene();scene.background=new T.Color('#f4f6f8');
  scene.add(new T.AmbientLight(0xffffff,1.6));const sun=new T.DirectionalLight(0xffffff,1.4);sun.position.set(2,5,3);scene.add(sun);
  scene.add(model);
  const [x0,x1,y0,y1,z0,z1]=box;
  const materials=[];
  model.traverse(o=>{if(o.material)(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>{m.side=T.DoubleSide;materials.push(m);});});
  // Grid in a given plane.
  const grid=(axisA,axisB,fixed,fixedAxis,a0,a1,b0,b1)=>{
    const g=new T.Group();
    for(let a=Math.ceil(a0*10)/10;a<=a1+1e-9;a+=.1){const bold=Math.abs(a*2-Math.round(a*2))<1e-6;
      const p=[new T.Vector3(),new T.Vector3()];p[0][axisA]=a;p[1][axisA]=a;p[0][axisB]=b0;p[1][axisB]=b1;p[0][fixedAxis]=fixed;p[1][fixedAxis]=fixed;
      g.add(new T.Line(new T.BufferGeometry().setFromPoints(p),new T.LineBasicMaterial({color:bold?0x3a6fb0:0xb6c6d8})));}
    for(let b=Math.ceil(b0*10)/10;b<=b1+1e-9;b+=.1){const bold=Math.abs(b*2-Math.round(b*2))<1e-6;
      const p=[new T.Vector3(),new T.Vector3()];p[0][axisB]=b;p[1][axisB]=b;p[0][axisA]=a0;p[1][axisA]=a1;p[0][fixedAxis]=fixed;p[1][fixedAxis]=fixed;
      g.add(new T.Line(new T.BufferGeometry().setFromPoints(p),new T.LineBasicMaterial({color:bold?0x3a6fb0:0xb6c6d8})));}
    return g;
  };
  const marks=new T.Group();
  for(const m of markers??[]){const s=new T.Mesh(new T.SphereGeometry(.015,12,8),new T.MeshBasicMaterial({color:m.color??0xff3355}));s.position.set(...m.at);marks.add(s);}
  scene.add(marks);
  const out={};
  const shot=(name,clip,camPos,look,up,w,h,halfW,halfH,gridGroup)=>{
    for(const m of materials)m.clippingPlanes=clip;
    const cam=new T.OrthographicCamera(-halfW,halfW,halfH,-halfH,.01,100);
    cam.position.set(...camPos);cam.up.set(...up);cam.lookAt(new T.Vector3(...look));
    scene.add(gridGroup);renderer.setSize(w,h);renderer.render(scene,cam);scene.remove(gridGroup);
    out[name]=renderer.domElement.toDataURL('image/png').split(',')[1];
  };
  const cx=(x0+x1)/2,cy=(y0+y1)/2,cz=(z0+z1)/2;
  const sx=x1-x0,sy=y1-y0,sz=z1-z0;
  // Side section: keep z <= 0.002 (the near half removed), look from +z.
  const px=1400,scaleSide=px/sx;
  shot('side_section',[new T.Plane(new T.Vector3(0,0,-1),0.002)],[cx,cy,5],[cx,cy,0],[0,1,0],px,Math.round(sy*scaleSide),sx/2,sy/2,
    grid('x','y',.01,'z',x0,x1,y0,y1));
  // Plan section at height `plan`: keep y <= plan, look down from above.
  shot('plan_section',[new T.Plane(new T.Vector3(0,-1,0),plan)],[cx,5,cz],[cx,0,cz],[1,0,0],Math.round(sz*scaleSide),px,sz/2,sx/2,
    grid('x','z',plan+.001,'y',x0,x1,z0,z1));
  for(const s of stations){
    // Cross section at x = s: keep x <= s, look from ahead (+x) toward the tail.
    shot(`station_${s.toFixed(2)}`,[new T.Plane(new T.Vector3(-1,0,0),s)],[s+5,cy,cz],[s,cy,cz],[0,1,0],Math.round(sz*scaleSide),Math.round(sy*scaleSide),sz/2,sy/2,
      grid('z','y',s+.001,'x',z0,z1,y0,y1));
  }
  return out;
}

(async()=>{
  const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,value,index,all)=>index%2?pairs:[...pairs,[value.replace(/^--/,''),all[index+1]]],[]));
  const nums=s=>s.split(',').map(Number);
  if(!args.model||!args.out)throw new Error('Usage: node render_cabin_sections.cjs --model <glb> --out <folder> [--box ...] [--plan y] [--stations ...]');
  const glb=await fs.readFile(args.model);
  const box=nums(args.box??'1.0,3.2,0.3,1.7,-0.8,0.8'),plan=Number(args.plan??1.0),stations=nums(args.stations??'1.8,2.1,2.4');
  const markers=args.markers?JSON.parse(args.markers):[];
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist']});
  try{
    const page=await browser.newPage();
    const errors=[];page.on('pageerror',error=>errors.push(String(error)));
    await page.route('http://asset.local/**',route=>{
      const p=new URL(route.request().url()).pathname;
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>'});
      if(p==='/model.glb')return route.fulfill({contentType:'model/gltf-binary',body:glb});
      if(p.startsWith('/vendor/'))return route.fulfill({contentType:p.endsWith('.wasm')?'application/wasm':'text/javascript',path:path.join(vendor,p.slice(8))});
      return route.abort();
    });
    await page.goto('http://asset.local/');
    const images=await page.evaluate(render,{box,plan,stations,markers});
    await fs.mkdir(args.out,{recursive:true});
    for(const [name,data] of Object.entries(images))await fs.writeFile(path.join(args.out,`${name}.png`),Buffer.from(data,'base64'));
    console.log(JSON.stringify({views:Object.keys(images),errors}));
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
