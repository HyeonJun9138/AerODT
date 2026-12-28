// A bounded continuation of the VWorld city. No individual building
// requests or entities. Illumination and the hand-off follow the real
// camera, not the lower-frequency map streaming tick.
import {BUILDING_DISTANCES,COVERAGE_GLSL} from './building_streaming.js';
import {groundHazeReach} from './scene_look.js';
import {claimMapCredit,regionAt} from './night_roads.js';
import {LANDMARKS,towerFrame,skylineMesh,validCatalog} from './skyline_mesh.js';
import {DistrictSilhouettes} from './district_silhouettes.js';
import {SKY_VERTEX,SKY_FRAGMENT,SKY_MATERIAL} from './skyline_shader.js';
import {residentHeight} from './resident_terrain.js';
import {heldBack} from './parallel_shader_compile.js';

const rad=180/Math.PI;
const anchors=Object.fromEntries(Object.keys(LANDMARKS).map(k=>[k,towerFrame(k).point]));
function distance(p,q){return Math.hypot(p[0]-q.x,p[1]-q.y,p[2]-q.z);}
function ramp(lo,hi,v){
  const x=Math.min(1,Math.max(0,(v-lo)/(hi-lo)));
  return x*x*(3-2*x);
}
export function skylineReach(parameters,distanceSetting,height){
  const limit=BUILDING_DISTANCES[distanceSetting]??36000;
  return Math.min(limit,groundHazeReach(parameters?.haze?.visibility,height,.923));
}
export function handover(key,d,limit,ready){
  if(!ready||!(limit>0)||!Number.isFinite(d))return 0;
  const enter=key==='namsan'?ramp(2260,3460,d):ramp(2710,4190,d);
  return enter*(1-ramp(limit*.81,limit,d));
}
async function loadCatalog(region,signal){
  const res=await fetch('/visual-assets/environment/street_lights/'+region+'_skyline.json',{signal});
  if(!res.ok)throw Error('Skyline data unavailable');
  return res.json();
}
function skylineGeometry(C,mesh){
  const attr=(values,componentsPerAttribute,componentDatatype=C.ComponentDatatype.FLOAT)=>
    new C.GeometryAttribute({values,componentsPerAttribute,componentDatatype});
  return new C.Geometry({attributes:{
    position:attr(mesh.positions,3,C.ComponentDatatype.DOUBLE),towerProfile:attr(mesh.details,4),towerSide:attr(mesh.face,2)},
    indices:mesh.indices,primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(mesh.positions)});
}
function skylineAppearance(C){
  const uniforms={skyBlend:new C.Cartesian4(),skyClip:new C.Cartesian4(),skyStyle:new C.Cartesian3()};
  const material=new C.Material({translucent:false,fabric:{type:'AeroCitySkyline',uniforms,source:COVERAGE_GLSL+SKY_MATERIAL}});
  return new C.Appearance({translucent:false,closed:true,material,
    vertexShaderSource:SKY_VERTEX,fragmentShaderSource:SKY_FRAGMENT,
    renderState:C.Appearance.getDefaultRenderState(false,true,{depthMask:true,depthTest:{enabled:true}})});
}
// The skyline's program on one small face, for the warm-up behind the loading screen (shader_warmup.js).
export function skylineSample(C){
  return {name:'skyline',allowPicking:false,attributes:()=>undefined,appearance:()=>skylineAppearance(C),
    geometry:({edge})=>skylineGeometry(C,{positions:new Float64Array([0,0,0,edge,0,0,0,edge,0]),
      details:new Float32Array(12),face:new Float32Array(6),indices:new Uint16Array([0,1,2])})};
}
function drawCity(C,viewer,data){
  const scene=viewer.scene;
  const sample=new C.Cartographic();
  // Only read already visible terrain. No DEM queries are made for the
  // skyline and no height is ever written back to the simulation.
  const mesh=skylineMesh(data,(lon,lat)=>{
    C.Cartographic.fromDegrees(lon,lat,0,sample);
    return residentHeight(C,scene.globe,sample);
  });
  const geometry=skylineGeometry(C,mesh),appearance=skylineAppearance(C),{material}=appearance;
  try{
    const primitive=scene.primitives.add(new C.Primitive({geometryInstances:new C.GeometryInstance({geometry}),appearance,
      allowPicking:false,shadows:C.ShadowMode.DISABLED,compressVertices:false,asynchronous:false}));
    const triangles=mesh.indices.length/3;
    return {
      triangles,
      // Its geometry is there and it is being drawn: the photographed towers fade out as this comes in.
      get ready(){return primitive.ready&&!heldBack(C,scene,primitive);},
      show(value){primitive.show=value;},
      draw({eye,center,range,namsan,lotte,reach,level,share,parameters}){
        const {skyClip,skyBlend,skyStyle}=material.uniforms;
        skyClip.x=center.x-eye.x;skyClip.y=center.y-eye.y;skyClip.z=center.z-eye.z;skyClip.w=range;
        skyBlend.x=namsan;skyBlend.y=lotte;skyBlend.z=reach;skyBlend.w=level;
        skyStyle.x=parameters.light.direct;skyStyle.y=share;
        skyStyle.z=1-ramp(5,30,parameters.sun.elevation);
      },
      destroy(){
        scene.primitives.remove(primitive);
        if(!material.isDestroyed())material.destroy();
      },
    };
  }catch(error){
    if(!material.isDestroyed())material.destroy();
    throw error;
  }
}

