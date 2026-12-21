import * as T from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {separateOpticalPasses} from './optical_material_passes.js';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {clone as cloneRig} from 'three/addons/utils/SkeletonUtils.js';
import {mergeGeometries} from 'three/addons/utils/BufferGeometryUtils.js';
import {vehicleShapes} from './camera_vehicle_fit.js';
import {defaultPedestrianHeight,mixBearing,presentVehiclePosition,turnBetween,vehicleCoordinate,vehicleForecastAdvance,
  vehicleGroundInterpolation,vehiclePresentationHeading} from './drone_street_motion.js';
import {roadBridge,roadDisplacement} from './camera_road_kinematics.js';
import {StreetWallSurfaces} from './street_wall_surfaces.js';
import {StreetElevation} from './street_elevation.js';
import {FlightRibbon,FlightTrail,GroundMark,PlumbLine} from './drone_flight_ribbon.js';
import {movingTrafficModel,ridingScooter} from './campus_traffic_models.js';
import {CampusGroundFrame,surveyPixelNE} from './campus_street_survey.js';
export {StreetTrackFilter, bracket, refineStreetFrame} from './drone_street_motion.js';
export {StreetRegistration} from './drone_street_registration.js';

const rad=Math.PI/180;
const pos=(n,e,y=0)=>new T.Vector3(e,y,-n);
const assets='/visual-assets/environment/urban_photography/';
const symbols=new Map([[13,'drone_hex_pro'],[1,'pedestrian_mei'],[2,vehicleShapes.get(2).file],[3,'sparrow'],[4,'street_tree'],
  [8,'street_lamp'],[9,'city_bicycle'],[10,'scooter'],[14,'aerodt_dog_01'],[15,'aerodt_child_02'],
  [11,'delivery_van'],[12,'city_bus']]);
const paint=(color)=>new T.MeshStandardMaterial({color,roughness:.9,side:T.DoubleSide});
const flat=(color)=>new T.MeshBasicMaterial({color,side:T.DoubleSide});
const north=new T.Vector3(0,0,-1);
// The top view as a perspective picture (viewpoint): a 30° field from above, no higher than 140 m.
const TOP_FIELD_DEG=30,TOP_EYE_M=140;
// The marks of the aircraft (its path, the ring under it) keep a size that reads from wherever the map is seen:
// where the picture shows fewer pixels to a metre than this at the aircraft they are drawn larger, up to
// MARK_MOST times their size in metres.
const MARK_PX_PER_M=16,MARK_MOST=3.5;
// A step of the zoom (its buttons) is eased in over about a fifth of a second.
const ZOOM_SETTLE_S=.055;
// What says where the aircraft is and where it is going (its forecast path, the path it has flown, the point under
// it and the line down to that point) is drawn on a layer of its own: over a photograph of the reconstruction
// (pictureElsewhere) only that layer is drawn, on a see-through picture.
const MARKS=1;
// Same light direction as the campus daylight HDR, scaled per metre above the ground.
const streetSun=new T.Vector3(.553042,.743008,.376940).divideScalar(.743008);
const streetPalettes={
  light:{sky:0xe8edef,ground:0xdadbd7,vegetation:0xbecbbd,lawn:0xc7d1c4,water:0x9ebfc6,shore:0x879fa4,paving:0xd0d0ca,
    walk:0xe1ded5,curb:0xf0eee5,road:0x899398,parking:0xa4aba9,mark:0xe9eeee,divider:0xd9c390,ramp:0xbab6a6,
    wall:0xbac4c6,roof:0xdce2e1,footprint:0xafb9b8},
  dark:{sky:0x28343c,ground:0x343b3e,vegetation:0x3f4b42,lawn:0x3c4840,water:0x253e49,shore:0x49616a,paving:0x484f51,
    walk:0x5d6260,curb:0x838e90,road:0x414c56,parking:0x525d62,mark:0xb6c3c6,divider:0xb6a478,ramp:0x626964,
    wall:0x515f69,roof:0x67757d,footprint:0x485459},
};

function bindFade(item,root,shared=false){
  const bind=source=>{
    if(shared&&item.copies.has(source))return item.copies.get(source);
    const material=shared?source.clone():source;
    if(shared)item.copies.set(source,material);
    item.materials.push({material,opacity:material.opacity,transparent:material.transparent,
      depthWrite:material.depthWrite,alphaTest:material.alphaTest});
    return material;
  };
  root.traverse(o=>{if(o.material)o.material=Array.isArray(o.material)?o.material.map(bind):bind(o.material);});
  item.appliedAlpha=null;
}

function fadeItem(item,alpha){
  item.alpha=alpha;
  if(item.appliedAlpha===alpha)return;
  for(const {material,opacity,transparent,depthWrite,alphaTest} of item.materials){
    material.opacity=opacity*alpha;material.alphaTest=alphaTest*alpha;
    material.transparent=transparent||alpha<.995;
    material.depthWrite=depthWrite&&alpha>=.995;
  }
  item.appliedAlpha=alpha;
}

function outline(points){
  const s=new T.Shape();
  points.forEach(([n,e],i)=>i?s.lineTo(e,n):s.moveTo(e,n));
  s.closePath();return s;
}
function ribbon(points,width,height){
  const vertices=[],indices=[];
  const centers=points.filter(([n,e],i)=>!i||n!==points[i-1][0]||e!==points[i-1][1]);
  const normals=centers.slice(1).map(([n,e],i)=>{
    const dn=n-centers[i][0],de=e-centers[i][1],length=Math.hypot(dn,de);
    return [-de/length,dn/length];
  });
  const closed=centers.length>2&&centers[0][0]===centers.at(-1)[0]&&centers[0][1]===centers.at(-1)[1];
  centers.forEach(([n,e],i)=>{
    const a=normals[i-1]??(closed?normals.at(-1):normals[0]),b=normals[i]??(closed?normals[0]:a);
    if(!a||!b)return;
    const scale=width/2/Math.max(.5,1+a[0]*b[0]+a[1]*b[1]);
    const dn=(a[0]+b[0])*scale,de=(a[1]+b[1])*scale;
    vertices.push(e+de,height,-n-dn,e-de,height,-n+dn);
    if(i){const j=2*i;indices.push(j-2,j,j-1,j,j+1,j-1);}
  });
  const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));g.setIndex(indices);return g;
}
function tintLandCover(texture,palette){
  const {data,width:w,height:h}=texture.image,rows=texture.userData.rows;
  for(let row=0;row<h;row++)for(let col=0;col<w;col++){
    const edge=Math.min(row,h-1-row,col,w-1-col);
    const t=parseInt(rows[h-1-row][col],16)/15*Math.min(1,edge/2);
    const at=4*(row*w+col);
    for(let k=0;k<3;k++){
      const shift=16-8*k,a=(palette.ground>>shift)&255,b=(palette.vegetation>>shift)&255;
      data[at+k]=Math.round(a+(b-a)*t);
    }
    data[at+3]=255;
  }
  texture.needsUpdate=true;
}

function groundUV(geometry,west,south,width,depth){
  const p=geometry.getAttribute('position'),uv=new T.Float32BufferAttribute(new Float32Array(2*p.count),2);
  for(let i=0;i<p.count;i++)uv.setXY(i,(p.getX(i)-west)/width,(-p.getZ(i)-south)/depth);
  geometry.setAttribute('uv',uv);
}

function tintLawn(material,palette){
  const ground=new T.Color(palette.ground),lawn=new T.Color(palette.lawn);
  material.color.setRGB(.55+.45*lawn.r/ground.r,.55+.45*lawn.g/ground.g,.55+.45*lawn.b/ground.b);
}

// One repeating microtexture for the pavement, below the scale of street
// markings. Mipmaps integrate the grain into the flat colour in the distance.
function pavementGrain(){
  const width=64,data=new Uint8Array(width*width*4);
  let seed=84317;
  const noise=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const patch=Array.from({length:64},noise);
  const broad=(x,y)=>patch[(x%8)+8*(y%8)];
  for(let y=0;y<width;y++)for(let x=0;x<width;x++){
    const u=x>>3,v=y>>3,fx=(x%8)/8,fy=(y%8)/8;
    const low=T.MathUtils.lerp(T.MathUtils.lerp(broad(u,v),broad(u+1,v),fx),
      T.MathUtils.lerp(broad(u,v+1),broad(u+1,v+1),fx),fy);
    const brightness=Math.round(222+19*low+14*noise()),i=4*(x+y*width);
    data[i]=data[i+1]=data[i+2]=brightness;data[i+3]=255;
  }
  const texture=new T.DataTexture(data,width,width);
  texture.wrapS=texture.wrapT=T.RepeatWrapping;texture.magFilter=T.LinearFilter;
  texture.minFilter=T.LinearMipmapLinearFilter;texture.generateMipmaps=true;texture.needsUpdate=true;
  return texture;
}

function addMappedGround(group,site,palette,doc){
  const cover=site.street_survey?.land_cover;
  if(!cover)return;
  const [s,w,n,e]=cover.bounds_ne_m,rows=cover.vegetation,h=rows.length,width=rows[0].length;
  const plane=new T.PlaneGeometry(e-w,n-s).rotateX(-Math.PI/2).translate((w+e)/2,0,-(s+n)/2);
  const tex=new T.DataTexture(new Uint8Array(width*h*4),width,h);
  tex.colorSpace=T.SRGBColorSpace;tex.magFilter=T.LinearFilter;tex.minFilter=T.LinearMipmapLinearFilter;tex.generateMipmaps=true;
  tex.userData.rows=rows;tintLandCover(tex,palette);group.userData.landCover=tex;
  const land=new T.Mesh(plane,new T.MeshBasicMaterial({map:tex,depthWrite:false}));
  land.name='surveyed-land-cover';land.renderOrder=-19;group.add(land);
  const lawn=group.children.find(o=>o.userData.surface==='lawn');
  if(lawn){
    groundUV(lawn.geometry,w,s,e-w,n-s);
    lawn.material.map=tex;tintLawn(lawn.material,palette);
  }
  if(!doc)return;
  // Union roof and wall projections before blurring. Overlapping walls cast
  // one shadow and retain the building's surveyed footprint and height.
  const limit=doc.defaultView?.matchMedia?.('(max-width: 700px)')?.matches?640:1024;
  const scale=limit/Math.max(e-w,n-s),mask=doc.createElement('canvas');
  mask.width=Math.max(1,Math.round((e-w)*scale));mask.height=Math.max(1,Math.round((n-s)*scale));
  const ctx=mask.getContext('2d'),px=mask.width/(e-w),py=mask.height/(n-s);
  const fill=points=>{
    ctx.beginPath();points.forEach(([north,east],i)=>{
      const x=(east-w)*px,y=(n-north)*py;if(i)ctx.lineTo(x,y);else ctx.moveTo(x,y);
    });ctx.closePath();ctx.fill();
  };
  ctx.fillStyle='white';
  for(const b of site.buildings){
    const roof=b.footprint.map(([bn,be])=>[bn+streetSun.z*b.height_m,be-streetSun.x*b.height_m]);
    fill(roof);fill(b.footprint);
    b.footprint.forEach((a,i)=>{const j=(i+1)%roof.length;fill([a,b.footprint[j],roof[j],roof[i]]);});
  }
  const soft=doc.createElement('canvas');soft.width=mask.width;soft.height=mask.height;
  const softCtx=soft.getContext('2d');softCtx.filter='blur('+Math.max(.7,1.05*scale)+'px)';softCtx.drawImage(mask,0,0);
  const shade=new T.Mesh(plane,new T.MeshBasicMaterial({map:new T.CanvasTexture(soft),color:0x394750,opacity:.23,
    transparent:true,depthWrite:false}));
  shade.name='mapped-building-shadows';shade.position.y=.089;shade.renderOrder=-6;
  group.add(shade);group.userData.buildingShade=shade.material;
}

