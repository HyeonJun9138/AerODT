// Offline only: the small pictures a map draws for aircraft too far off for their model
// (visualization/web/far_aircraft.js), taken from the models as they are now. Run it again after a model changes:
//   node tools/visual_assets/build_far_aircraft.mjs [asset_id ...] [library=<models/visual_assets>] [out=<folder>] [packages=<node_modules>] [python=<exe>] [peek=<folder>]
// Requires data/workspace/environment/visual_assets (three, playwright), Edge and a Python with Pillow.
//
// One type is two sheets of the same layout: `<id>.webp` with the bare surface colour and, as alpha, how much of the
// point the aircraft covers, and `<id>_normal.webp` with the way the surface faces. The light is not in the picture:
// the map lights it by the hour. A row is one height of the eye over the aircraft, a column one bearing of the eye off
// the nose, port side only (starboard is its mirror picture). A type whose rotors tilt has the rows twice: rotors up,
// then rotors forward. Turning rotors are a faint disc, stopped ones their blades.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const words=process.argv.slice(2),given=Object.fromEntries(words.filter(w=>w.includes('=')).map(w=>[w.slice(0,w.indexOf('=')),w.slice(w.indexOf('=')+1)]));
const library=resolve(given.library??join(root,'models/visual_assets')),out=resolve(given.out??join(library,'aircraft/far_pictures'));
const packages=resolve(given.packages??join(root,'data/workspace/environment/visual_assets/node_modules'));
const python=given.python??process.env.PYTHON??(process.platform==='win32'?join(root,'data/workspace/environment/web_venv/Scripts/python.exe'):'python3');
const {chromium}=createRequire(import.meta.url)(join(packages,'playwright'));

// The fleet the map draws, and one airliner for the traffic that names no type.
const TYPES=['kp2a','kp2a_skid','joby_s4','amvlab_evtol','volocity','projectairsim_airtaxi','amvlab_a320'];
export const SHEET=Object.freeze({cell:64,fine:8,bearings:13,heights:[-60,-28,-9,6,21,46,90]});

const readJson=file=>JSON.parse(readFileSync(file,'utf8'));
function rigOf(id){
  const folder=join(library,'aircraft/civilian',id),meta=readJson(join(folder,'asset.json')),flight=meta.flight_visual??{};
  const path=[flight.compact_path,flight.distant_path,flight.path,meta.model.path].find(name=>name&&existsSync(join(folder,name)));
  const visual=flight.path?flight:null,rotors=visual?.rotors??meta.rotors??null;
  const size=visual?.display_extent_m??meta.display?.browser_measured_extent??meta.display?.reference_extent_m;
  return {id,file:join(folder,path),size,scale:visual?.measured_extent_m?size/visual.measured_extent_m:1,rotors};
}

