// Bake a sparse upper-surface sample in glTF coordinates. Run from the repo root:
// node tools/visual_assets/build_snow_sources.mjs [path/to/node_modules]
// No textures, mesh reads or ray casts are needed during flight.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
const three=pathToFileURL(resolve(process.argv[2]??'data/workspace/environment/visual_assets/node_modules','three')+'/');
const {GLTFLoader}=await import(new URL('examples/jsm/loaders/GLTFLoader.js',three));
const {Box3,Vector3}=await import(new URL('build/three.module.js',three));
const assets=JSON.parse(readFileSync('models/visual_assets/gallery_index.json')).assets;

async function read(asset){
  const data=readFileSync('models/visual_assets/'+asset.variants[0].uri.replace(/^\/visual-assets\//,''));
  const end=20+data.readUInt32LE(12),gltf=JSON.parse(data.subarray(20,end));
  delete gltf.images;delete gltf.textures;delete gltf.animations;
  gltf.materials=gltf.materials.map(({name})=>({name}));
  const meta=Buffer.from(JSON.stringify(gltf)),size=Math.ceil(meta.length/4)*4;
  const out=Buffer.concat([data.subarray(0,20),meta,Buffer.alloc(size-meta.length,32),data.subarray(end)]);
  out.writeUInt32LE(out.length,8);out.writeUInt32LE(size,12);
  return (await new GLTFLoader().parseAsync(out.buffer.slice(out.byteOffset,out.byteOffset+out.length),'')).scene;
}

// Orthographic depth test. A transparent canopy occludes seats but never
// emits particles, and rotor blades do not obscure the roof beneath them.
function samples(root,asset){
  root.updateMatrixWorld(true);
  const dir=asset.variants[0].uri.slice(0,asset.variants[0].uri.lastIndexOf('/'));
  const meta=JSON.parse(readFileSync(dir.replace('/visual-assets','models/visual_assets')+'/asset.json'));
  const rotors=meta.flight_visual?.rotors;
  const hubs=new Map(rotors?.nodes?.map(o=>[o.name,o.axis??rotors.axis]));
  const disks=[],moving=new Set();
  root.traverse(node=>{
    if(!hubs.has(node.name)&&!/^DRONE_ROTOR_[A-Z0-9]+$/i.test(node.name))return;
    node.traverse(child=>moving.add(child));
    if(hubs.has(node.name)&&hubs.get(node.name)!=='y')return;
    const hub=node.getWorldPosition(new Vector3()),size=new Box3().setFromObject(node,true).getSize(new Vector3());
    const radius=Math.max(size.x,size.z)/2;
    if(radius>0)disks.push([hub.x,hub.z,radius].map(x=>Math.round(x*1000)));
  });
  const n=128,top=new Float64Array(n*n).fill(-Infinity),use=new Uint8Array(n*n);
  const box=new Box3().setFromObject(root,true),s=box.getSize(new Vector3());
  const step=Math.max(s.x,s.z)/n,ox=box.min.x+step/2,oz=box.min.z+step/2;
  const a=new Vector3(),b=new Vector3(),c=new Vector3();
  root.traverse(mesh=>{
    if(!mesh.isMesh||moving.has(mesh))return;
    const name=mesh.material.name??'';
    if(/blade|propeller|sweep|blur|^rotor/i.test(name))return;
    const solid=!/glass|glaz|windshield|canopy|lamp|tyre|occupant|^ck_|cockpit|screen|cabin|wheel/i.test(name);
    const {index,attributes:{position}}=mesh.geometry;
    const vertex=(p,i)=>p.fromBufferAttribute(position,index?index.getX(i):i).applyMatrix4(mesh.matrixWorld);
    for(let i=0;i<(index??position).count;i+=3){
      vertex(a,i);vertex(b,i+1);vertex(c,i+2);
      const bx=b.x-a.x,bz=b.z-a.z,cx=c.x-a.x,cz=c.z-a.z,d=bx*cz-bz*cx;
      if(!d)continue;
      const nx=(b.y-a.y)*cz-(c.y-a.y)*bz,nz=bx*(c.y-a.y)-cx*(b.y-a.y);
      const roof=solid && d*d>.3*(nx*nx+nz*nz);
      const l=Math.max(0,Math.ceil((Math.min(a.x,b.x,c.x)-ox)/step));
      const r=Math.min(n-1,(Math.max(a.x,b.x,c.x)-ox)/step);
      const near=Math.max(0,Math.ceil((Math.min(a.z,b.z,c.z)-oz)/step));
      const far=Math.min(n-1,(Math.max(a.z,b.z,c.z)-oz)/step);
      for(let j=near;j<=far;j++)for(let k=l;k<=r;k++){
        const x=ox+k*step-a.x,z=oz+j*step-a.z,u=(x*cz-z*cx)/d,v=(z*bx-x*bz)/d;
        if(u<0||v<0||u+v>1)continue;
        const height=a.y+u*(b.y-a.y)+v*(c.y-a.y),cell=j*n+k;
        if(height>top[cell]){top[cell]=height;use[cell]=roof?1:0;}
      }
    }
  });
  const cells=Array.from(use.keys()).filter(i=>use[i]);
  if(!cells.length)throw Error('No exposed roof');
  const points=[];
  const count=Math.min(48,cells.length);
  for(let i=0;i<count;i++){
    const k=cells[Math.floor((i+.5)*cells.length/count)];
    points.push(ox+(k%n)*step,top[k],oz+Math.floor(k/n)*step);
  }
  // Keep contiguous strips only. The renderer reconstructs the upper
  // surface without filling gaps between booms and wings.
  const strips=[];
  for(let i=0;i<use.length;){
    if(!use[i]){i++;continue;}
    const start=i++;
    while(i%n && use[i] && Math.abs(top[i]-top[i-1])<step*.75)i++;
    if(i-start>=2)strips.push([start,...top.slice(start,i).map(y=>Math.round(y*10000))]);
  }
  return {disks,xyz:points.map(x=>Math.round(x*1000)),
    cap:{n,step,ox,oz,strips}};
}

const rows=[],caps=[],rotors=[],zForward=[];
for(const asset of assets.filter(e=>e.category.startsWith('aircraft/')&&e.group!=='facility')){
  if(asset.forward==='+Z')zForward.push(asset.id);
  const {xyz,cap,disks}=samples(await read(asset),asset);
  if(disks.length)rotors.push('  '+JSON.stringify(asset.id)+':'+JSON.stringify(disks));
  caps.push('  '+JSON.stringify(asset.id)+':'+JSON.stringify(cap));
  console.log(asset.id,xyz.length/3,Math.min(...xyz),Math.max(...xyz));
  rows.push('  '+JSON.stringify(asset.id)+':'+JSON.stringify(xyz));
}
writeFileSync('visualization/web/snow_sources.js',
  '// Upper surfaces in glTF millimetres. Generated by tools/visual_assets/build_snow_sources.mjs.\n'+
  'export const snowSources={\n'+rows.join(',\n')+'\n};\n'+
  'export const rotorSites={\n'+rotors.join(',\n')+'\n};\n'+
  'export const zForward=new Set('+JSON.stringify(zForward)+');\n');

writeFileSync('visualization/web/snow_profiles.js',
  '// Roof elevations in 0.1 mm strips. Generated by tools/visual_assets/build_snow_sources.mjs.\n'+
  'export const snowProfiles={\n'+caps.join(',\n')+'\n};\n');