function buildMap(site,palette,photo,doc){
  const group=new T.Group(),batches=new Map();
  function add(color,g){
    const geometry=g.index?g.toNonIndexed():g;
    for(const name of Object.keys(geometry.attributes))if(name!=='position')geometry.deleteAttribute(name);
    if(!batches.has(color))batches.set(color,[]);batches.get(color).push(geometry);
    if(g!==geometry)g.dispose();
  }
  function surface(points,color,height,holes){
    if(!points||points.length<3)return;
    const shape=outline(points);if(holes)shape.holes=holes.map(outline);
    add(color,new T.ShapeGeometry(shape).rotateX(-Math.PI/2).translate(0,height,0));
  }
  for(const patch of site.lawns)surface(patch.points,'lawn',.01);
  for(const patch of site.water){
    surface(patch.points,'water',.018,patch.holes);
    if(patch.points.length>=3)add('shore',ribbon([...patch.points,patch.points[0]],.42,.025));
  }
  for(const patch of site.paved)surface(patch.points,'paving',.021);
  const roadKinds=new Set(['road','avenue','service']),connections=new Map();
  for(const way of site.paths)if(roadKinds.has(way.kind))way.points.forEach((p,i)=>{
    const key=p.join(','),degree=i===0||i===way.points.length-1?1:2;
    connections.set(key,(connections.get(key)??0)+degree);
  });
  function roadPath(way,points){
    if(points.length<2)return;
    const street=roadKinds.has(way.kind),width=way.width_m;
    if(!street){add('walk',ribbon(points,width,.035));return;}
    function strip(kind,span,y){
      add(kind,ribbon(points,span,y));
      for(const p of [points[0],points.at(-1)])if(connections.get(p.join(','))>=2)
        add(kind,new T.CircleGeometry(span/2,20).rotateX(-Math.PI/2).translate(p[1],y,-p[0]));
    }
    // The centreline map supplies a road width only. Keep its neutral edge
    // separate from sidewalks traced in the photograph or mapped as footways.
    if(way.kind!=='service')strip('paving',width+2.2,.045);
    strip('curb',width+.38,.055);strip('road',width,.065);
    if(width<5||way.kind==='service')return;
    let travelled=0;
    for(let i=1;i<points.length;i++){
      const a=pos(...points[i-1]),b=pos(...points[i]),length=a.distanceTo(b);
      if(!length)continue;
      const step=b.clone().sub(a).divideScalar(length);
      const mouth=width*.65+.7;
      const first=travelled+(connections.get(points[i-1].join(','))>2?mouth:0);
      const last=travelled+length-(connections.get(points[i].join(','))>2?mouth:0);
      for(let k=Math.floor(first/5)*5;k<last;k+=5){
        const start=Math.max(first,k),end=Math.min(last,k+2.1);
        if(end<=start)continue;
        const u=a.clone().addScaledVector(step,start-travelled),v=a.clone().addScaledVector(step,end-travelled);
        add('mark',ribbon([[-u.z,u.x],[-v.z,v.x]],.14,.085));
      }
      travelled+=length;
    }
  }
  const survey=site.street_survey;
  for(const way of site.paths){
    if(survey&&way.osm===survey.way){
      const [start,end]=survey.vertices;
      roadPath(way,way.points.slice(0,start+1));roadPath(way,way.points.slice(end));
    }else roadPath(way,way.points);
  }
  for(const patch of survey?.areas??[])surface(patch.points,patch.kind,.07);
  for(const line of survey?.lines??[])add(line.kind,ribbon(line.points,line.width_m,.084));
  if(photo){
    const frame=new CampusGroundFrame(site),[ox,oy]=photo.origin_px;
    const ne=([x,y])=>surveyPixelNE(frame,photo.zoom,ox+x,oy+y);
    for(const crossing of photo.crosswalks??[])for(const [x,y,length,width,angle] of crossing.bars){
      const c=Math.cos(angle*rad),s=Math.sin(angle*rad);
      const corners=[[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v])=>
        ne([x+u*length/2*c-v*width/2*s,y+u*length/2*s+v*width/2*c]));
      surface(corners,'mark',.087);
    }
    for(const loop of photo.forecourt_stone?.paving_loops_px??[])surface(loop.map(ne),'paving',.025);
    for(const curb of photo.forecourt_stone?.curbs??[]){
      const loop=curb.loop_px.map(ne);add('curb',ribbon([...loop,loop[0]],curb.width_m,.084));
    }
  }
  // Paint all adjoining street surfaces before the kerbs and paint. Parking
  // entrances use surveyed curb breaks, so a border never closes a driveway.
  const order={lawn:-18,water:-17,shore:-16,paving:-15,walk:-14,curb:-13,parking:-12,road:-11,ramp:-10,divider:-9,mark:-8};
  const surfaces=new Set(batches.keys());
  for(const b of site.buildings){
    const g=new T.ExtrudeGeometry(outline(b.footprint),{depth:b.height_m,bevelEnabled:false}).rotateX(-Math.PI/2);
    add('wall',g);
    surface(b.footprint,'roof',b.height_m+.04);
    // The footprint remains legible on the ground even when a roof is outside the view.
    add('footprint',ribbon([...b.footprint,b.footprint[0]],.24,.10));
  }
  const pavedSurfaces=new Set(['walk','road','parking','paving']),grain=pavementGrain();
  for(const [surface,items] of batches){
    const merged=mergeGeometries(items);merged.computeVertexNormals();
    const material=surface==='wall'?paint(palette.wall):flat(palette[surface]);
    if(pavedSurfaces.has(surface)){groundUV(merged,0,0,4,4);material.map=grain;}
    const mesh=new T.Mesh(merged,material);
    mesh.userData.surface=surface;
    if(surfaces.has(surface)){material.depthWrite=false;mesh.renderOrder=order[surface];}
    group.add(mesh);items.forEach(g=>g.dispose());
  }
  addMappedGround(group,site,palette,doc);
  return group;
}

export class StreetLocator {
  constructor(canvas,site){
    this.context=canvas.getContext('2d');this.canvas=canvas;
    const path=(points,closed)=>{const p=new Path2D();points.forEach(([n,e],i)=>i?p.lineTo(e,-n):p.moveTo(e,-n));if(closed)p.closePath();return p;};
    this.water=site.water.map(v=>path(v.points,true));this.grass=site.lawns.map(v=>path(v.points,true));
    this.buildings=site.buildings.map(b=>path(b.footprint,true));
    this.streets=site.paths.map(v=>({p:path(v.points,false),width:v.width_m}));
  }
  draw(e,n,heading,theme='light'){
    const c=this.context,w=this.canvas.width,h=this.canvas.height,scale=w/325;
    const palette=streetPalettes[theme]??streetPalettes.light;
    const color=value=>'#'+value.toString(16).padStart(6,'0');
    c.setTransform(1,0,0,1,0,0);c.fillStyle=color(palette.ground);c.fillRect(0,0,w,h);
    c.setTransform(scale,0,0,scale,w/2-e*scale,h/2+n*scale);
    for(const [polys,tint] of [[this.grass,palette.lawn],[this.water,palette.water],[this.buildings,palette.wall]]){
      c.fillStyle=color(tint);for(const p of polys)c.fill(p);
    }
    c.strokeStyle=color(palette.road);c.lineJoin='round';for(const s of this.streets){c.lineWidth=Math.max(2,s.width);c.stroke(s.p);}
    c.setTransform(1,0,0,1,0,0);c.fillStyle=theme==='dark'?'#d6e5ed':'#233f42';c.font='bold 18px sans-serif';c.fillText('N ↑',12,26);
    c.fillRect(12,h-11,scale*50,3);c.font='15px sans-serif';c.fillText('50 m',12,h-15);
    c.translate(w/2,h/2);c.rotate(heading*rad);c.beginPath();c.arc(0,0,15,0,2*Math.PI);c.fillStyle='#ffffffcc';c.fill();
    c.beginPath();c.moveTo(0,-13);c.lineTo(8,9);c.lineTo(0,5);c.lineTo(-8,9);c.closePath();c.fillStyle='#00746c';c.fill();c.strokeStyle='#fff';c.lineWidth=1.5;c.stroke();
  }
}

// Tracks and navigation are relative to the sensor launch origin. Map offsets are relative to the site.
export function mapAnchor(catalog,reference,courseId){
  const s=catalog.site;
  if(courseId){const course=catalog.courses.find(c=>c.id===courseId);return course?.launch_ne_m??null;}
  if(!Array.isArray(reference)||reference.length<2||!reference.slice(0,2).every(Number.isFinite))return null;
  for(const c of catalog.courses){
    if(Math.abs(c.origin.latitude-reference[0])<1e-7&&Math.abs(c.origin.longitude-reference[1])<1e-7)return c.launch_ne_m;
  }
  const n=(reference[0]-s.origin.latitude)*rad*6371000;
  const e=(reference[1]-s.origin.longitude)*rad*6371000*Math.cos(s.origin.latitude*rad);
  return Math.hypot(n,e)<2*s.range_m?[n,e]:null;
}

function free(root){
  const gs=new Set(),ms=new Set(),ts=new Set();
  root.traverse(o=>{if(o.geometry)gs.add(o.geometry);for(const m of [].concat(o.material??[])){
    ms.add(m);for(const v of Object.values(m))if(v?.isTexture)ts.add(v);
  }});
  gs.forEach(g=>g.dispose());ms.forEach(m=>m.dispose());ts.forEach(t=>t.dispose());
}

function streetBodyFinish(root,label){
  const bodyColour={2:0x91a5b5,11:0xc9cfcc,12:0x7b9da4}[label];
  if(!bodyColour)return;
  const treated=new Set(),windowTint=new T.Color(0xa0b3bd);
  root.traverse(node=>{
    for(const m of [].concat(node.material??[])){
      if(treated.has(m)||!m.isMeshStandardMaterial)continue;
      treated.add(m);
      if(m.transmission>0){
        // At map scale a shaded window keeps the outline legible as vehicles
        // overlap. The lamp lenses retain their original colour and texture.
        m.transmission=0;
        if(m.name==='glass'||m.name==='PaletteMaterial002'){
          m.color.multiply(windowTint);m.metalness=.18;m.roughness=.34;
        }
      }else if(m.name==='paint'||m.name==='paint_body'){
        // Neutral class-model finishes. The sensor does not report vehicle paint.
        m.color.setHex(bodyColour);m.metalness=.12;m.roughness=.48;
      }else if(m.name==='glass'||m.name==='roof_paint_body'){
        m.metalness=.14;m.roughness=.4;
      }
    }
  });
}

