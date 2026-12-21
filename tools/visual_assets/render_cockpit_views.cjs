// Render a UAM model's cockpit from the pilot's eye in headless Edge with the visual-assets
// environment's Three.js: straight ahead as the cockpit camera opens (78 degrees, head 22 degrees
// down), down at the console and pedestal, up at the overhead, and to each side.
//
//   node render_cockpit_views.cjs --model <glb> --out <folder> --eye x,y,z [--forward x,y,z] [--up x,y,z] [--gpu 1]
//
// eye/forward/up are in the GLB's scene coordinates, as asset.json's cockpit record gives them.
const fs=require('node:fs/promises');
const path=require('node:path');
const {chromium}=require('../../data/workspace/environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../..');
const vendor=path.join(root,'data/workspace/environment/visual_assets/node_modules/three');

async function render({eye,forward,up,views}){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {DRACOLoader}=await import('three/addons/loaders/DRACOLoader.js');
  const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const loader=new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('/vendor/examples/jsm/libs/draco/gltf/')).setMeshoptDecoder(MeshoptDecoder);
  const model=(await loader.loadAsync('/model.glb')).scene;
  model.updateMatrixWorld(true);
  const renderer=new T.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.outputColorSpace=T.SRGBColorSpace;
  const scene=new T.Scene();
  scene.background=new T.Color('#9fc3e3');
  scene.environment=new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.7;
  const sun=new T.DirectionalLight(0xfff4e6,2.6);sun.position.set(3,8,2);scene.add(sun);
  scene.add(new T.HemisphereLight(0xcfe0f4,0x50463a,.6),model);
  const E=new T.Vector3(...eye),F=new T.Vector3(...forward).normalize(),U=new T.Vector3(...up).normalize();
  const R=new T.Vector3().crossVectors(F,U).normalize();
  const out={};
  for(const view of views){
    renderer.setSize(...view.size);
    const camera=new T.PerspectiveCamera(view.fov,view.size[0]/view.size[1],.02,5000);
    // Turn the head: yaw about up, then pitch about the new right.
    const yaw=view.yaw*Math.PI/180,pitch=view.pitch*Math.PI/180;
    const f=F.clone().applyAxisAngle(U,yaw),r=R.clone().applyAxisAngle(U,yaw);
    const dir=f.clone().applyAxisAngle(r,pitch);
    const camUp=new T.Vector3().crossVectors(r,dir).normalize();
    camera.position.copy(E).addScaledVector(F,view.back??0);
    camera.up.copy(camUp);camera.lookAt(camera.position.clone().add(dir));
    renderer.render(scene,camera);
    out[view.name]=renderer.domElement.toDataURL('image/png').split(',')[1];
  }
  return out;
}

const VIEWS=[
  {name:'pilot_ahead',size:[1600,1000],fov:78,yaw:0,pitch:-22},
  {name:'pilot_level',size:[1600,1000],fov:78,yaw:0,pitch:0},
  {name:'console_down',size:[1600,1000],fov:78,yaw:0,pitch:-55},
  {name:'overhead_up',size:[1600,1000],fov:78,yaw:0,pitch:55},
  {name:'left_side',size:[1600,1000],fov:78,yaw:70,pitch:-15},
  {name:'right_side',size:[1600,1000],fov:78,yaw:-70,pitch:-15},
  {name:'behind_seat',size:[1600,1000],fov:70,yaw:0,pitch:-18,back:-0.55},
];

(async()=>{
  const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,value,index,all)=>index%2?pairs:[...pairs,[value.replace(/^--/,''),all[index+1]]],[]));
  const vec=s=>s.split(',').map(Number);
  if(!args.model||!args.out||!args.eye)throw new Error('Usage: node render_cockpit_views.cjs --model <glb> --out <folder> --eye x,y,z [--forward x,y,z] [--up x,y,z]');
  const glb=await fs.readFile(args.model);
  const wanted=args.views?new Set(args.views.split(',')):null;
  const gpu=args.gpu==='1';
  const browser=await chromium.launch({channel:'msedge',headless:true,
    args:gpu?['--use-angle=d3d11','--enable-gpu','--ignore-gpu-blocklist']:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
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
    const images=await page.evaluate(render,{eye:vec(args.eye),forward:vec(args.forward??'1,0,0'),up:vec(args.up??'0,1,0'),
      views:VIEWS.filter(v=>!wanted||wanted.has(v.name))});
    await fs.mkdir(args.out,{recursive:true});
    for(const [name,data] of Object.entries(images))await fs.writeFile(path.join(args.out,`${name}.png`),Buffer.from(data,'base64'));
    console.log(JSON.stringify({views:Object.keys(images),errors}));
    if(errors.length)process.exitCode=1;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
