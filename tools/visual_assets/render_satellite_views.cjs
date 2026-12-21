// Render a satellite GLB in headless Edge with the visual-assets environment's Three.js:
// the library thumbnail (480 x 340, the same navy ground as the other satellites) and a few
// review views, and measure what the browser actually draws.
//
//   node render_satellite_views.cjs --model <model.glb> --out <folder> [--close-up <metres>]
//
// The satellite's axes are the library's: +X along the track, +Y away from the Earth.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('../../data/workspace/environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../..');
const vendor=path.join(root,'data/workspace/environment/visual_assets/node_modules/three');

async function render({views,closeUp}){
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
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.0;
  renderer.outputColorSpace=T.SRGBColorSpace;
  const scene=new T.Scene();
  const pmrem=new T.PMREMGenerator(renderer);
  scene.environment=pmrem.fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.55;
  const sun=new T.DirectionalLight(0xfff4e6,3.2);sun.position.set(-6,9,7);scene.add(sun);
  scene.add(new T.HemisphereLight(0x9fb8e0,0x1b2433,.35),model);
  const out={};
  for(const view of views){
    scene.background=new T.Color(view.background??'#121f35');
    const [w,h]=view.size;
    renderer.setSize(w,h);
    const camera=new T.PerspectiveCamera(view.fov??28,w/h,.05,500);
    const focus=view.focus?new T.Vector3(...view.focus):centre.clone();
    const reach=view.reach??(view.closeUp?closeUp:Math.max(size.x,size.y,size.z));
    const distance=reach*.5/Math.tan((camera.fov*Math.PI/180)/2)*(view.margin??1.15);
    const d=new T.Vector3(...view.from).normalize();
    camera.position.copy(focus).addScaledVector(d,distance);
    camera.up.set(...(view.up??[0,1,0]));camera.lookAt(focus);
    renderer.render(scene,camera);
    out[view.name]=renderer.domElement.toDataURL(view.jpeg?'image/jpeg':'image/png',.9).split(',')[1];
  }
  return {images:out,triangles,size:[size.x,size.y,size.z],min:[box.min.x,box.min.y,box.min.z],max:[box.max.x,box.max.y,box.max.z]};
}

(async()=>{
  const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,value,index,all)=>index%2?pairs:[...pairs,[value.replace(/^--/,''),all[index+1]]],[]));
  if(!args.model||!args.out)throw new Error('Usage: node render_satellite_views.cjs --model <model.glb> --out <folder> [--close-up <metres>]');
  const glb=await fs.readFile(args.model);
  const views=[
    {name:'thumbnail',size:[480,340],from:[-.5,.62,.6],jpeg:true,margin:.9},
    {name:'oblique',size:[1600,900],from:[-.45,.5,.74],margin:.98},
    {name:'earth_face',size:[1600,900],from:[.35,-.8,.5],margin:1.0},
    {name:'chassis_top',size:[1400,1000],from:[.55,.75,.45],closeUp:true},
    {name:'chassis_earth_face',size:[1400,1000],from:[.45,-.75,.45],closeUp:true},
    {name:'thruster_end',size:[1400,1000],from:[-.9,.25,.35],closeUp:true},
    {name:'wing_root',size:[1400,1000],from:[.4,.55,.7],focus:[0,.2,3.2],reach:5.5},
  ];
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage();
    const errors=[];page.on('pageerror',error=>errors.push(String(error)));
    await page.route('http://asset.local/**',route=>{
      const p=new URL(route.request().url()).pathname;
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>'});
      if(p==='/model.glb')return route.fulfill({contentType:'model/gltf-binary',body:glb});
      if(p.startsWith('/vendor/'))return route.fulfill({contentType:'text/javascript',path:path.join(vendor,p.slice(8))});
      return route.abort();
    });
    await page.goto('http://asset.local/');
    const {images,...measured}=await page.evaluate(render,{views,closeUp:Number(args['close-up']??5.2)});
    await fs.mkdir(args.out,{recursive:true});
    for(const [name,data] of Object.entries(images))
      await fs.writeFile(path.join(args.out,name+(name==='thumbnail'?'.jpg':'.png')),Buffer.from(data,'base64'));
    const report={sha256:createHash('sha256').update(glb).digest('hex'),...measured,errors,renderer:'three.js in headless Edge (SwiftShader)'};
    await fs.writeFile(path.join(args.out,'render.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
    if(errors.length)process.exitCode=1;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
