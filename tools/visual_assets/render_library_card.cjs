// The picture on the home's Library card (platform/web/shell/branding/domains/library.webp): a store of
// data, drawn as the stack of three discs a database is drawn as. Nothing else is in it (the user's choice,
// 2026-11-26: no aircraft).
//
//   node render_library_card.cjs --out <folder> [--size 1600x1600]
//
// Draws with the visual-assets environment's Three.js in headless Edge, on a transparent background, and writes
// <out>/library_card.png. finish_library_card.py trims it and writes the .webp the card shows.
const fs=require('node:fs/promises');
const path=require('node:path');
const modules=path.resolve(__dirname,'../../data/workspace/environment/visual_assets/node_modules');
const {chromium}=require(path.join(modules,'playwright'));

const vendor=path.join(modules,'three');

async function render({size}){
  const T=await import('three');
  const {RoomEnvironment}=await import('three/addons/environments/RoomEnvironment.js');
  const [w,h]=size;
  const renderer=new T.WebGLRenderer({alpha:true,antialias:true,preserveDrawingBuffer:true});
  renderer.setSize(w,h);renderer.setClearColor(0x000000,0);
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;renderer.outputColorSpace=T.SRGBColorSpace;
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;
  const scene=new T.Scene();
  scene.environment=new T.PMREMGenerator(renderer).fromScene(new RoomEnvironment(),.04).texture;scene.environmentIntensity=.58;
  const sun=new T.DirectionalLight(0xfff4e6,1.5);sun.position.set(3.5,8,5);sun.castShadow=true;
  sun.shadow.mapSize.set(4096,4096);sun.shadow.bias=-.0004;sun.shadow.normalBias=.012;sun.shadow.radius=5;
  Object.assign(sun.shadow.camera,{left:-3,right:3,top:4,bottom:-2,near:1,far:22});
  const rim=new T.DirectionalLight(0xbcd6ff,1.3);rim.position.set(-5,3,-4);
  scene.add(sun,rim,new T.HemisphereLight(0xcfe0f5,0x3d4652,.35));

  // Three discs on a narrower core. Each disc is a turned profile with rounded edges and a recessed band round its
  // middle; in the band, a lit line and three lamps toward the viewer.
  const R=1,H=.42,GAP=.085,EDGE=.045,BAND=.15,INSET=.032,q=Math.PI/2;
  const shell=new T.MeshPhysicalMaterial({color:0x3f659a,metalness:.2,roughness:.58,clearcoat:.12,clearcoatRoughness:.4});
  const band=new T.MeshPhysicalMaterial({color:0x0e1a2a,metalness:.4,roughness:.4,clearcoat:.4});
  const core=new T.MeshStandardMaterial({color:0x121c2a,metalness:.6,roughness:.5});
  const lit=(colour,strength)=>new T.MeshStandardMaterial({color:0x000000,emissive:colour,emissiveIntensity:strength,roughness:.4});
  const line=lit(0x2aa8ff,1.5);
  const arc=(cx,cy,from,to,steps=10)=>Array.from({length:steps+1},(_,k)=>{const a=from+(to-from)*k/steps;return new T.Vector2(cx+EDGE*Math.cos(a),cy+EDGE*Math.sin(a));});
  const half=(H-BAND)/2;
  // the lower and the upper half of a disc's shell, with the band's recess between them
  const lower=[new T.Vector2(0,0),...arc(R-EDGE,EDGE,-q,0),new T.Vector2(R,half),new T.Vector2(R-INSET,half)];
  const upper=[new T.Vector2(R-INSET,half+BAND),new T.Vector2(R,half+BAND),...arc(R-EDGE,H-EDGE,0,q),new T.Vector2(0,H)];
  const lamps=azimuth=>[0x2fe08a,0x2aa8ff,0xdfeaf5].map((colour,k)=>{const a=azimuth+(k-1)*.085,m=new T.Mesh(new T.SphereGeometry(.024,16,12),lit(colour,1.3));
    m.position.set((R-INSET+.004)*Math.cos(a),0,(R-INSET+.004)*Math.sin(a));return m;});
  const store=new T.Group();
  for(let k=0;k<3;k++){
    const disc=new T.Group(),y=k*(H+GAP);
    for(const profile of [lower,upper]){const m=new T.Mesh(new T.LatheGeometry(profile,180),shell);m.castShadow=m.receiveShadow=true;disc.add(m);}
    const inner=new T.Mesh(new T.CylinderGeometry(R-INSET,R-INSET,BAND,180,1,true),band);inner.position.y=H/2;inner.receiveShadow=true;
    const glow=new T.Mesh(new T.TorusGeometry(R-INSET+.002,.008,10,220),line);glow.rotation.x=q;glow.position.y=H/2-BAND*.24;
    const row=new T.Group();row.add(...lamps(.46));row.position.y=H/2+BAND*.14;
    disc.add(inner,glow,row);disc.position.y=y;store.add(disc);
    if(k<2){const neck=new T.Mesh(new T.CylinderGeometry(R*.9,R*.9,GAP,96),core);neck.position.y=y+H+GAP/2;neck.receiveShadow=true;store.add(neck);}
  }
  scene.add(store);
  const top=3*H+2*GAP,camera=new T.PerspectiveCamera(22,w/h,.1,80);
  const focus=new T.Vector3(0,top*.5,0),from=new T.Vector3(.78,.40,.62).normalize();
  camera.position.copy(focus).addScaledVector(from,1.42/Math.tan(11*Math.PI/180));camera.lookAt(focus);
  renderer.render(scene,camera);
  return renderer.domElement.toDataURL('image/png').split(',')[1];
}

(async()=>{
  const args=Object.fromEntries(process.argv.slice(2).reduce((pairs,value,index,all)=>index%2?pairs:[...pairs,[value.replace(/^--/,''),all[index+1]]],[]));
  if(!args.out)throw new Error('Usage: node render_library_card.cjs --out <folder> [--size 1600x1600]');
  const size=(args.size??'1600x1600').split('x').map(Number);
  const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=swiftshader','--enable-unsafe-swiftshader']});
  try{
    const page=await browser.newPage();
    const errors=[];page.on('pageerror',error=>errors.push(String(error)));
    await page.route('http://asset.local/**',route=>{
      const p=decodeURIComponent(new URL(route.request().url()).pathname);
      if(p==='/')return route.fulfill({contentType:'text/html',body:'<script type="importmap">{"imports":{"three":"/vendor/build/three.module.js","three/addons/":"/vendor/examples/jsm/"}}</script>'});
      if(p.startsWith('/vendor/')&&!p.includes('..'))return route.fulfill({contentType:'text/javascript',path:path.join(vendor,p.slice(8))});
      return route.abort();
    });
    await page.goto('http://asset.local/');
    const image=await page.evaluate(render,{size});
    await fs.mkdir(args.out,{recursive:true});
    const file=path.join(args.out,'library_card.png');
    await fs.writeFile(file,Buffer.from(image,'base64'));
    console.log(JSON.stringify({file,size,errors}));
    if(errors.length)process.exitCode=1;
  }finally{await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