async function bake({rig,sheet}){
  const T=await import('three');
  const {GLTFLoader}=await import('three/addons/loaders/GLTFLoader.js');
  const {DRACOLoader}=await import('three/addons/loaders/DRACOLoader.js');
  const {MeshoptDecoder}=await import('three/addons/libs/meshopt_decoder.module.js');
  const loader=new GLTFLoader().setDRACOLoader(new DRACOLoader().setDecoderPath('/three/examples/jsm/libs/draco/gltf/')).setMeshoptDecoder(MeshoptDecoder);
  const craft=(await loader.loadAsync('/model.glb')).scene,scene=new T.Scene();scene.add(craft);craft.updateMatrixWorld(true);
  const unit=name=>new T.Vector3(Number(name==='x'),Number(name==='y'),Number(name==='z'));
  const spec=rig.rotors??{},mainAxis=spec.axis??'y';
  // Bare colours: no light, no gloss. Glass is dark and closed at this size.
  const meshes=[],point=new T.Vector3();
  craft.traverse(o=>{if(o.isMesh)meshes.push(o);});
  const bare=m=>{
    const glass=m.transparent||m.opacity<1||m.transmission>0,colour=(m.color??new T.Color(1,1,1)).clone();
    if(glass)colour.multiplyScalar(.34);
    return new T.MeshBasicMaterial({color:colour,map:m.map??null,vertexColors:Boolean(m.vertexColors),side:T.DoubleSide,toneMapped:false,alphaTest:glass?0:m.alphaTest??0});
  };
  const colours=new Map(meshes.map(o=>[o,Array.isArray(o.material)?o.material.map(bare):bare(o.material)]));
  const normal=new T.MeshNormalMaterial({side:T.DoubleSide});
  // Rotors: the blades of one that turns give way to a disc of their reach.
  const rotors=[];
  for(const node of spec.nodes??[]){
    const hub=craft.getObjectByName(node.name);if(!hub)continue;
    const axis=unit(node.axis??mainAxis),into=new T.Matrix4().copy(hub.matrixWorld).invert(),own=[];
    let reach=0;
    hub.traverse(o=>{
      if(!o.isMesh)return;
      const at=o.geometry.attributes.position,m=new T.Matrix4().multiplyMatrices(into,o.matrixWorld);let far=0,lift=0,n=0;
      for(let i=0;i<at.count;i++){
        point.fromBufferAttribute(at,i).applyMatrix4(m);const along=point.dot(axis),r=Math.sqrt(Math.max(0,point.lengthSq()-along*along));
        if(r>far)far=r;
        if(r>reach*.6){lift+=along;n++;}
      }
      const blur=o.name===node.blur_node||o.parent?.name===node.blur_node;
      own.push({o,far,blur,lift:n?lift/n:0});reach=Math.max(reach,far);
    });
    if(!(reach>0))continue;
    const blade=own.filter(p=>p.far>.45*reach),widest=blade.reduce((a,b)=>b.far>a.far?b:a);
    const disc=new T.Mesh(new T.CircleGeometry(reach,56),new T.MeshBasicMaterial({color:new T.Color().setRGB(.20,.21,.23,T.SRGBColorSpace),
      transparent:true,opacity:.17,side:T.DoubleSide,depthWrite:false,toneMapped:false}));
    disc.quaternion.setFromUnitVectors(new T.Vector3(0,0,1),axis);disc.position.copy(axis).multiplyScalar(widest.lift);hub.add(disc);
    rotors.push({blade,disc,stop:node.stop_at_tilt_deg??Infinity,start:node.start_at_tilt_deg??-Infinity});
  }
  const hinges=(spec.tilt?.nodes??[]).map(h=>typeof h==='string'?{name:h}:h).map(h=>({node:craft.getObjectByName(h.name),axis:unit(h.axis??spec.tilt.axis??'z'),
    sign:Number(h.sign??spec.tilt.sign)<0?-1:1,offset:Number(h.offset_deg??0)})).filter(h=>h.node).map(h=>({...h,rest:h.node.quaternion.clone()}));
  const pose=tilt=>{
    for(const h of hinges){
      h.node.quaternion.copy(h.rest).premultiply(new T.Quaternion().setFromAxisAngle(h.axis,(tilt*h.sign+h.offset)*Math.PI/180));
    }
    for(const r of rotors){
      const turns=tilt<r.stop&&tilt>=r.start;r.disc.visible=turns;
      // By layer, for a blade can be the parent of its disc.
      for(const p of r.blade)p.o.layers.set(!turns&&!p.blur?0:1);
    }
    craft.updateMatrixWorld(true);
  };
  // The frame holds the aircraft whichever way it is seen and however its rotors stand.
  const box=new T.Box3(),states=hinges.length?[0,90]:[0],tips={};
  const survey=visit=>craft.traverse(o=>{
    if(!o.isMesh||!o.visible||!o.layers.isEnabled(0))return;
    const at=o.geometry.attributes.position;for(let i=0;i<at.count;i++)visit(point.fromBufferAttribute(at,i).applyMatrix4(o.matrixWorld),o);
  });
  for(const tilt of states){pose(tilt);survey(p=>box.expandByPoint(p));}
  const centre=box.getCenter(new T.Vector3());let radius=0;
  for(const tilt of states){pose(tilt);survey(p=>{radius=Math.max(radius,p.distanceTo(centre));});}
  // Where the lamps are: the wing tips, the tail and the top of the body.
  const discs=new Set(rotors.map(r=>r.disc)),keep=(name,p,value)=>{if(!(tips[name]?.value>=value))tips[name]={value,at:[p.x,-p.z,p.y]};};
  survey((p,o)=>{if(discs.has(o))return;keep('port',p,-p.z);keep('starboard',p,p.z);keep('tail',p,-p.x);keep('top',p,p.y-.9*Math.hypot(p.x-centre.x,p.z-centre.z));});
  const half=radius*1.05,n=sheet.cell*sheet.fine,camera=new T.OrthographicCamera(-half,half,half,-half,radius*.5,radius*6);
  const renderer=new T.WebGLRenderer({alpha:true,antialias:false,preserveDrawingBuffer:true});renderer.setSize(n,n,false);renderer.setClearColor(0,0);
  const gl=renderer.getContext(),pixels=new Uint8Array(n*n*4),rows=sheet.heights.length,width=sheet.cell*sheet.bearings,height=sheet.cell*rows*states.length;
  const colour=new Uint8Array(width*height*4),facing=new Uint8Array(width*height*3),rad=Math.PI/180;
  const shoot=()=>{renderer.render(scene,camera);gl.readPixels(0,0,n,n,gl.RGBA,gl.UNSIGNED_BYTE,pixels);};
  const cell=sheet.cell,count=cell*cell;
  // Empty points take the colour of their neighbours: a smaller size of the sheet must not mix in black.
  const spread=(values,known,parts)=>{
    const mean=new Float64Array(parts);let all=0;
    for(let i=0;i<count;i++)if(known[i]){all++;for(let k=0;k<parts;k++)mean[k]+=values[i*parts+k];}
    for(let k=0;k<parts;k++)mean[k]=all?mean[k]/all:127;
    for(let pass=0;pass<3;pass++){
      const next=known.slice();
      for(let y=0;y<cell;y++)for(let x=0;x<cell;x++){
        const i=y*cell+x;if(known[i])continue;
        let hits=0;const sum=new Float64Array(parts);
        for(let v=-1;v<2;v++)for(let u=-1;u<2;u++){const a=x+u,b=y+v,j=b*cell+a;if(a<0||b<0||a>=cell||b>=cell||!known[j])continue;hits++;for(let k=0;k<parts;k++)sum[k]+=values[j*parts+k];}
        if(hits){for(let k=0;k<parts;k++)values[i*parts+k]=sum[k]/hits;next[i]=1;}
      }
      known=next;
    }
    for(let i=0;i<count;i++)if(!known[i])for(let k=0;k<parts;k++)values[i*parts+k]=mean[k];
  };
  states.forEach((tilt,state)=>{
    pose(tilt);
    sheet.heights.forEach((up,row)=>{for(let column=0;column<sheet.bearings;column++){
      const a=column*180/(sheet.bearings-1)*rad,e=up*rad,eye=new T.Vector3(Math.cos(e)*Math.cos(a),Math.sin(e),-Math.cos(e)*Math.sin(a));
      camera.up.set(-Math.sin(e)*Math.cos(a),Math.cos(e),Math.sin(e)*Math.sin(a));
      camera.position.copy(centre).addScaledVector(eye,radius*3);camera.lookAt(centre);camera.updateMatrixWorld();
      for(const o of meshes)o.material=colours.get(o);
      for(const r of rotors)r.disc.visible=tilt<r.stop&&tilt>=r.start;
      shoot();
      const cover=new Float64Array(count),paint=new Float64Array(count*3),face=new Float64Array(count*3),body=new Float64Array(count),s=sheet.fine;
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const j=(y*n+x)*4,al=pixels[j+3];if(!al)continue;
        const i=(cell-1-Math.floor(y/s))*cell+Math.floor(x/s);cover[i]+=al;for(let k=0;k<3;k++)paint[i*3+k]+=pixels[j+k];
      }
      for(const o of meshes)o.material=normal;
      for(const r of rotors)r.disc.visible=false;
      shoot();
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const j=(y*n+x)*4;if(!pixels[j+3])continue;
        const i=(cell-1-Math.floor(y/s))*cell+Math.floor(x/s);body[i]++;for(let k=0;k<3;k++)face[i*3+k]+=pixels[j+k];
      }
      const known=new Uint8Array(count),knownFace=new Uint8Array(count);
      for(let i=0;i<count;i++){
        if(cover[i]>0){known[i]=1;for(let k=0;k<3;k++)paint[i*3+k]*=255/cover[i];}
        if(body[i]>0){knownFace[i]=1;for(let k=0;k<3;k++)face[i*3+k]/=body[i];}
      }
      spread(paint,known,3);spread(face,knownFace,3);
      const left=column*cell,top=(state*rows+row)*cell;
      for(let y=0;y<cell;y++)for(let x=0;x<cell;x++){
        const i=y*cell+x,j=(top+y)*width+left+x;
        for(let k=0;k<3;k++)colour[j*4+k]=Math.max(0,Math.min(255,Math.round(paint[i*3+k])));
        colour[j*4+3]=Math.min(255,Math.round(cover[i]/(s*s)));
        for(let k=0;k<2;k++)facing[j*3+k]=Math.max(0,Math.min(255,Math.round(face[i*3+k])));
        facing[j*3+2]=128;
      }
    }});
  });
  const pack=bytes=>{let text='';for(let i=0;i<bytes.length;i+=32768)text+=String.fromCharCode(...bytes.subarray(i,i+32768));return btoa(text);};
  const metres=v=>v.map(x=>+(x*rig.scale).toFixed(3));
  return {width,height,colour:pack(colour),normal:pack(facing),states:states.length,rotors:rotors.length,
    span_m:+(2*half*rig.scale).toFixed(3),centre_m:metres([centre.x,-centre.z,centre.y]),lamps_m:Object.fromEntries(Object.entries(tips).map(([k,t])=>[k,metres(t.at)]))};
}