// A service symbol holds one pose. Bake the loaded asset once so every tracked
// person, van and aircraft can share the same rigid geometry across frames.
function streetSymbol(root){
  const parts=[];
  root.updateMatrixWorld(true);
  root.traverse(p=>{if(p.isMesh)parts.push(p);});
  if(parts.some(p=>Array.isArray(p.material)))return root;
  const batches=new Map(),vertex=new T.Vector3(),source=new Set(),materials=new Set(),skeletons=new Set();
  for(const p of parts){
    const m=p.material,g=p.geometry,geometry=new T.BufferGeometry();
    for(const name of ['position','normal','uv','uv1','color','tangent']){
      if(g.hasAttribute(name))geometry.setAttribute(name,g.getAttribute(name).clone());
    }
    if(g.index)geometry.setIndex(g.index.clone());
    if(p.isSkinnedMesh||p.morphTargetInfluences?.length){
      const pos=geometry.getAttribute('position');
      for(let i=0;i<pos.count;i++){p.getVertexPosition(i,vertex);pos.setXYZ(i,vertex.x,vertex.y,vertex.z);}
      geometry.computeVertexNormals();
    }
    geometry.applyMatrix4(p.matrixWorld);
    const tint=m.isMeshStandardMaterial&&!m.map&&!m.normalMap&&!m.roughnessMap&&!m.metalnessMap&&
      !m.emissiveMap&&!m.alphaMap&&!m.aoMap&&!m.transparent&&!m.alphaTest&&!m.isMeshPhysicalMaterial;
    let style='material/'+m.id;
    if(tint){
      const existing=geometry.getAttribute('color'),count=geometry.getAttribute('position').count;
      const colors=new Float32Array(3*count),{r,g:green,b}=m.color;
      for(let i=0;i<count;i++){
        colors[3*i]=r*(existing?.getX(i)??1);colors[3*i+1]=green*(existing?.getY(i)??1);colors[3*i+2]=b*(existing?.getZ(i)??1);
      }
      geometry.setAttribute('color',new T.BufferAttribute(colors,3));
      // Untextured parts do not need separate draw calls for paint or UV seams.
      for(const name of ['tangent','uv','uv1'])geometry.deleteAttribute(name);
      style=['paint',m.roughness,m.metalness,m.side,m.emissive.getHex(),m.emissiveIntensity].join('/');
    }
    const key=style+'/'+Boolean(geometry.index)+'/'+Object.keys(geometry.attributes).sort().join(',');
    let entry=batches.get(key);
    if(!entry){
      const material=m.clone();
      if(tint){material.color.setRGB(1,1,1);material.vertexColors=true;}
      entry={material,parts:[]};batches.set(key,entry);
    }
    entry.parts.push(geometry);source.add(g);materials.add(m);if(p.skeleton)skeletons.add(p.skeleton);
  }
  const result=new T.Group();
  for(const {parts:geometries,material} of batches.values()){
    const geometry=geometries.length===1?geometries[0]:mergeGeometries(geometries);
    if(geometries.length>1)for(const g of geometries)g.dispose();
    result.add(new T.Mesh(geometry,material));
  }
  for(const resource of [...source,...materials,...skeletons])resource.dispose();
  return result;
}

function halo(radius,color){
  const ring=new T.Mesh(new T.RingGeometry(radius*.89,radius,64),flat(color));
  ring.rotation.x=-Math.PI/2;return ring;
}
// A soft drop from its round back (y 0) to its point (y 1), `half` wide at its widest: the way a thing goes or
// faces, without the hard corners of an arrow.
function droplet(half){
  const s=new T.Shape();
  s.moveTo(0,1);
  s.quadraticCurveTo(half*.95,.62,half,.3);
  s.quadraticCurveTo(half,0,0,0);
  s.quadraticCurveTo(-half,0,-half,.3);
  s.quadraticCurveTo(-half*.95,.62,0,1);
  return new T.ShapeGeometry(s,10);
}
function noseMark(){
  const mesh=new T.Mesh(droplet(.34).translate(0,-.4,0).scale(.8,.8,1).rotateX(Math.PI/2),flat(0x486aa3));
  return mesh;
}

function vehicleAxisGeometry(){
  const shape=new T.Shape();
  shape.moveTo(-.32,-.5);shape.lineTo(.32,-.5);shape.quadraticCurveTo(.5,-.5,.5,-.36);
  shape.lineTo(.5,.36);shape.quadraticCurveTo(.5,.5,.32,.5);shape.lineTo(-.32,.5);
  shape.quadraticCurveTo(-.5,.5,-.5,.36);shape.lineTo(-.5,-.36);shape.quadraticCurveTo(-.5,-.5,-.32,-.5);
  return new T.ExtrudeGeometry(shape,{depth:1,bevelEnabled:false,curveSegments:4}).rotateX(-Math.PI/2);
}
function travelGeometry(){
  return droplet(.22).rotateX(Math.PI/2);
}

// Share a draw only among fully opaque copies of the same part. The original
// meshes keep the opacity and depth ordering of individually fading tracks.
export class StreetMeshBatches {
  constructor(layer){
    this.layer=layer;
    this.groups=new Map();
    this.matrix=new T.Matrix4();
    this.clip=new T.Matrix4();
    this.frustum=new T.Frustum();
    this.bounds=new T.Sphere();
    this.hidden=[];
  }
  part(item,mesh,source,relative=null){
    const {material}=source;
    if(material.transparent||material.opacity!==1||!material.depthWrite)return;
    let group=this.groups.get(source);
    if(!group){
      group={source,entries:[],draw:null,capacity:0};
      this.groups.set(source,group);
    }
    (item.batchParts??=[]).push({item,mesh,relative,group});
  }
  draw(items,camera,render){
    camera.updateMatrixWorld();
    this.layer.updateWorldMatrix(true,false);
    this.clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).multiply(this.layer.matrixWorld);
    this.frustum.setFromProjectionMatrix(this.clip);
    for(const group of this.groups.values())group.entries.length=0;
    for(const item of items){
      if(item.alpha!==1||!item.node.visible||!item.batchParts)continue;
      item.node.updateMatrix();
      if(item.model?.visible)item.model.updateMatrix();
      for(const entry of item.batchParts){
        if(entry.mesh.visible&&(!entry.relative||item.model.visible))entry.group.entries.push(entry);
      }
    }
    try{
      for(const group of this.groups.values()){
        const {entries,source}=group,count=entries.length;
        if(count<2){if(group.draw)group.draw.visible=false;continue;}
        if(count>group.capacity){
          group.draw?.removeFromParent();group.draw?.dispose();
          group.capacity=2**Math.ceil(Math.log2(count));
          const mesh=group.draw=new T.InstancedMesh(source.geometry,source.material,group.capacity);
          mesh.renderOrder=source.renderOrder;
          mesh.layers.mask=source.layers.mask;
          mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
          mesh.frustumCulled=false;
          this.layer.add(mesh);
        }
        const mesh=group.draw;
        const geometry=source.geometry;
        if(!geometry.boundingSphere)geometry.computeBoundingSphere();
        let visible=0;
        for(const entry of entries){
          const item=entry.item;
          this.matrix.copy(item.node.matrix);
          if(entry.relative)this.matrix.multiply(item.model.matrix).multiply(entry.relative);
          else{
            entry.mesh.updateMatrix();
            this.matrix.multiply(entry.mesh.matrix);
          }
          entry.mesh.visible=false;
          this.hidden.push(entry.mesh);
          if(entry.mesh.frustumCulled&&
             !this.frustum.intersectsSphere(this.bounds.copy(geometry.boundingSphere).applyMatrix4(this.matrix)))continue;
          mesh.setMatrixAt(visible++,this.matrix);
        }
        mesh.count=visible;mesh.visible=visible>0;
        if(visible)mesh.instanceMatrix.needsUpdate=true;
      }
      return render();
    }finally{
      for(const mesh of this.hidden)mesh.visible=true;
      this.hidden.length=0;
      for(const group of this.groups.values())group.entries.length=0;
    }
  }
  dispose(){
    for(const {draw} of this.groups.values()){
      draw?.removeFromParent();draw?.dispose();
    }
    this.groups.clear();
  }
}

export class StreetContactShadows {
  constructor(layer,theme){
    this.layer=layer;this.stamp=new T.Object3D();
    this.material=new T.ShaderMaterial({
      uniforms:{ink:{value:new T.Color(0x25323b)},intensity:{value:theme==='dark' ? .63 : 1}},
      vertexShader:`
        attribute vec4 footprint;
        attribute vec4 projectedShade;
        varying vec4 body;
        varying vec2 local, sweep;
        varying float shade,shape;
        void main(){
          body=footprint;sweep=projectedShade.xy;
          vec2 span=2.0*(body.xy+body.z)+abs(sweep);
          local=vec2(uv.x-.5,.5-uv.y)*span;
          vec4 eye=modelViewMatrix*instanceMatrix*vec4(position,1.0);
          shape=projectedShade.w;shade=projectedShade.z*(1.0-smoothstep(55.0,165.0,-eye.z));
          gl_Position=projectionMatrix*eye;
        }`,
      fragmentShader:`
        uniform vec3 ink;uniform float intensity;
        varying vec4 body;
        varying vec2 local,sweep;
        varying float shade,shape;
        float boxDistance(vec2 p,vec2 size){
          vec2 d=abs(p)-size;
          return length(max(d,vec2(0.0)))+min(max(d.x,d.y),0.0);
        }
        float vehicleShade(){
          vec2 halfSweep=.5*sweep,box=body.xy-body.ww;
          vec2 q=abs(local)-box-abs(halfSweep);
          vec2 axis=vec2(-sweep.y,sweep.x)/max(.001,length(sweep));
          float side=dot(local,axis);
          float inside=max(max(q.x,q.y),abs(side)-dot(box,abs(axis)));
          float edge=inside;
          if(inside>0.0){
            vec2 corner=sign(axis)*box*sign(side);
            float t=clamp(dot(local-corner,sweep)/max(.0001,dot(sweep,sweep)),-.5,.5);
            edge=min(length(local-corner-t*sweep),min(boxDistance(local-halfSweep,box),boxDistance(local+halfSweep,box)));
          }
          edge-=body.w;
          float feather=max(body.z,.7*fwidth(edge));
          return 1.0-smoothstep(-feather,feather,edge);
        }
        float organicShade(){
          // A projected ellipsoid gives people, canopies and airborne objects
          // a smooth silhouette even when their heading crosses the sun.
          vec2 radius=body.xy+.85*body.z,halfSweep=sweep*.5;
          vec2 variance=radius*radius+halfSweep*halfSweep;
          float crossTerm=halfSweep.x*halfSweep.y;
          float determinant=max(.000001,variance.x*variance.y-crossTerm*crossTerm);
          float d2=(variance.y*local.x*local.x-2.0*crossTerm*local.x*local.y+variance.x*local.y*local.y)/determinant;
          float density=max(0.0,1.0-d2);
          if(shape<1.5){
            vec2 foot=(local+halfSweep)/max(vec2(.06),body.xy*.58+.08);
            float contact=max(0.0,1.0-dot(foot,foot));
            return max(density*density,.60*contact*contact);
          }
          return density*density;
        }
        void main(){
          float alpha=shape<.5?vehicleShade():organicShade();
          gl_FragColor=vec4(ink,shade*intensity*alpha);
          #include <colorspace_fragment>
        }`,
      transparent:true,depthWrite:false,blending:T.NormalBlending
    });
  }
  reserve(count){
    if(count<=(this.mesh?.instanceMatrix.count??0))return;
    this.releaseMesh();
    const capacity=2**Math.ceil(Math.log2(Math.max(16,count)));
    const geometry=new T.PlaneGeometry(1,1).rotateX(-Math.PI/2);
    this.footprint=new T.InstancedBufferAttribute(new Float32Array(4*capacity),4).setUsage(T.DynamicDrawUsage);
    this.cast=new T.InstancedBufferAttribute(new Float32Array(4*capacity),4).setUsage(T.DynamicDrawUsage);
    geometry.setAttribute('footprint',this.footprint);geometry.setAttribute('projectedShade',this.cast);
    this.mesh=new T.InstancedMesh(geometry,this.material,capacity);
    this.mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);this.mesh.frustumCulled=false;
    this.mesh.renderOrder=-1;this.layer.add(this.mesh);
  }
  place(i,node,width,length,base,height,round,alpha,shape){
    const c=Math.cos(node.rotation.y),s=Math.sin(node.rotation.y);
    const dx=-streetSun.x*height,dz=-streetSun.z*height;
    const u=c*dx-s*dz,v=s*dx+c*dz;
    const blur=.15+.16*base+.07*height,stamp=this.stamp;
    this.footprint.setXYZW(i,width/2,length/2,blur,Math.min(width/2,length/2,round));
    this.cast.setXYZW(i,u,v,alpha,shape);
    stamp.position.set(node.position.x-streetSun.x*(base+height/2),.097,node.position.z-streetSun.z*(base+height/2));
    stamp.rotation.y=node.rotation.y;stamp.scale.set(width+2*blur+Math.abs(u),1,length+2*blur+Math.abs(v));stamp.updateMatrix();
    this.mesh.setMatrixAt(i,stamp.matrix);
  }
  update(items,assets,ego,egoSize){
    this.reserve(items.size+1);
    let count=0;
    for(const item of items.values()){
      if(!item.node.visible||!(item.model?.visible||item.axis?.visible))continue;
      const label=item.track.label,size=item.axis?.scale,model=item.model,asset=assets.get(label);
      const w=size?.x??(asset&&model?asset.size.x*model.scale.x:0);
      const l=size?.z??(asset&&model?asset.size.z*model.scale.z:0);
      const h=size?.y??(asset&&model?asset.size.y*model.scale.y:0);
      if(!(w>0&&l>0&&h>0))continue;
      const air=label===3||label===13,tree=label===4;
      const base=Math.max(0,item.node.position.y-(air?h/2:.1))+(tree ? .46*h : 0);
      const density=air ? .19/(1+base*.31)**2 : tree ? .16 : size ? .24 : .21;
      const alpha=(item.alpha??1)*density;
      if(alpha<.01)continue;
      const shape=size ? 0 : air||tree ? 2 : 1;
      this.place(count++,item.node,w*(size ? .88 : .76),l*(size ? .91 : .82),
        base,h*(tree ? .44 : .9),size ? .36 : 0,alpha,shape);
    }
    if(ego.visible&&egoSize){
      const {x,y,z}=egoSize;
      const height=Math.max(0,ego.position.y-y/2),alpha=.21/(1+height*.25)**2;
      if(alpha>=.01)this.place(count++,ego,x*.76,z*.78,height,y,0,alpha,2);
    }
    this.mesh.count=count;this.mesh.visible=count>0;
    if(count){this.mesh.instanceMatrix.needsUpdate=true;this.footprint.needsUpdate=true;this.cast.needsUpdate=true;}
  }
  releaseMesh(){
    if(!this.mesh)return;
    this.mesh.removeFromParent();this.mesh.geometry.dispose();this.mesh.dispose();this.mesh=null;
  }
  dispose(){this.releaseMesh();this.material.dispose();}
}


