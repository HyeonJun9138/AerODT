// The red lamps on the roofs of the high towers, which every pilot over the city knows: two on opposite corners of each
// tower of the skyline's catalogue (city_skyline.js), one draw for a whole region and only by night. They breathe slowly,
// each at its own moment, and shrink with distance to a point that still covers a pixel.
import {LANDMARKS,siteFrame} from './skyline_mesh.js';

export const BEACON_FROM_M=110;        // lower towers go without
const VERTEX=`
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 beacon;
in float batchId;
out vec3 v_beacon;
void main(){
    vec4 position=czm_computePosition();
    vec4 clip=czm_modelViewProjectionRelativeToEye*position;
    float d=max(1.,length(position.xyz)),focal=czm_viewport.w*czm_projection[1][1]*.5;
    float size=clamp(5.*focal/d,2.6*czm_pixelRatio,15.);
    v_beacon=vec3(beacon.xy,beacon.z);
    clip.xy+=beacon.xy*size*2.*clip.w/czm_viewport.zw;
    gl_Position=clip;
}`;
const FRAGMENT=`
in vec3 v_beacon;
void main(){
    czm_materialInput mi;
    mi.s=0.;mi.st=vec2(0.);mi.str=vec3(0.);mi.normalEC=vec3(0.,0.,1.);
    mi.tangentToEyeMatrix=mat3(1.);mi.positionToEyeEC=vec3(0.);
    czm_material m=czm_getMaterial(mi);
    float r=dot(v_beacon.xy,v_beacon.xy),breath=.62+.38*sin(m.emission.x*1.7+v_beacon.z*6.2832);
    float core=1.-smoothstep(.02,.16,r),halo=exp(-4.6*r)*(1.-smoothstep(.75,1.,r));
    float a=m.alpha*breath*min(1.,core+.46*halo)*exp(-.55*m.shininess/gl_FragCoord.w);
    if(a<.012)discard;
    out_FragColor=vec4(mix(vec3(1.,.085,.045),vec3(1.,.50,.38),core),a);
}`;
const MATERIAL=`
czm_material czm_getMaterial(czm_materialInput inputMaterial){
    czm_material m=czm_getDefaultMaterial(inputMaterial);
    m.alpha=light;m.emission=vec3(seconds);m.shininess=air;
    return m;
}`;

// Two places a tower, metres along the earth's axes, and a moment of its own.
export function beaconPlaces(data,heightAt=()=>undefined){
  const places=[],reference=data.region==='ulsan'?34:43;
  for(const [id,lon,lat,h,w,d,yaw,style] of data.sites){
    if(h<BEACON_FROM_M||style==='namsan')continue;
    const known=LANDMARKS[style]?undefined:heightAt(lon,lat);
    const base=Number.isFinite(known)&&Math.abs(known-reference)<85?known:reference;
    const {point,east,north,up}=siteFrame(lon,lat,base),c=Math.cos(yaw*Math.PI/180),s=Math.sin(yaw*Math.PI/180);
    const seed=((Math.imul(id,19349663)>>>0)%4096)/4096;
    for(const side of [-1,1]){
      const a=side*(.5*w-1.2),b=side*(.5*d-1.2),x=a*c-b*s,y=a*s+b*c;
      places.push([0,1,2].map(i=>point[i]+x*east[i]+y*north[i]+(h+2.2)*up[i]).concat(seed));
    }
  }
  return places;
}
export function beaconMesh(places){
  const count=Math.min(places.length,16000),positions=new Float64Array(count*12),values=new Float32Array(count*16),indices=new Uint16Array(count*6);
  for(let i=0;i<count;i++){
    const [x,y,z,seed]=places[i];
    for(let k=0;k<4;k++){
      positions.set([x,y,z],12*i+3*k);
      values.set([k&1?1:-1,k&2?1:-1,seed,0],16*i+4*k);
    }
    indices.set([4*i,4*i+1,4*i+2,4*i+2,4*i+1,4*i+3],6*i);
  }
  return {positions,values,indices};
}
export function createBeacons(C,scene,data,heightAt){
  const places=beaconPlaces(data,heightAt);
  if(!places.length)return null;
  const mesh=beaconMesh(places),attribute=(values,componentsPerAttribute,componentDatatype)=>new C.GeometryAttribute({values,componentsPerAttribute,componentDatatype});
  const geometry=new C.Geometry({attributes:{position:attribute(mesh.positions,3,C.ComponentDatatype.DOUBLE),beacon:attribute(mesh.values,4,C.ComponentDatatype.FLOAT)},
    indices:mesh.indices,primitiveType:C.PrimitiveType.TRIANGLES,boundingSphere:C.BoundingSphere.fromVertices(mesh.positions)});
  const material=new C.Material({translucent:true,fabric:{type:'AeroTowerBeacons',uniforms:{light:0,seconds:0,air:0},source:MATERIAL}});
  try{
    const appearance=new C.Appearance({translucent:true,closed:false,material,vertexShaderSource:VERTEX,fragmentShaderSource:FRAGMENT,
      renderState:C.Appearance.getDefaultRenderState(true,false,{depthMask:false,depthTest:{enabled:true}})});
    const primitive=scene.primitives.add(new C.Primitive({geometryInstances:new C.GeometryInstance({geometry}),appearance,show:false,
      allowPicking:false,compressVertices:false,asynchronous:false}));
    return {
      count:places.length,
      draw(now,light,air=0){
        const on=light>.02;
        if(primitive.show!==on)primitive.show=on;
        material.uniforms.light=light;material.uniforms.air=air;material.uniforms.seconds=now/1000%3695.99;
      },
      destroy(){scene.primitives.remove(primitive);if(!material.isDestroyed())material.destroy();},
    };
  }catch(error){if(!material.isDestroyed())material.destroy();throw error;}
}