const ENCODE=`
import sys
from PIL import Image
w,h,colour,normal,out_colour,out_normal,peek=int(sys.argv[1]),int(sys.argv[2]),*sys.argv[3:8]
a=Image.frombytes('RGBA',(w,h),open(colour,'rb').read())
b=Image.frombytes('RGB',(w,h),open(normal,'rb').read())
a.save(out_colour,'WEBP',quality=72,alpha_quality=62,method=6,exact=True)
b.save(out_normal,'WEBP',quality=62,method=6)
if peek!='-':
    sheet=Image.new('RGB',(w,h*2),(118,140,160)); sheet.paste(a,(0,0),a); sheet.paste(b,(0,h)); sheet.save(peek)
`;

const three=resolve(packages,'three'),html='<script type="importmap">'+JSON.stringify({imports:{'three':'/three/build/three.module.js','three/addons/':'/three/examples/jsm/'}})+'</script>';
const chosen=words.filter(w=>!w.includes('='));
for(const id of chosen)if(!existsSync(join(library,'aircraft/civilian',id,'asset.json')))throw new Error('Unknown aircraft '+id);
mkdirSync(out,{recursive:true});if(given.peek)mkdirSync(given.peek,{recursive:true});
const listing=join(out,'far_aircraft.json'),before=existsSync(listing)?readJson(listing):{},pictures=before.cell===SHEET.cell&&JSON.stringify(before.heights_deg)===JSON.stringify(SHEET.heights)?before.pictures:{};
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--use-angle=d3d11','--ignore-gpu-blocklist']}),work=join(tmpdir(),'far_aircraft_'+process.pid);
mkdirSync(work,{recursive:true});
try{
  for(const id of chosen.length?chosen:TYPES){
    const rig=rigOf(id),page=await browser.newPage();
    // Every request stays inside this tool.
    await page.route('**/*',route=>{
      const {pathname}=new URL(route.request().url());
      if(pathname==='/')return route.fulfill({contentType:'text/html',body:html});
      if(pathname==='/model.glb')return route.fulfill({path:rig.file,contentType:'model/gltf-binary'});
      const path=resolve(three,'..','.'+pathname);
      return path.startsWith(three+sep)&&existsSync(path)?route.fulfill({path}):route.abort();
    });
    await page.goto('http://render.local/');
    const {colour,normal,width,height,...facts}=await page.evaluate(bake,{rig:{scale:rig.scale,rotors:rig.rotors},sheet:SHEET});await page.close();
    writeFileSync(join(work,'c.raw'),Buffer.from(colour,'base64'));writeFileSync(join(work,'n.raw'),Buffer.from(normal,'base64'));
    const files=[id+'.webp',id+'_normal.webp'];
    execFileSync(python,['-c',ENCODE,String(width),String(height),join(work,'c.raw'),join(work,'n.raw'),...files.map(f=>join(out,f)),given.peek?join(given.peek,id+'.png'):'-']);
    const bytes=files.map(f=>readFileSync(join(out,f)));
    pictures[id]={colour:files[0],normal:files[1],version:createHash('sha256').update(Buffer.concat(bytes)).digest('hex').slice(0,10),size_m:rig.size,...facts,
      source:{file:rig.file.slice(library.length+1).replaceAll('\\','/'),sha256:createHash('sha256').update(readFileSync(rig.file)).digest('hex')}};
    console.log(id,width+'x'+height,facts.states+' states',facts.rotors+' rotors',bytes.map(b=>Math.round(b.length/1000)+' kB').join(' + '),'span',facts.span_m,'m');
  }
  writeFileSync(listing,JSON.stringify({schema_version:1,note:'Made by tools/visual_assets/build_far_aircraft.mjs from the aircraft models named in source; the same rights as those models.',
    cell:SHEET.cell,bearings:SHEET.bearings,heights_deg:SHEET.heights,pictures:Object.fromEntries(Object.entries(pictures).sort(([a],[b])=>a<b?-1:1))},null,1)+'\n');
}finally{await browser.close();rmSync(work,{recursive:true,force:true});}
