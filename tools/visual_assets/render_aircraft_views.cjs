// Render an aircraft GLB in headless Edge with the visual-assets environment's Three.js: a
// library thumbnail (480 x 340) and review views from the front quarter, side, top, below and
// the rear quarter, and measure what the browser actually draws.
//
//   node render_aircraft_views.cjs --model <model.glb> --out <folder> [--forward X|Z] [--views a,b] [--validate yes]
//
// The aircraft's axes are the library's: nose on +X (or +Z with --forward Z), +Y up.
const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {chromium}=require('../../data/workspace/environment/visual_assets/node_modules/playwright');

const root=path.resolve(__dirname,'../..');
const vendor=path.join(root,'data/workspace/environment/visual_assets/node_modules/three');

async function render({views,forward}){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const {DRACOLoader}=await import('three/addons/loaders/DRACOLoader.js');
  const loader=new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('/vendor/examples/jsm/libs/draco/gltf/'));
  const model=(await loader.loadAsync('/model.glb')).scene;
  // Turn a +Z-forward model so its nose is on +X like the rest.
  if(forward==='Z')model.rotation.y=Math.PI/2;
  model.updateMatrixWorld(true);
  const box=new T.Box3(),point=new T.Vector3();let triangles=0;
  model.traverseVisible(o=>{
    const positions=o.geometry?.attributes.position;
    if(!positions)return;
    triangles+=(o.geometry.index?o.geometry.index.count:positions.count)/3;
    for(let i=0;i<positions.count;i++)box.expandByPoint(point.fromBufferAttribute(positions,i).applyMatrix4(o.matrixWorld));
  });
  const size=box.getSize(new T.Vector3()),centre=box.getCenter(new T.Vector3());
  const renderer=new T.WebGLRenderer({alpha:views.some(view=>view.transparent),antialias:true,preserveDrawingBuffer:true});
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.0;
  renderer.outputColorSpace=T.SRGBColorSpace;
  const scene=new T.Scene();
  const pmrem=new T.PMREMGenerator(renderer);
  scene.environment=pmrem.fromScene(new RoomEnvironment(),.04).texture;
  scene.environmentIntensity=.6;
  const sun=new T.DirectionalLight(0xfff4e6,3.0);sun.position.set(4,9,6);scene.add(sun);
  scene.add(new T.HemisphereLight(0xbfd4f0,0x3a3328,.45),model);
  const out={};
  const reachAll=Math.max(size.x,size.y,size.z);
  for(const view of views){
    scene.background=view.transparent?null:new T.Color(view.background??'#c9d3dc');
    const [w,h]=view.size;
    renderer.setSize(w,h);
    const camera=new T.PerspectiveCamera(view.fov??26,w/h,reachAll/400,reachAll*40);
    const focus=view.focus?new T.Vector3(...view.focus.map((f,i)=>f*[size.x,size.y,size.z][i]/2)).add(centre):centre.clone();
    const reach=(view.reach??1)*reachAll;
    const distance=reach*.5/Math.tan((camera.fov*Math.PI/180)/2)*(view.margin??1.1);
    const d=new T.Vector3(...view.from).normalize();
    camera.position.copy(focus).addScaledVector(d,distance);
    camera.up.set(...(view.up??[0,1,0]));camera.lookAt(focus);
    if(view.fit){
      // Keep the actual tips of the wings and rotors in frame, with the same inset for each aircraft.
      camera.updateMatrixWorld();
      const projection=new T.Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
      const projected=new T.Box3(),transform=new T.Matrix4();
      model.traverseVisible(o=>{
        const positions=o.geometry?.attributes.position;
        if(!positions)return;
        transform.multiplyMatrices(projection,o.matrixWorld);
        for(let i=0;i<positions.count;i++)projected.expandByPoint(point.fromBufferAttribute(positions,i).applyMatrix4(transform));
      });
      const mid=projected.getCenter(new T.Vector3()),span=projected.getSize(new T.Vector3());
      camera.zoom=1.86/Math.max(span.x,span.y);
      camera.setViewOffset(w,h,mid.x*camera.zoom*w/2,-mid.y*camera.zoom*h/2,w,h);
    }
    renderer.render(scene,camera);
    const mime=view.webp?'image/webp':view.jpeg?'image/jpeg':'image/png';
    out[view.name]=renderer.domElement.toDataURL(mime,.9).split(',')[1];
  }
  return {images:out,triangles,size:[size.x,size.y,size.z],min:[box.min.x,box.min.y,box.min.z],max:[box.max.x,box.max.y,box.max.z]};
}