export class DroneStreetScene {
  constructor(canvas,project,theme='light'){
    this.canvas=canvas;this.project=project;this.scene=new T.Scene();
    this.theme=theme==='dark'?'dark':'light';this.showMotion=false;this.projectTracks=true;
    const palette=streetPalettes[this.theme];
    this.axisGeometry=vehicleAxisGeometry();this.axisMaterial=paint(0x8197ac);
    this.travelGeometry=travelGeometry();this.travelMaterial=flat(0x007871);
    this.scene.background=new T.Color(palette.sky);this.scene.fog=new T.Fog(palette.sky,48,210);
    this.renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true});
    this.releaseMaterialPasses=separateOpticalPasses(this.renderer);
    this.renderer.setPixelRatio(Math.min(devicePixelRatio,2));
    this.orbitCamera=new T.PerspectiveCamera(46,1,.18,1400);
    this.topCamera=new T.OrthographicCamera(-1,1,1,-1,.1,1400);
    this.orbitCamera.layers.enable(MARKS);this.topCamera.layers.enable(MARKS);
    this.camera=this.orbitCamera;
    this.controls=new OrbitControls(this.camera,canvas);this.controls.screenSpacePanning=false;
    this.controls.minZoom=.18;this.controls.maxZoom=9;
    this.controls.minDistance=6;this.controls.maxDistance=200;
    // Orbit and pan hand the view to the operator. A click, pinch or wheel zoom
    // alone keeps the flight direction in view at the operator's chosen scale.
    this.controls.addEventListener('start',()=>{
      this.gesture={target:this.controls.target.clone(),direction:this.camera.getWorldDirection(new T.Vector3())};
    });
    this.controls.addEventListener('change',()=>{
      if(this.gesture){
        const direction=this.camera.getWorldDirection(new T.Vector3());
        if(this.mode==='orbit'&&!this.adjustingView&&(this.gesture.direction.distanceToSquared(direction)>.000001||
          this.gesture.target.distanceToSquared(this.controls.target)>.0025))this.cameraTouched=true;
        this.gesture.target.copy(this.controls.target);this.gesture.direction.copy(direction);
      }
      this.draw();
    });
    this.controls.addEventListener('end',()=>{this.gesture=null;});
    const hemi=new T.HemisphereLight(0xffffff,0x94a1b5,1.85);
    const sun=new T.DirectionalLight(0xfff8ed,1.85);sun.position.copy(streetSun);this.scene.add(hemi,sun);
    // Over a photograph the aircraft is drawn with the marks (draw): it is lit there too.
    hemi.layers.enable(MARKS);sun.layers.enable(MARKS);
    this.fillLight=new T.DirectionalLight(0xcde5f6,this.theme==='dark'?1.6:.35);
    this.fillLight.position.set(52,36,60);this.scene.add(this.fillLight);
    const ground=this.ground=new T.Mesh(new T.PlaneGeometry(6000,6000),flat(palette.ground));
    ground.material.depthWrite=false;ground.renderOrder=-20;
    ground.rotation.x=-Math.PI/2;ground.position.y=-.1;this.scene.add(ground);
    this.layer=new T.Group();this.scene.add(this.layer);
    this.meshBatches=new StreetMeshBatches(this.layer);
    this.contacts=new StreetContactShadows(this.layer,this.theme);
    this.trackRings=new Map();
    this.axisTemplate=new T.Mesh(this.axisGeometry,this.axisMaterial);
    this.travelTemplate=new T.Mesh(this.travelGeometry,this.travelMaterial);
    this.noseTemplate=noseMark();
    this.path=new FlightRibbon();this.layer.add(this.path);
    this.walls=new StreetWallSurfaces(this.layer);
    this.elevation=new StreetElevation(this.layer);
    this.ego=new T.Group();this.ownBody=new T.Group();
    const head=new T.Shape();head.moveTo(0,1.85);head.lineTo(-.53,.78);head.lineTo(.53,.78);head.closePath();
    const arrow=new T.Mesh(new T.ShapeGeometry(head).rotateX(-Math.PI/2),flat(0x007879));
    this.egoFallback=arrow;this.ego.add(arrow,this.ownBody);this.layer.add(this.ego);this.ego.visible=false;
    // The point on the ground under the aircraft (a ring with a glow, drone_flight_ribbon.js), the line down to
    // it, and the path the aircraft has flown.
    this.pad=new GroundMark();this.layer.add(this.pad);this.pad.visible=false;
    this.plumb=new PlumbLine();this.layer.add(this.plumb);
    this.flown=new FlightTrail();this.layer.add(this.flown);
    this.marks=[this.path,this.flown,this.pad,this.plumb];
    for(const mark of this.marks)mark.traverse(node=>node.layers.set(MARKS));
    this.markGround='';this.markSize=1;this.dressMarks();
    this.items=new Map();this.assets=new Map();this.vehiclePresentation=new Map();this.loader=new GLTFLoader();
    this.mode='';this.setMode('orbit');
    this.resize=new ResizeObserver(()=>this.draw());this.resize.observe(canvas);
  }
  setMap(site,survey=null,photo=null){
    if(!this.map){
      this.map=buildMap(site,streetPalettes[this.theme],photo,this.canvas?.ownerDocument);this.scene.add(this.map);this.walls.setMap(this.map,site.buildings);
      if(this.map.userData.buildingShade)this.map.userData.buildingShade.opacity=this.theme==='dark' ? .13 : .23;
      this.landmarks=new Map(site.landmarks.map(b=>[b.id,pos(b.north_m,b.east_m,Math.min(7,b.height_m))]));
      if(survey){
        this.furniture=new T.Group();this.furniture.visible=false;this.map.add(this.furniture);
        const matrix=new T.Matrix4();
        for(const label of [4,8]){
          const sites=survey.sites.filter(s=>s.label===label);
          const ring=new T.RingGeometry(.78,1,label===4?24:4).rotateX(-Math.PI/2);
          const mesh=new T.InstancedMesh(ring,flat(label===4?0x92ada0:0xab9e83),sites.length);
          sites.forEach((p,i)=>{
            const radius=label===4?p.height*.22:.65;
            matrix.makeScale(radius,1,radius).setPosition(p.e,p.base+.13,-p.n);mesh.setMatrixAt(i,matrix);
          });
          mesh.computeBoundingSphere();this.furniture.add(mesh);
        }
      }
    }
    this.map.visible=false;
  }
  showMappedFurniture(show){if(this.furniture){this.furniture.visible=show;this.draw();}}
  showObservedBuildings(show){
    this.walls.show(show);
    for(const item of this.items.values())if(item.track.label===5)item.node.visible=show;
    this.draw();
  }
  async loadAircraft(url){
    const {scene}=await this.loader.loadAsync(url);
    if(this.dead){free(scene);return;}
    const size=new T.Box3().setFromObject(scene).getSize(new T.Vector3());
    // The aircraft is a map symbol; a minimum visual span keeps the rotors readable.
    scene.scale.setScalar(2.35/Math.max(size.x,size.z));scene.rotation.y=Math.PI;
    // Its programs are built before it is shown (0.24 s of the page's wait at a flight's start, 2026-12-12).
    if(typeof this.renderer.compileAsync==='function')await this.renderer.compileAsync(scene,this.camera,this.scene).catch(()=>{});
    if(this.dead){free(scene);return;}
    this.egoSize=size.multiplyScalar(scene.scale.x);this.contactDirty=true;
    this.egoFallback.visible=false;this.ownBody.add(scene);this.draw();
  }
  loadSymbol(label){
    if(this.assets.has(label))return;
    this.assets.set(label,null);
    const file=label===2?'parked_sedan_far':symbols.get(label)+([4,11,12].includes(label)?'_traffic_lod':'');
    const url=label===13?'/visual-assets/aircraft/civilian/drone_hex_pro/model_traffic_lod.glb':
      [14,15].includes(label)?'/visual-assets/people/civilian/'+file+'/model.glb':assets+file+'.glb';
    const load=async()=>{
      if(label!==9&&label!==10)return this.loader.loadAsync(url);
      const {scene:figure,animations}=await this.loader.loadAsync(assets+'pedestrian_mei.glb');
      figure.animations=animations;
      const rider=label===9?movingTrafficModel('bicycle',(await this.loader.loadAsync(url)).scene,figure):ridingScooter(figure);
      rider.advance?.(.4);rider.node.rotation.y=Math.PI;
      return {scene:rider.node,animations:[]};
    };
    load().then(async ({scene,animations})=>{
      if(this.dead){free(scene);return;}
      const clip=T.AnimationClip.findByName(animations,[1,14,15].includes(label)?'walk':'wingbeat');
      if(clip){const m=new T.AnimationMixer(scene);m.clipAction(clip).play();m.setTime(.15);}
      streetBodyFinish(scene,label);
      const symbol=streetSymbol(scene),box=new T.Box3().setFromObject(symbol),size=box.getSize(new T.Vector3()),center=box.getCenter(new T.Vector3());
      const model=new T.Group();symbol.position.x-=center.x;symbol.position.y-=box.min.y;symbol.position.z-=center.z;model.add(symbol);
      model.updateMatrixWorld(true);
      const parts=symbol!==scene?symbol.children.map(source=>({source,relative:source.matrixWorld.clone()})):null;
      await this.prepareModel(model).catch(()=>{});
      if(this.dead){free(scene);return;}
      this.assets.set(label,{model,size,parts});
      for(const t of this.items.values())if(t.track.label===label)this.fit(t);
      this.draw();
    }).catch(()=>{}); // Its class and measured position remain visible via the map marker.
  }
  // A model's shader programs are built off the drawing thread before the map draws it, alone and as a batch (as
  // StreetMeshBatches draws two or more of a kind). Drawn at once, the first car, walker or bird of a flight stopped
  // the map for about a tenth of a second while three linked its programs (2026-12-12). Until then the item keeps
  // its marker.
  // Also as an item draws it while it comes in or goes out (fadeItem makes its materials see-through, and three
  // draws a double-sided one's back and front apart): those programs were linked in the draw that first needed
  // them, 0.1 to 0.2 s each on the campus loop (the first car's tyres and glass 6.8 s in, the first bus 23.5 s in),
  // and again for every bird and walker that came once the last had gone, three letting a program go with the last
  // material that uses it (2026-12-13, tools/map_programs.py). The see-through copies made here are kept
  // (fadingCopy), so their programs are too.
  async prepareModel(model){
    if(typeof this.renderer.compileAsync!=='function')return;
    const batch=new T.Group();
    model.traverse(part=>{
      if(!part.isMesh||part.isInstancedMesh||part.isSkinnedMesh)return;
      const copy=new T.InstancedMesh(part.geometry,part.material,1);
      copy.matrixAutoUpdate=false;copy.matrix.copy(part.matrixWorld);
      batch.add(copy);
    });
    const fading=cloneRig(model);
    fading.traverse(part=>{
      if(part.material)part.material=Array.isArray(part.material)?part.material.map(m=>this.fadingCopy(m)):this.fadingCopy(part.material);
    });
    try{
      await this.renderer.compileAsync(model,this.camera,this.scene);
      if(batch.children.length&&!this.dead)await this.renderer.compileAsync(batch,this.camera,this.scene);
      if(!this.dead)await this.renderer.compileAsync(fading,this.camera,this.scene);
    }finally{for(const copy of batch.children)copy.dispose();}
  }
  // A material as fadeItem leaves an item's own copy of it part of the way in: one for every material, kept until
  // the map is closed.
  fadingCopy(source){
    const kept=this.fadingCopies??=new Map();
    let copy=kept.get(source);
    if(!copy){
      copy=source.clone();
      copy.opacity*=.5;copy.alphaTest*=.5;copy.transparent=true;copy.depthWrite=false;
      kept.set(source,copy);
    }
    return copy;
  }
  setTheme(theme){
    const next=theme==='dark'?'dark':'light';
    if(next===this.theme)return;
    this.theme=next;
    const palette=streetPalettes[next];
    this.fillLight.intensity=next==='dark'?1.6:.35;
    this.scene.background.setHex(palette.sky);this.scene.fog.color.setHex(palette.sky);
    this.ground.material.color.setHex(palette.ground);
    this.contacts.material.uniforms.intensity.value=next==='dark' ? .63 : 1;
    this.dressMarks();
    if(this.map?.userData.landCover)tintLandCover(this.map.userData.landCover,palette);
    if(this.map?.userData.buildingShade)this.map.userData.buildingShade.opacity=next==='dark' ? .13 : .23;
    for(const mesh of this.map?.children??[]){
      if(mesh.userData.surface==='lawn'&&mesh.material.map)tintLawn(mesh.material,palette);
      else if(mesh.userData.surface)mesh.material.color.setHex(palette[mesh.userData.surface]);
    }
    this.draw();
  }
  setMotionDetails(show){
    this.showMotion=show;
    for(const item of this.items.values()){
      this.fit(item);
      if(item.path)item.path.visible=show&&!item.track.age&&item.track.motion==='moving'&&item.history?.length>1;
      if(!show&&item.history)item.history.length=0;
    }
    this.draw();
  }
  setObjectLabels(show){this.projectTracks=show;this.draw();}
  setMode(mode){
    if(this.mode===mode)return;
    const target=this.controls.target,top=mode==='top';
    if(this.mode==='orbit'){
      this.orbitOffset=this.camera.position.clone().sub(target);
      this.orbitPan=this.follow&&target.clone().sub(this.follow);
    }
    this.mode=mode;this.gesture=null;this.zoomGoal=null;
    this.camera=this.controls.object=top?this.topCamera:this.orbitCamera;
    this.controls.enableRotate=!top;
    if(this.follow)target.copy(this.follow);
    if(top)this.camera.position.copy(target).add(new T.Vector3(0,90,.0001));
    else if(this.cameraTouched&&this.orbitOffset){
      if(this.orbitPan)target.add(this.orbitPan);
      this.camera.position.copy(target).add(this.orbitOffset);
    }else{
      if(this.follow)target.add(this.lead);
      this.camera.position.copy(target).add(this.flightOffset(this.orbitOffset?.length()));
    }
    this.updateControls();this.draw();
  }
  flightOffset(distance){
    const angle=(this.flightBearing??0)+6*rad;
    const offset=new T.Vector3(-36*Math.sin(angle),24,36*Math.cos(angle));
    return distance?offset.setLength(distance):offset;
  }
  updateControls(){
    this.adjustingView=true;
    try{this.limitOrbit();this.controls.update();}
    finally{this.adjustingView=false;}
  }
  limitOrbit(){
    // At the lowest angle the eye can still see the road surface and objects above it.
    const distance=Math.max(1,this.camera.position.distanceTo(this.controls.target));
    this.controls.maxPolarAngle=Math.acos(T.MathUtils.clamp((.16-this.controls.target.y)/distance,-.999,.999));
  }
  recenter(){
    if(!this.follow)return;
    const distance=this.camera.position.distanceTo(this.controls.target);
    this.controls.target.copy(this.follow);
    if(this.mode==='orbit'){
      this.cameraTouched=false;this.controls.target.add(this.lead);
      this.camera.position.copy(this.controls.target).add(this.flightOffset(distance));
    }else this.camera.position.copy(this.follow).add(new T.Vector3(0,90,.0001));
    this.updateControls();this.draw();
  }
  // A step of the zoom is not a jump: the picture eases to the new scale (in the logarithm, so that every part of
  // the way looks the same speed). With reduced motion, or where frames cannot be asked for, it is there at once.
  zoom(factor,now=globalThis.requestAnimationFrame,still=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches){
    const camera=this.camera,moving=this.zoomGoal!=null;
    const goal=T.MathUtils.clamp((this.zoomGoal??camera.zoom)*factor,this.controls.minZoom,this.controls.maxZoom);
    if(!now||still){this.zoomGoal=null;camera.zoom=goal;camera.updateProjectionMatrix();this.draw();return;}
    this.zoomGoal=goal;
    if(moving)return;
    let last=null;
    const step=time=>{
      if(this.dead||this.zoomGoal==null)return;
      const dt=last==null?1/60:Math.min(.05,Math.max(0,(time-last)/1000)),gap=Math.log(this.zoomGoal/this.camera.zoom);
      last=time;
      if(Math.abs(gap)<.004){this.camera.zoom=this.zoomGoal;this.zoomGoal=null;}
      else this.camera.zoom*=Math.exp(gap*-Math.expm1(-dt/ZOOM_SETTLE_S));
      this.camera.updateProjectionMatrix();this.draw();
      if(this.zoomGoal!=null)now(step);
    };
    now(step);
  }
  setWide(wide){this.wide=wide;this.zoomGoal=null;this.camera.zoom=1;this.draw();}
  // The marks are dressed for what they lie on (the map by day or by night, or a photograph of the scene) and for
  // how far off they are seen (drone_flight_ribbon.js).
  dressMarks(){
    const ground=this.pictureElsewhere?'photo':this.theme;
    if(ground!==this.markGround){this.markGround=ground;for(const mark of this.marks)mark.setTheme(ground);}
    if(!this.height||!this.ego.visible)return;
    const camera=this.camera,origin=this.layer.position,at=this.ego.position;
    // How many metres of the scene the picture's height shows where the aircraft is.
    const metres=camera.isOrthographicCamera?(camera.top-camera.bottom)/camera.zoom:
      2*Math.hypot(camera.position.x-origin.x-at.x,camera.position.y-at.y,camera.position.z-origin.z-at.z)*Math.tan(camera.fov*rad/2)/camera.zoom;
    const size=T.MathUtils.clamp(MARK_PX_PER_M*metres/this.height,1,MARK_MOST);
    if(Math.abs(size-this.markSize)>.02*this.markSize){this.markSize=size;for(const mark of this.marks)mark.setSize(size);}
  }
  // Where this picture is seen from, for the same scene drawn elsewhere (the reconstruction as a photograph,
  // street_panel.js): the eye and the point looked at as metres east, up and south of the launch point, the vertical
  // field of view in degrees with the zoom in it, and the picture's shape (width over height). The top view's
  // parallel picture is given as an eye high above the ground with the narrow field that shows the same ground.
  viewpoint(){
    if(!this.width||!this.height||!this.ego.visible)return null;
    const origin=this.layer.position,target=this.controls.target,camera=this.camera,aspect=this.width/this.height;
    const east=target.x-origin.x,south=target.z-origin.z;
    if(this.mode==='top'){
      const half=(camera.top-camera.bottom)/2/camera.zoom,height=Math.min(TOP_EYE_M,half/Math.tan(TOP_FIELD_DEG*rad/2));
      return {position:[east,height,south+.0001*height],target:[east,0,south],fov_deg:2*Math.atan(half/height)/rad,aspect};
    }
    const eye=camera.position;
    return {position:[eye.x-origin.x,eye.y,eye.z-origin.z],target:[east,target.y,south],
      fov_deg:2*Math.atan(Math.tan(camera.fov*rad/2)/camera.zoom)/rad,aspect};
  }
  // The picture itself is drawn elsewhere and shown in this one's place: only the names are placed here.
  setPictureElsewhere(elsewhere){this.pictureElsewhere=Boolean(elsewhere);this.draw();}
  terrainAt(u,v){
    if(!this.elevation.mesh.visible||!this.elevation.area)return null;
    const ray=new T.Raycaster();ray.setFromCamera(new T.Vector2(2*u-1,1-2*v),this.camera);
    const hit=ray.intersectObject(this.elevation.mesh,false)[0];
    if(!hit)return null;
    const obstacles=[this.walls.layer,this.walls.registeredLayer,...(this.map?.children??[])];
    for(const obj of obstacles){
      if(!obj.visible||obj.renderOrder<0)continue;
      if((ray.intersectObject(obj,true)[0]?.distance??Infinity)<hit.distance-.08)return null;
    }
    const point=this.layer.worldToLocal(hit.point);
    const reading=this.elevation.inspect(point.x,point.z);
    return reading&&{...reading,east:point.x,south:point.z};
  }
  position(pose,anchor){
    this.layer.position.set(anchor?.[1]??0,0,-(anchor?.[0]??0));
    if(this.map)this.map.visible=Boolean(anchor);
    this.ego.position.set(pose.east_m,pose.height_m,-pose.north_m);
    this.drawPath(pose);
    this.ego.rotation.y=-pose.heading_deg*rad;
    this.pad.position.set(pose.east_m,.13,-pose.north_m);this.pad.rotation.y=this.ego.rotation.y;
    this.ego.visible=this.pad.visible=true;this.contactDirty=true;
    this.plumb.reach(pose.east_m,-pose.north_m,pose.height_m);
    this.flown.add(this.ego.position);
    this.followAircraft(pose);this.draw();
  }
  // The aircraft's own forecast: {time_s, interval_s, altitude_m, points: [[north_m, east_m, altitude_m, heading_deg]]}
  // from the flight (solutions/aam/flight_simulation/mission/flight_forecast.py: the airframe's response model flown ahead
  // under the command in hand, in the wind), or null where the flight makes none.
  setForecast(forecast){this.forecast=forecast?.points?.length?forecast:null;}
  // Where the aircraft is going: its own forecast where there is a fresh one, else its motion carried on.
  drawPath(pose){
    const forecast=this.forecast,origin=this.ego.position;
    if(this.landingGuideVisible){this.path.show(null,origin);return;}
    if(!forecast||!Number.isFinite(pose.time_s)||Math.abs(forecast.time_s-pose.time_s)>1.2){
      this.path.show(pose.forecast_motion,origin);return;
    }
    // From the aircraft as it is shown through the forecast's points still ahead of that moment. Heights are
    // taken from the height the flight had when the forecast was made.
    const points=[[0,0,0]],seconds=[0],level=forecast.altitude_m??forecast.points[0][2];
    forecast.points.forEach(([north,east,altitude],index)=>{
      const ahead=forecast.time_s+(index+1)*forecast.interval_s-pose.time_s;
      if(ahead<.1)return;
      points.push([east-origin.x,altitude-level,-north-origin.z]);seconds.push(ahead);
    });
    if(points.length<2){this.path.show(null,origin);return;}
    this.path.follow(points,origin,seconds,Boolean(forecast.hazard));
  }
  followAircraft(pose){
    const target=this.layer.position.clone().add(this.pad.position);target.y=Math.max(.5,pose.height_m*.53);
    const time=Number.isFinite(pose.time_s)?pose.time_s:performance.now()/1000;
    const elapsed=Number.isFinite(this.viewTime)?time-this.viewTime:0,first=!this.follow||elapsed<0;
    const previous=this.flightBearing,dt=Math.min(.25,Math.max(0,elapsed));
    let north=pose.forecast_motion?.north,east=pose.forecast_motion?.east;
    if(!Number.isFinite(north)||!Number.isFinite(east)){
      north=elapsed>0?(pose.north_m-this.viewNorth)/elapsed:0;
      east=elapsed>0?(pose.east_m-this.viewEast)/elapsed:0;
    }
    const speed=Math.hypot(north,east);
    // The view looks the way the aircraft goes. Flown by hand (`followHeading`) it looks the way the nose
    // points, and turns with it at once: the pilot steers by the picture, also when backing up or sliding sideways.
    const course=this.followHeading?pose.heading_deg*rad:speed>.8?Math.atan2(east,north):first?pose.heading_deg*rad:previous;
    const turn=first?0:Math.atan2(Math.sin(course-previous),Math.cos(course-previous));
    const [settle,fastest]=this.followHeading?[.2,160]:[.55,54];
    const step=first?0:T.MathUtils.clamp(turn*(-Math.expm1(-dt/settle)),-fastest*rad*dt,fastest*rad*dt);
    this.flightBearing=first?course:previous+step;
    this.viewTime=time;this.viewNorth=pose.north_m;this.viewEast=pose.east_m;
    const ahead=T.MathUtils.clamp(9+.58*pose.height_m,8,22);
    this.lead??=new T.Vector3();
    this.lead.set(Math.sin(this.flightBearing)*ahead,0,-Math.cos(this.flightBearing)*ahead);
    if(this.mode==='orbit'&&!this.cameraTouched){
      const offset=this.camera.position.clone().sub(this.controls.target);
      if(first)offset.copy(this.flightOffset(offset.length()));
      else offset.applyAxisAngle(this.camera.up,-step);
      this.controls.target.copy(target).add(this.lead);this.camera.position.copy(this.controls.target).add(offset);
    }else{
      const delta=target.clone().sub(this.follow??this.controls.target);
      this.camera.position.add(delta);this.controls.target.add(delta);
    }
    this.follow=target;this.updateControls();
  }
  // `frames` are the exposures held for presentation (the two given among them): fused tracks are drawn from
  // every one of them that lies near `time`.
  // Flown by hand (`egoLead`), the pilot's own aircraft is drawn where the flight's reports have it now: that far
  // on from where it was at the moment the street is drawn for. The street itself stays as it was photographed.
  // `egoAdvance`: when the drawn moment lies past the newest exposure, how far the flight's reports have the
  // aircraft from where it was at that exposure (`from_s`). The aircraft is then placed by that, not by carrying
  // the exposure's pose on at its forecast motion (measured in direct control: 0.23 m and 2.4 degrees off at the
  // 95th percentile when carried on, against 0.18 m and 0.7 degrees between two exposures).
  ledPose(pose){
    const lead=this.egoLead;
    if(!lead)return pose;
    return {...pose,time_s:pose.time_s+lead.time_s,north_m:pose.north_m+lead.north_m,east_m:pose.east_m+lead.east_m,
      height_m:Math.max(0,pose.height_m+lead.up_m),heading_deg:pose.heading_deg+lead.heading_deg,
      forecast_motion:lead.motion??pose.forecast_motion};
  }
  present(a,b,f,time,frames=null){
    if(this.presentedTime===time&&this.presentedFrame===a){
      // The street has not moved on. The pilot's own aircraft may have.
      if(this.egoLead&&this.presentedPose)this.position(this.ledPose(this.presentedPose),this.presentedAnchor);
      return;
    }
    this.fusedFrames=frames??(a===b?[a]:[a,b]);this.fusedSpan=[a.time_s,b.time_s];
    this.contactDirty=true;
    this.batching=true;
    try{
      const blend=(x,y)=>x+f*(y-x);
      const pose={...a.pose,time_s:time,heading_deg:mixBearing(a.pose.heading_deg,b.pose.heading_deg,f)};
      for(const key of ['east_m','north_m','height_m'])pose[key]=blend(a.pose[key],b.pose[key]);
      const from=a.pose.forecast_motion,to=b.pose.forecast_motion;
      const opticalGap=a===b?Math.max(0,Math.min(.28,time-a.time_s)):0;
      const advance=a===b&&this.egoAdvance?.from_s===a.time_s?this.egoAdvance:null;
      if(f&&from&&to&&from!==to&&b.time_s-a.time_s<=.65){
        const north=blend(from.north,to.north),east=blend(from.east,to.east);
        pose.forecast_motion={north,east,up:blend(from.up,to.up),turn:blend(from.turn,to.turn),course:Math.atan2(east,north)};
      }else if(advance){
        pose.north_m+=advance.north_m;pose.east_m+=advance.east_m;pose.height_m+=advance.up_m;pose.heading_deg+=advance.heading_deg;
      }else if(opticalGap&&from){
        pose.north_m+=from.north*opticalGap;pose.east_m+=from.east*opticalGap;
        pose.height_m+=from.up*opticalGap;
        if(Number.isFinite(pose.heading_rate_dps))pose.heading_deg+=pose.heading_rate_dps*opticalGap;
      }
      const anchor=a.anchor&&b.anchor?a.anchor.map((v,i)=>blend(v,b.anchor[i])):a.anchor;
      this.presentedPose=pose;this.presentedAnchor=anchor;
      this.position(this.ledPose(pose),anchor);
      if(this.presentedFrame!==a){
        this.objects(a.tracks,a.pose);
        this.presentedFrame=a;
      }
      for(const [id,item] of this.items){
        const t=item.track,next=b.byKey.get(id);
        const alpha=t.displayAlpha??1;
        const vehicle=vehicleShapes.has(t.label);
        const place=(x,z,other=null,heading=t.viewAxisDeg??t.viewHeadingDeg)=>{
          if(vehicle&&t.kinematic){
            const previous=this.vehiclePresentation.get(id);
            const presented=presentVehiclePosition(previous,t,other,f,time,x,z,opticalGap?a.time_s:null);
            this.vehiclePresentation.set(id,presented);
            ({x,z}=presented);
            heading=vehiclePresentationHeading(t,presented,heading);
          }
          item.node.position.x=x;item.node.position.z=z;
          if(Number.isFinite(heading))item.node.rotation.y=Math.PI-heading*rad;
        };
        if(t.siteNE&&anchor){
          fadeItem(item,blend(alpha,next?.displayAlpha??alpha));
          item.node.position.x=t.siteNE[1]-anchor[1];item.node.position.z=anchor[0]-t.siteNE[0];continue;
        }
        if(t.fused){this.placeFused(id,item,t,next?.fused?next:null,f,time);continue;}
        if(opticalGap&&t.kinematic){
          if(t.label===4)continue;
          const point=t.bodyWorld??t.world;
          // The shared clock may run ahead of the last exposure during a stall.
          // Taper the unbracketed vehicle advance to avoid rewinding a long
          // extrapolation when the next real pose shows a stop or heavy braking.
          const advance=vehicle?vehicleForecastAdvance(opticalGap,t.travelForecast,t):opticalGap;
          const step=vehicle?(t.travelForecast?
            roadDisplacement(t.travelForecast,advance):[0,0,0]):
            t.velocity.map(speed=>advance*speed);
          place(point[0]+step[0],point[2]+step[2]);
          if([3,13].includes(t.label))item.node.position.y=point[1]+opticalGap*t.velocity[1];
          fadeItem(item,alpha);
          continue;
        }
        fadeItem(item,blend(alpha,next?.displayAlpha??(t.age&&alpha<.4?0:alpha)));
        if(!next||t.label!==next.label||t.label===5){
          if(vehicle&&t.kinematic){
            const point=t.bodyWorld??t.world;
            place(point[0],point[2]);
          }
          continue;
        }
        const p=t.bodyWorld??t.world,q=next.bodyWorld??next.world;
        const movingBody=(t.kinematic&&next.kinematic || item.travel&&!t.age&&!next.age)&&
          [t,next].every(o=>o.motion==='moving'||o.motion==='stationary');
        const dt=b.time_s-a.time_s;
        const coordinate=k=>movingBody?vehicleCoordinate(p[k],q[k],t.velocity?.[k],next.velocity?.[k],dt,f):blend(p[k],q[k]);
        const corrected=roadBridge(t,next,dt,f)??(vehicle&&movingBody?vehicleGroundInterpolation(t,next,dt,f):null);
        const directed=t.kinematic&&Number.isFinite(t.bodyHeadingDeg)&&Number.isFinite(next.bodyHeadingDeg);
        // A confirmed front/rear correction should not animate a half-turn.
        const frontCorrection=directed&&dt<.75&&Math.abs(turnBetween(t.bodyHeadingDeg,next.bodyHeadingDeg))>120;
        const heading=vehicle?mixBearing(t.viewAxisDeg??t.viewHeadingDeg,next.viewAxisDeg??next.viewHeadingDeg,f,
          directed&&!frontCorrection?360:180):
          mixBearing(t.viewHeadingDeg,next.viewHeadingDeg,f);
        place(corrected?.[0]??coordinate(0),corrected?.[2]??coordinate(2),next.kinematic?next:null,heading);
        const height=blend(p[1],q[1]);
        if(t.label===1&&item.model){
          const from=t.viewHeight??defaultPedestrianHeight,to=next.viewHeight??defaultPedestrianHeight;
          const foot=blend(t.viewFootY??Math.max(.1,p[1]-from/2),next.viewFootY??Math.max(.1,q[1]-to/2));
          this.sizePedestrian(item,blend(from,to),foot);
        }else if(t.label===3||t.label===13)item.node.position.y=height;
        else if(item.model||item.axis)item.node.position.y=Math.max(.1,height-item.tagHeight/2);
        if(item.travel?.visible){
          const course=mixBearing(t.courseDeg,next.courseDeg,f);
          this.travelVector(item,course,Number.isFinite(next.speed)?blend(t.speed,next.speed):t.speed);
        }
      }
      this.partFused(time);
      // A temporary occlusion or overlap can remove a mesh without ending the
      // optical track. Keep only the same ID's pose through that short interval.
      for(const [id,state] of this.vehiclePresentation)if(time-state.time>(state.label===12?2.6:.85))this.vehiclePresentation.delete(id);
      this.presentedTime=time;
    }finally{this.batching=false;}
    this.draw();
  }
  // A fused track (traffic_fusion.js) is one steady estimate of its object at every exposure. The map draws the
  // flight's present moment, a tenth or two of a second past the newest exposure (ExposureClock `live`): each of
  // the last few estimates, carried to that moment by the object's velocity, says where the object is now, and
  // the nearer in time it is the more it counts. (Drawn behind the newest exposure, as for a held picture, the
  // estimates on both sides of the drawn moment count the same way.) A correction made at one exposure is
  // thereby spread over the ones round it instead of being drawn as a jerk, and across a gap in the exposures
  // the object simply runs on. The velocity it is carried by is the mean of its answers over the last six
  // tenths of a second (measured: carried by each answer's own, the drawing was a tenth less steady and no
  // nearer the truth).
  // What is drawn then moves on from where it was drawn last at the object's own velocity and closes on that
  // answer within a few paints, so exposures that arrive late together change the drawing as a glide.
  placeFused(id,item,t,next,f,time){
    const reach=.36,bridge=.05,settle=.12,airborne=t.label===3||t.label===13;
    let weight=0,x=0,y=0,z=0,vx=0,vz=0,east=0,north=0;
    let pace=[0,0,0],paced=0;
    for(const frame of this.fusedFrames){
      const row=Math.abs(frame.time_s-time)<.6?frame.byKey.get(id):null;
      if(row?.fused){pace=pace.map((value,k)=>value+row.velocity[k]);paced++;}
    }
    pace=paced?pace.map(value=>value/paced):t.velocity;
    // A heading the tracker put another way round at once (a figure thought to face the wrong way, a vehicle's
    // nose and tail taken for one another) is drawn so at once: the answers from before that moment are not
    // mixed into it, or the body would be turned through every angle between.
    const since=(next??t).headingSince??-Infinity;
    const count=(row,lead,w,at=since)=>{
      // Never carried farther than half a second of its own travel.
      const run=Math.max(-.5,Math.min(.5,lead)),p=row.world,v=pace;
      weight+=w;x+=w*(p[0]-run*v[0]);y+=w*(p[1]-run*v[1]);z+=w*(p[2]-run*v[2]);vx+=w*v[0];vz+=w*v[2];
      if(Number.isFinite(row.headingDeg)&&at>=since){east+=w*Math.sin(row.headingDeg*rad);north+=w*Math.cos(row.headingDeg*rad);}
    };
    for(const frame of this.fusedFrames){
      const lead=frame.time_s-time;
      if(Math.abs(lead)>=reach)continue;
      const row=frame.byKey.get(id);
      if(!row?.fused)continue;
      const u=Math.abs(lead)/reach;
      count(row,lead,(1-u*u*u)**3,frame.time_s);
    }
    const [before,after]=this.fusedSpan;
    count(t,before-time,bridge*(next?1-f:1));
    if(next)count(next,after-time,bridge*f);
    x/=weight;y/=weight;z/=weight;vx/=weight;vz/=weight;
    const last=item.fusedDrawn,dt=last?time-last.time:0;
    if(dt>0&&dt<.25){
      const keep=Math.exp(-dt/settle);
      x+=keep*(last.x+dt*vx-x);z+=keep*(last.z+dt*vz-z);
    }
    item.fusedDrawn={x,z,time};
    let alpha=t.displayAlpha??1;
    // Not in the next exposure: gone by the end of this interval.
    alpha=next?alpha+f*((next.displayAlpha??1)-alpha):f>0?alpha*(1-f):alpha;
    item.node.position.x=x;item.node.position.z=z;
    if(airborne)item.node.position.y=y;
    if(east||north)item.node.rotation.y=Math.PI-Math.atan2(east,north);
    fadeItem(item,alpha);
  }
  // Bodies drawn on the ground do not lie in one another. The tracker answers places that do not at every
  // exposure (traffic_fusion.js, `arrange`); between its answers each body is carried on by its own motion, and
  // two that were clear of one another at the exposures can meet by a hand's breadth. Each is then moved off
  // the other the shortest way, the less surely placed and the fainter one farther, by 60 cm at most: what lies
  // deeper is for the tracker to settle at its next answer. A body is moved there, and back, over a tenth of
  // a second (measured: moved at once, a vehicle's drawing bends 4 to 5 cm from one paint to the next).
  partFused(time){
    const bodies=[];
    for(const item of this.items.values()){
      const t=item.track,d=t.dimensions,alpha=item.alpha??1;
      if(!t.fused||t.siteNE||!item.node.visible||!t.groundContact||!d||alpha<.05){item.parted=null;continue;}
      const known=Number.isFinite(t.headingDeg),side=Math.min(d.length,d.width)/2,heading=Math.PI-item.node.rotation.y;
      bodies.push({item,x:item.node.position.x,z:item.node.position.z,half:known?[d.length/2,d.width/2]:[side,side],fx:known?Math.sin(heading):0,fz:known?-Math.cos(heading):-1,
        give:((t.positionSigma??0)**2+.01)/(alpha*alpha),reach:known?Math.hypot(d.length,d.width)/2:1.42*side});
    }
    const extent=(b,ux,uz)=>b.half[0]*Math.abs(ux*b.fx+uz*b.fz)+b.half[1]*Math.abs(-ux*b.fz+uz*b.fx);
    for(let sweep=0;sweep<3;sweep++){
      let moved=false;
      for(let i=0;i<bodies.length;i++)for(let j=i+1;j<bodies.length;j++){
        const a=bodies[i],b=bodies[j],dx=b.x-a.x,dz=b.z-a.z;
        if(Math.hypot(dx,dz)>a.reach+b.reach)continue;
        let depth=Infinity,nx=0,nz=0;
        for(const body of [a,b])for(const [ux,uz] of [[body.fx,body.fz],[-body.fz,body.fx]]){
          const along=dx*ux+dz*uz,shared=extent(a,ux,uz)+extent(b,ux,uz)-Math.abs(along);
          if(shared<depth){depth=shared;const sign=along<0?-1:1;nx=sign*ux;nz=sign*uz;}
        }
        const need=Math.min(.6,depth+.02);
        if(need<=0)continue;
        const share=a.give/(a.give+b.give);
        a.x-=share*need*nx;a.z-=share*need*nz;b.x+=(1-share)*need*nx;b.z+=(1-share)*need*nz;moved=true;
      }
      if(!moved)break;
    }
    for(const {item,x,z} of bodies){
      const p=item.node.position,last=item.parted,dt=last?time-last.time:0;
      const follow=dt>0&&dt<.5?1-Math.exp(-dt/.1):1,was=last&&dt<.5?last:{x:0,z:0};
      const parted={x:was.x+follow*(x-p.x-was.x),z:was.z+follow*(z-p.z-was.z),time};
      // A body that has not been moved so far starts from where it is.
      if(!last||dt>=.5){parted.x=0;parted.z=0;if(Math.hypot(x-p.x,z-p.z)>1e-4){parted.x=.3*(x-p.x);parted.z=.3*(z-p.z);}}
      item.parted=parted;p.x+=parted.x;p.z+=parted.z;
    }
  }
  sizePedestrian(item,height,footY){
    item.model.scale.setScalar(height/this.assets.get(1).size.y);
    item.node.position.y=footY;
    item.tagHeight=height;
  }
  fit(item){
    this.contactDirty=true;
    const t=item.track,a=this.assets.get(t.label);
    const d=t.dimensions,prior=vehicleShapes.get(t.label);
    if(prior){
      const size=d&&['vehicle','multiview_vehicle'].includes(t.shapeKind)&&d.width>0&&d.length>0&&d.height>0?d:prior;
      const directed=Number.isFinite(t.bodyHeadingDeg);
      const axis=[t.viewHeadingDeg,t.axisDeg,t.bodyAxisYaw].some(Number.isFinite);
      if(directed){
        // A freshly recreated mesh can first appear during an interpolated
        // or coasting exposure. Its known nose must still select the correct end.
        item.noseAt=t.bodyObservedAt??item.time-(t.age??0);
        const axisHeading=t.viewAxisDeg??t.viewHeadingDeg??t.bodyHeadingDeg;
        item.reversed=Math.cos((t.bodyHeadingDeg-axisHeading)*rad)<0;
      }
      // The class and its longitudinal axis are enough to show the body.
      // The front marker has its own, stronger directional evidence.
      const body=a&&(directed || (axis&&(t.kinematic||item.time-item.noseAt<=.55&&!t.frontDisputed)));
      item.axis.scale.set(size.width,size.height,axis||directed?size.length:size.width);
      item.axis.visible=!body;
      const sign=item.reversed?-1:1;
      item.front.position.set(0,.04,sign*(size.length/2+.65));item.front.rotation.y=item.reversed?Math.PI:0;
      item.front.visible=Boolean(this.showMotion&&directed&&!t.coasting&&t.bodySource!=='rgb_tentative');
      item.tagHeight=size.height;
      item.node.position.y=Math.max(.1,(t.bodyWorld??t.world)[1]-size.height/2);
      this.travelVector(item,t.courseDeg,t.speed);
      if(!body){if(item.model)item.model.visible=false;return;}
    }
    if(!a)return;
    if(!item.model){
      item.model=cloneRig(a.model);bindFade(item,item.model,true);item.node.add(item.model);
      a.parts?.forEach(({source,relative},i)=>
        this.meshBatches.part(item,item.model.children[0].children[i],source,relative));
    }
    fadeItem(item,item.alpha??1);
    if(prior){
      const size=item.axis.scale;
      item.model.rotation.y=item.reversed?Math.PI:0;
      item.model.scale.set(size.x/a.size.x,size.y/a.size.y,size.z/a.size.z);
      item.model.visible=true;
    }else if(t.label===1){
      const height=t.viewHeight??defaultPedestrianHeight;
      this.sizePedestrian(item,height,t.viewFootY??Math.max(.1,(t.bodyWorld??t.world)[1]-height/2));
      return;
    }
    else if((t.label===4||t.label===8)&&(t.kinematic||t.positionKind==='map_optical_landmark'))item.model.scale.setScalar(d.height/a.size.y);
    else if(t.label===15)item.model.scale.setScalar((d?.height??1.14)/a.size.y);
    else if(t.label===14)item.model.scale.setScalar((d?.height>=.3&&d.height<=.9?d.height:.64)/a.size.y);
    else if(t.label===13)item.model.scale.setScalar(2.2/Math.max(a.size.x,a.size.z));
    const height=a.size.y*item.model.scale.y;
    const airborne=t.label===3||t.label===13;
    if(!airborne&&t.label!==5)item.node.position.y=Math.max(.1,(t.bodyWorld??t.world)[1]-height/2);
    item.model.position.y=airborne?-height/2:0;
    item.tagHeight=airborne?height/2:height;
  }
  travelVector(item,course,speed){
    const arrow=item.travel,t=item.track;
    arrow.visible=this.showMotion&&(!t.age||(t.coasting&&t.age<=.28))&&t.motion==='moving'&&t.hits>=2&&Number.isFinite(course)&&speed>=.65;
    if(!arrow.visible)return;
    arrow.position.y=item.tagHeight+.12;
    arrow.scale.set(Math.min(1,speed*.65),1,speed*.5);
    arrow.rotation.y=Math.PI-course*rad-item.node.rotation.y;
  }
  trail(item,pose){
    if(![1,2,9,11,12,13].includes(item.track.label))return;
    if(item.track.age){if(item.path&&item.track.age>.35)item.path.visible=false;return;}
    const time=pose.time_s,p=item.node.position;
    if(!item.history)item.history=[];
    const previous=item.history.at(-1);
    if(previous&&(time<previous.time||time-previous.time>1.4||p.distanceTo(previous.p)>14*(time-previous.time)+1))
      item.history.length=0;
    const changed=!previous||time!==previous.time;
    if(changed)item.history.push({time,p:p.clone()});
    while(item.history.length&&time-item.history[0].time>2.6)item.history.shift();
    if(!item.path){
      const color=item.track.label===13?0x8846ae:vehicleShapes.has(item.track.label)?0x416fa4:0xb16536;
      item.path=new T.Line(new T.BufferGeometry(),new T.LineBasicMaterial({color}));this.layer.add(item.path);
      bindFade(item,item.path);
    }
    item.path.visible=item.track.motion==='moving'&&item.history.length>1;
    if(!item.path.visible)return;
    const history=item.history;
    let geometry=item.path.geometry,points=geometry.getAttribute('position');
    if(!points||points.count<history.length){
      const capacity=Math.max(16,2**Math.ceil(Math.log2(history.length)));
      geometry.dispose();geometry=item.path.geometry=new T.BufferGeometry();
      points=new T.BufferAttribute(new Float32Array(capacity*3),3).setUsage(T.DynamicDrawUsage);
      geometry.setAttribute('position',points);geometry.boundingSphere=new T.Sphere();
    }else if(item.pathSample===history.at(-1)&&geometry.drawRange.count===history.length)return;
    const bounds=geometry.boundingSphere;
    item.pathSample=history.at(-1);
    bounds.center.copy(item.pathSample.p);
    let radiusSquared=0;
    for(let i=0;i<history.length;i++){
      const {p:sample}=history[i];
      points.setXYZ(i,sample.x,sample.y,sample.z);
      radiusSquared=Math.max(radiusSquared,bounds.center.distanceToSquared(sample));
    }
    bounds.radius=Math.sqrt(radiusSquared);
    points.needsUpdate=true;geometry.setDrawRange(0,history.length);
  }
  objects(tracks,pose){
    this.contactDirty=true;
    if(pose)this.walls.observe(tracks,pose);
    const used=new Set();
    for(const t of tracks){
      if((t.age>0&&!t.coasting&&!t.remembered)||(!symbols.has(t.label)&&t.label!==5)||!t.world?.every(Number.isFinite))continue;
      // The wall mesh already represents an unregistered surface. Only a
      // registered building gets a single name on the surrounding map.
      if(t.label===5&&!t.building)continue;
      const key=t.mapKey??t.id;
      used.add(key);let item=this.items.get(key);
      if(item&&item.track.label!==t.label){this.drop(item);item=null;}
      if(!item){
        const node=new T.Group(),radius=vehicleShapes.has(t.label)?1.45:t.label===1?.55:.65;
        if(t.label===5)node.visible=this.walls.layer.visible;
        const color=t.label===13?0x8256ad:vehicleShapes.has(t.label)?0x567bc5:0xc8703b;
        const ringKey=radius+'/'+color;
        let ringSource=this.trackRings.get(ringKey);
        if(!ringSource){ringSource=halo(radius,color);this.trackRings.set(ringKey,ringSource);}
        const ring=ringSource.clone();node.add(ring);
        this.layer.add(node);item={node,ring,track:t,tagHeight:1,materials:[],copies:new Map()};this.items.set(key,item);
        bindFade(item,ring,true);
        this.meshBatches.part(item,ring,ringSource);
        if(vehicleShapes.has(t.label)){
          item.front=this.noseTemplate.clone();item.front.visible=false;
          item.axis=this.axisTemplate.clone();
          item.travel=this.travelTemplate.clone();
          bindFade(item,item.front,true);bindFade(item,item.axis,true);bindFade(item,item.travel,true);
          this.meshBatches.part(item,item.front,this.noseTemplate);
          this.meshBatches.part(item,item.axis,this.axisTemplate);
          this.meshBatches.part(item,item.travel,this.travelTemplate);
          node.add(item.axis,item.front,item.travel);
        }
        if(symbols.has(t.label))this.loadSymbol(t.label);
      }
      item.track=t;item.time=pose.time_s;
      const p=t.bodyWorld??t.world;
      item.node.position.set(p[0],[3,5,13].includes(t.label)?p[1]:.11,p[2]);
      const heading=t.viewAxisDeg??t.viewHeadingDeg??t.bodyHeadingDeg??(Number.isFinite(t.bodyAxisYaw)?180-(t.bodyAxisYaw/rad-pose.heading_deg):t.axisDeg)??(vehicleShapes.has(t.label)?null:t.courseDeg);
      item.node.rotation.y=Number.isFinite(heading)?Math.PI-heading*rad:0;
      this.fit(item);
      if(this.showMotion)this.trail(item,pose);
      fadeItem(item,t.displayAlpha??1);
    }
    for(const [id,item] of this.items)if(!used.has(id)){this.drop(item);this.items.delete(id);}
    this.draw();
  }
  drop(item){item.node.removeFromParent();
    for(const {material} of item.materials)material.dispose();
    if(item.path){item.path.removeFromParent();item.path.geometry.dispose();}
    item.model?.traverse(o=>{if(o.isSkinnedMesh)o.skeleton?.dispose();});}
  clear(){
    this.contactDirty=true;
    this.presentedTime=this.presentedFrame=this.presentedPose=this.presentedAnchor=null;
    this.vehiclePresentation.clear();
    this.follow=null;this.viewTime=undefined;this.flightBearing=null;this.cameraTouched=false;
    this.orbitPan=null;this.orbitOffset=null;this.path.visible=false;this.landingGuideVisible=false;
    this.forecast=null;this.flown.clear();this.plumb.visible=false;
    this.walls.clear();
    this.elevation.clear();
    for(const item of this.items.values())this.drop(item);this.items.clear();
    this.ego.visible=this.pad.visible=false;if(this.map)this.map.visible=false;this.draw();
  }
  draw(){
    if(this.dead||this.batching)return;
    const w=this.canvas.clientWidth,h=this.canvas.clientHeight;if(!w||!h)return;
    const resized=w!==this.width||h!==this.height;
    if(resized){this.width=w;this.height=h;this.renderer.setSize(w,h,false);}
    if(resized||this.wide!==this.projectedWide){
      const aspect=w/h,half=this.wide?50/Math.min(1,aspect):27/Math.sqrt(Math.min(1,aspect));
      this.topCamera.left=-half*aspect;this.topCamera.right=half*aspect;this.topCamera.top=half;this.topCamera.bottom=-half;
      this.orbitCamera.aspect=aspect;
      const fov=this.wide?62:46;
      this.orbitCamera.fov=2*Math.atan(Math.tan(fov*rad/2)/Math.sqrt(Math.min(1,aspect)))/rad;
      this.topCamera.updateProjectionMatrix();this.orbitCamera.updateProjectionMatrix();this.projectedWide=this.wide;
    }
    this.dressMarks();
    if(this.contactDirty){
      for(const item of this.items.values())item.ring.visible=this.showMotion||!(item.model?.visible||item.axis?.visible);
      this.contacts.update(this.items,this.assets,this.ego,this.egoSize);this.contactDirty=false;
    }
    if(this.pictureElsewhere){
      // Over the photograph: only the marks, on a see-through picture.
      const background=this.scene.background;
      // The aircraft is not in the photograph (urban_flight.js operatorPicture): it is drawn here, where it is now,
      // with its marks round it. Its model may have come since the last picture.
      this.ego.traverse(node=>node.layers.enable(MARKS));this.fillLight.layers.enable(MARKS);
      this.scene.background=null;this.camera.layers.set(MARKS);
      try{this.renderer.setClearColor(0x000000,0);this.renderer.render(this.scene,this.camera);}
      finally{this.scene.background=background;this.camera.layers.enable(0);}
    }else this.meshBatches.draw(this.items.values(),this.camera,()=>this.renderer.render(this.scene,this.camera));
    this.onDrawn?.();
    if(!this.ego.visible){this.project([],0);return;}
    const tags=[];
    const point=(key,world,priority,track,groundRange,alpha=1)=>{
      const v=world.project(this.camera);if(v.z>=-1&&v.z<=1)tags.push({key,x:(v.x+1)*w/2,y:(1-v.y)*h/2,priority,track,groundRange,alpha});
    };
    point('ego',this.ego.position.clone().add(this.layer.position).add(new T.Vector3(0,1,0)),0);
    // Names are projected when the operator asked for them; `alertKeys` names the few that are always shown.
    if(this.projectTracks||this.alertKeys?.size)for(const [id,item] of this.items){
      if(!this.projectTracks&&!this.alertKeys.has(id))continue;
      if(item.track.label===5&&!this.walls.layer.visible)continue;
      const world=item.node.position.clone().add(this.layer.position);world.y+=item.tagHeight+.42;
      const registered=item.track.building&&this.landmarks?.get(item.track.building);
      if(registered)world.copy(registered);
      const roadUser=[1,9,14].includes(item.track.label)||vehicleShapes.has(item.track.label);
      const p=item.node.position,ego=this.ego.position;
      const groundRange=this.wide&&roadUser&&!item.track.age?Math.hypot(p.x-ego.x,p.z-ego.z):null;
      point(id,world,(vehicleShapes.has(item.track.label)?1:2)+(item.track.age>.4?2:0),item.track,groundRange,item.alpha);
    }
    const c=this.controls.target.clone(),origin=c.clone().project(this.camera),n=c.add(north).project(this.camera);
    this.project(tags,Math.atan2((n.x-origin.x)*w,(n.y-origin.y)*h)/rad);
  }
  dispose(){this.dead=true;this.resize.disconnect();this.controls.dispose();this.clear();this.walls.dispose();this.elevation.dispose();
    this.contacts.dispose();this.meshBatches.dispose();this.flown.dispose();free(this.scene);
    for(const ring of this.trackRings.values())free(ring);
    free(this.noseTemplate);
    this.axisGeometry.dispose();this.axisMaterial.dispose();this.travelGeometry.dispose();this.travelMaterial.dispose();
    this.furniture?.children.forEach(mesh=>mesh.dispose());
    for(const copy of this.fadingCopies?.values()??[])copy.dispose();
    for(const a of this.assets.values())if(a)free(a.model);this.releaseMaterialPasses();this.renderer.dispose();}
}