export class CitySkyline{
  constructor(C,viewer,{load=loadCatalog,create=(data)=>drawCity(C,viewer,data)}={}){
    this.C=C;this.viewer=viewer;this.load=load;this.create=create;this.frame={};
  }
  request(region){
    const controller=this.pending=new AbortController();
    this.region=region;
    this.load(region,controller.signal).then(data=>{
      if(this.pending!==controller)return;
      if(!validCatalog(data,region))throw Error('Invalid city skyline catalogue');
      this.pending=null;this.data=data;
      this.viewer.scene.requestRender();
    }).catch(()=>{
      if(this.pending===controller){this.pending=null;this.failed=region;}
    });
  }
  clear(){
    this.pending?.abort();this.pending=null;this.data=null;
    this.focus?.setSkyline(0,0);this.focus=null;
    if(this.districts)this.viewer.scene.primitives.remove(this.districts);
    this.districts=null;
    this.mesh?.destroy();this.mesh=null;
    this.releaseCredit?.();this.releaseCredit=null;
    this.region=null;this.started=null;this.failed=null;this.suspended=false;
  }
  update(now,enabled,focus,parameters,ports){
    if(this.closed)return;
    const camera=this.viewer.camera,p=camera?.positionCartographic,eye=camera?.positionWC;
    const ok=enabled&&parameters?.look?.style==='realistic'&&focus?.solid&&!focus.hybridValues&&
      p?.height<24000&&eye&&focus.shownRange>0&&focus.ground?.origin;
    const reach=ok?skylineReach(parameters,focus.distance,p.height):0;
    const region=ok?regionAt(p.longitude*rad,p.latitude*rad):null;
    if(this.region&&(this.region!==region||this.focus!==focus))this.clear();
    if(!region||this.failed===region)return;
    // Weather can be changed repeatedly without leaving the city. Do not
    // create a skyline in low visibility. If we already have one, keep
    // that single GPU mesh hidden until the sky clears.
    if(reach<=2600){
      if(this.mesh&&!this.suspended){
        this.mesh.show(false);this.suspended=true;this.started=null;
        if(this.districts)this.districts.show=false;
        this.releaseCredit?.();this.releaseCredit=null;
        this.frame.namsan=this.frame.lotte=this.frame.reach=0;
        focus.setSkyline(0,0);
      }
      return;
    }
    if(this.suspended){
      this.suspended=false;this.mesh.show(true);
    }
    if(!this.region){
      this.focus=focus;
      this.request(region);
    }
    if(this.data){
      // Build only after the page's first map. A failed auxiliary asset
      // leaves every building (including both landmark photos) untouched.
      try{
        this.mesh=this.create(this.data);this.count=this.data.sites.length;
      }catch{this.failed=region;}
      this.data=null;
    }
    if(!this.mesh)return;
    const ready=this.mesh.ready;
    if(!ready)this.started=null;
    else if(this.started==null){
      this.started=now;
      this.releaseCredit??=claimMapCredit(this.C,this.viewer.scene);
    }
    const visible=ready?ramp(0,540,now-this.started)*(1-ramp(13000,24000,p.height)):0;
    if(!ready||now-this.started<550)this.viewer.scene.requestRender();
    const main=region==='capital'&&visible>0,frame=this.frame;
    frame.namsan=main?visible*handover('namsan',distance(anchors.namsan,eye),reach,true):0;
    frame.lotte=main?visible*handover('lotte',distance(anchors.lotte,eye),reach,true):0;
    frame.eye=eye;frame.center=focus.ground.origin;frame.range=focus.shownRange;
    frame.reach=reach;frame.level=focus.cityNight;frame.share=visible;frame.parameters=parameters;
    this.mesh.draw(frame);
    if(ready&&this.C.DrawCommand&&this.viewer.scene.context?.instancedArrays&&focus.tileset?.tileVisible){
      this.districts??=this.viewer.scene.primitives.add(
        new DistrictSilhouettes(this.C,this.viewer,region,focus.tileset,COVERAGE_GLSL));
      this.districts.show=reach>2800;
      if(this.districts.show)this.districts.sync(now,frame,ports);
    }
    focus.setSkyline(frame.namsan,frame.lotte);
  }
  stats(){
    const f=this.frame;
    return {region:this.region,failed:this.failed??null,count:this.mesh?this.count:0,ready:!!this.mesh?.ready&&!this.suspended,
      districts:this.districts?.batch?this.districts.mask.cells.length:0,covered:this.districts?.mask?.covered??0,
      triangles:this.mesh?.triangles??0,reach:this.mesh?f.reach:0,namsan:this.mesh?f.namsan:0,lotte:this.mesh?f.lotte:0};
  }
  destroy(){if(!this.closed){this.closed=true;this.clear();}}
}