const VIEWS=[
  {name:'thumbnail',size:[480,340],from:[.75,.42,.62],jpeg:true,margin:.92,background:'#d5dde4'},
  {name:'front_quarter',size:[1600,1000],from:[.75,.32,.62],margin:.95},
  {name:'side',size:[1600,900],from:[0,0,1],margin:1.0,fov:18},
  {name:'top',size:[1400,1200],from:[0,1,.0001],up:[1,0,0],margin:1.0,fov:20},
  {name:'below',size:[1600,1000],from:[.35,-.75,.55],margin:.98},
  {name:'rear_quarter',size:[1600,1000],from:[-.8,.35,-.55],margin:.95},
  {name:'front',size:[1600,900],from:[1,.12,.04],margin:1.0,fov:20},
  {name:'nose_close',size:[1400,1000],from:[.6,.25,.75],focus:[.6,0,0],reach:.45,margin:1.0},
  {name:'tail_close',size:[1400,1000],from:[-.55,.35,.75],focus:[-.65,.2,0],reach:.45,margin:1.0},
  {name:'practice',size:[640,400],from:[1,.53,-.88],fov:23,transparent:true,fit:true,webp:true},
  {name:'cutout',size:[1440,1000],from:[1,.54,-.70],fov:23,margin:1.08,transparent:true},
  // The home card's picture (shell/branding/domains/uam.webp), cut to the aircraft and halved.
  {name:'card',size:[1910,886],from:[1,.40,-.92],fov:23,transparent:true,fit:true},
];

(async()=>{
  const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,value,index,all)=>index%2?pairs:[...pairs,[value.replace(/^--/,''),all[index+1]]],[]));
  if(!args.model||!args.out)throw new Error('Usage: node render_aircraft_views.cjs --model <model.glb> --out <folder> [--forward X|Z] [--views a,b]');
  const glb=await fs.readFile(args.model);
  const wanted=args.views?new Set(args.views.split(',')):null;
  const views=VIEWS.filter(view=>wanted?wanted.has(view.name):!view.transparent)
    .map(view=>view.name==='thumbnail'&&args.portrait==='fitted'?{...view,size:[960,640],fit:true}:view);
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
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
    const {images,...measured}=await page.evaluate(render,{views,forward:args.forward??'X'});
    await fs.mkdir(args.out,{recursive:true});
    for(const [name,data] of Object.entries(images))
      await fs.writeFile(path.join(args.out,name+(name==='thumbnail'?'.jpg':name==='practice'?'.webp':'.png')),Buffer.from(data,'base64'));
    const report={sha256:createHash('sha256').update(glb).digest('hex'),...measured,errors,renderer:'three.js in headless Edge (SwiftShader)'};
    if(args.validate==='yes'){
      const validator=require('../../data/workspace/environment/visual_assets/node_modules/gltf-validator');
      const {issues}=await validator.validateBytes(new Uint8Array(glb));
      report.gltf={version:validator.version(),errors:issues.numErrors,warnings:issues.numWarnings};
      if(issues.numErrors) process.exitCode=1;
    }
    await fs.writeFile(path.join(args.out,'render.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify(report));
    if(errors.length)process.exitCode=1;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
