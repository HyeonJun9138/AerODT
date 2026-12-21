import {skyVector} from './kp2_optics.js';

export const FACILITY_VERSION='20261219-lift';

// Normalized GLBs stay inside the existing layout envelope. No facilities or
// clearances are created here; the server owns their locations and dimensions.
export function facilityGraphic(C,kind,size,fade=1,far=3000){
 if(!Array.isArray(size)||size.length!==3||!size.every(n=>Number.isFinite(n)&&n>0))return null;
 return {uri:`/visual-assets/procedural/vertiport_facilities/${kind==='charger'?'charging_station':'boarding_pavilion'}.glb?v=${FACILITY_VERSION}`,
  nodeTransformations:{Facility:{scale:new C.Cartesian3(size[0],size[2],size[1])}},
  minimumPixelSize:0,runAnimations:false,shadows:C.ShadowMode?.ENABLED,
  // A cabinet on a deck needs no reflection of its surroundings: the dynamic
  // environment map Cesium would render for it compiles a convolution program
  // that measured 0.9 s the first time such a model came into view.
  environmentMapOptions:{enabled:false},
  color:C.Color.fromCssColorString('#ffffff').withAlpha(fade),
  distanceDisplayCondition:new C.DistanceDisplayCondition(0,far)};
}

// A shared shader program for the layer, including warm-up. The second
// UV set is authored by build_vertiport_facilities.py. The other UVs and
// the PBR maps still work in a viewer without custom shaders.
export function facilityShader(C, scene, lift=false) {
  if (!C.CustomShader || !C.UniformType?.VEC4 || !C.Cartesian4) return undefined;
  const uniforms={u_facilitySky:{type:C.UniformType.VEC4,value:skyVector(C,scene)}};
  if(lift)uniforms.u_liftDoor={type:C.UniformType.FLOAT,value:0};
  return new C.CustomShader({
    uniforms,vertexShaderText:lift?LIFT_DOOR:undefined,
    fragmentShaderText: FACILITY_FINISH,
  });
}

// The original UVs repeat identically on the two leaves. Only their
// integer offsets differ (build_gate_lounge.py). Units here are model widths.
const LIFT_DOOR = `
void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
  float u=vsInput.attributes.texCoord_0.x;
  float side=step(1.5,u)-step(u,-.5);
  vsOutput.positionMC.x+=side*(.53/9.6)*u_liftDoor;
}`;

const FACILITY_FINISH = `
float vpGrain(vec2 p) {
  vec3 h=fract(p.xyx*vec3(.1031,.1030,.0973));
  h+=dot(h,h.yzx+33.33);
  return fract((h.x+h.y)*h.z);
}
// Ground, horizon and skylight in linear colour. No per-stand cube maps.
vec3 vpReflection(vec3 ray,vec3 up,float day,float cloud) {
  float lift=dot(ray,up);
  vec3 top=mix(vec3(.15,.31,.54),vec3(.34,.39,.43),cloud);
  vec3 sky=mix(vec3(.63,.74,.80),top,smoothstep(.0,.68,lift));
  return mix(vec3(.082,.103,.116),sky,smoothstep(-.08,.12,lift))*(.036+.94*day);
}
float vpJoint(float uv,float width,float pixel) {
  float d=abs(fract(uv+.5)-.5);
  return (1.-smoothstep(width,width+pixel,d))*(1.-smoothstep(.012,.09,pixel));
}
void fragmentMain(FragmentInput fsInput,inout czm_modelMaterial m) {
  vec2 tag=fsInput.attributes.texCoord_1;
  float id=floor(tag.x+.5);
  bool cabinet=tag.y<.5, lounge=tag.y>1.5;
  vec3 p=fsInput.attributes.positionMC;
  vec3 view=normalize(-fsInput.attributes.positionEC);
  vec3 up=normalize(czm_normal*vec3(0.,1.,0.));
  vec3 n=normalize(fsInput.attributes.normalEC);
  if(dot(n,view)<0.)n=-n;
  vec3 ray=reflect(-view,n);
  float horizontal=dot(n,up), graze=pow(1.-clamp(dot(n,view),0.,1.),4.);
  float day=u_facilitySky.x, rain=u_facilitySky.y, snow=u_facilitySky.z;
  float lamps=1.-smoothstep(.10,.72,day);
  float cloud=min(1.,rain+snow);
  vec3 sky=vpReflection(ray,up,day,cloud);
  vec3 amber=vec3(1.,.71,.43);
  vec3 sizeM=lounge?vec3(9.6,3.6,5.2):vec3(3.6,2.8,2.6);
  vec3 q=(p+.5)*sizeM;
  vec3 pixel=max(fwidth(q),vec3(.0001));
  float nearView=1.-smoothstep(28.,105.,length(fsInput.attributes.positionEC));
  if(id>7.5){
    m.emissive=m.diffuse*(.92+.61*lamps);
    return;
  }
  if(id>6.5){
    m.emissive=(cabinet?vec3(.27,.92,.88):amber)*(.55+1.48*lamps+.22*cloud);
    return;
  }
  if(id>5.5){
    // Low-iron panes with a continuous safety band and rain in pane
    // coordinates. The marks stay in place as the camera turns.
    float strip=vpJoint((q.y-1.09)*.25,.008,pixel.y*.25);
    float along=abs(p.x)>.477?q.z:q.x;
    vec2 grid=vec2(along*32.,q.y*21.);
    float beads=0.;
    if(rain*nearView>.001){
      vec2 cell=floor(grid);
      float seed=vpGrain(cell);
      vec2 d=fract(grid)-.16-.68*vec2(seed,fract(seed*63.));
      beads=(1.-smoothstep(.05,.17,length(d*vec2(1.,.78))))*step(.69,seed)
        *rain*nearView*(1.-smoothstep(.004,.018,pixel.y));
    }
    float silver=.19+.67*graze+.11*rain;
    m.diffuse*=.19;
    m.emissive=sky*(.36+silver)+vec3(.009,.024,.028)*(.32+day)+
      vec3(.75,.86,.87)*(.42*strip+.52*beads)*(.18+.82*day);
    m.alpha=clamp(m.alpha+.084+.50*graze+.29*strip+.07*rain+.20*beads,.15,.87);
    m.roughness=mix(.135,.065,rain);
    return;
  }
  // Sheltered surfaces take the ceiling wash, never roof precipitation.
  float roof=lounge?.363:.396;
  bool inside=!cabinet && p.y<roof && abs(p.x)<.488 && abs(p.z)<.486;
  float exposed=inside?0.:1.;
  float top=exposed*smoothstep(.64,.94,horizontal);
  float wet=rain*exposed*(.25+.75*top);
  vec3 base=m.diffuse;
  if(id==5. && !cabinet && p.y>.32 && horizontal>.8){
    // Cool standing-seam roof. The seams follow the actual 1.22 m ribs.
    // The two inset ventilation grilles are behind the lift overrun.
    float pan=(q.x-2.72)/1.22;
    float rib=vpJoint(pan,.014,pixel.x/1.22);
    float fold=vpJoint(pan-.028,.011,pixel.x/1.22);
    float shade=.96+.085*vpGrain(vec2(floor(pan),1.))-.29*rib+.12*fold;
    base=vec3(.37,.422,.445)*shade+base*.48;
    if(lounge){
      vec2 vent=abs(q.xz-vec2(1.24,3.98));
      float frame=1.-smoothstep(-.006,.007+max(pixel.x,pixel.z),max(vent.x-.85,vent.y-.68));
      float slot=vpJoint(q.z/.117,.15,pixel.z/.117);
      float blades=step(.05,vent.x)*step(vent.x,.79)*step(vent.y,.61);
      base=mix(base,vec3(.12,.156,.17)*(.51+slot)*blades+vec3(.037),frame);
    }
    m.roughness=.49;
  }
  if(id==4.){
    // The slats cut across different parts of the grain. Match each slat
    // to the wall rather than resampling a pattern in screen coordinates.
    float board=lounge && q.z<.10?floor((q.x-.27)/.196):floor(q.x/.62);
    base*=vec3(.87,.96,1.)*(.87+.20*vpGrain(vec2(board,3.)));
    if(lounge && q.y<.92 && (q.z>4.24 || q.x>8.68)){
      // Woven seat inserts on the timber shell. Both runs use the same
      // pitch and first seat as LOUNGE_SEATS_M in the authored model.
      bool backRow=q.z>4.24;
      float along=backRow?q.x-2.90:q.z-1.20;
      float offset=abs(fract(along/.62+.5)-.5)*.62;
      float across=q.y>.50 ? abs(q.y-.707) : abs(backRow?q.z-4.55:q.x-8.95);
      float limitM=q.y>.50?.161:.221;
      float border=length(max(vec2(offset-.210,across-limitM+.043),vec2(0.)));
      float pad=1.-smoothstep(.037,.046+max(pixel.x,pixel.z),border);
      float stitch=1.-smoothstep(.001,.004+pixel.y,abs(border-.03));
      float weave=vpGrain(floor(vec2(along,across)*375.))-.5;
      vec3 fabric=vec3(.062,.163,.199)*(.93+.4*stitch+.22*weave*(1.-smoothstep(.001,.006,pixel.y)));
      base=mix(base,fabric,pad);
      m.roughness=mix(m.roughness,.87,pad);
    }
  }
  if(cabinet && id==3. && horizontal>.85){
    vec2 gap=max(abs(p.xz-vec2(-.1,.05))-.295,vec2(0.));
    base*=1.-.5*exp2(-length(gap)*28.);
  }
  if(id==3. && inside && horizontal>.85 && nearView>0.){
    vec2 tile=q.xz/.8;
    vec2 px=pixel.xz/.8;
    float joint=max(vpJoint(tile.x,.003,px.x),vpJoint(tile.y,.003,px.y));
    base*=1.+nearView*(.078*(vpGrain(floor(tile))-.5)-.37*joint);
  }
  float edge=1.-.27*(1.-smoothstep(-.5,-.37,p.y));
  base*=edge*(1.-.27*wet);
  if(snow*top>.001){
    float cap=clamp(snow*top*(.87+.06*vpGrain(floor(q.xz*65.))*nearView),0.,1.);
    base=mix(base,vec3(.83,.87,.92),cap);
    m.roughness=mix(m.roughness,.91,cap);
  }
  m.diffuse=base;
  m.roughness=mix(m.roughness,.18,wet);
  vec3 fill=mix(vec3(.35,.36,.36),vec3(.59,.67,.76),.5+.5*horizontal)*(.065+.84*day);
  if(inside){
    float delta=min(abs(q.z-1.76),abs(q.z-3.98));
    float pool=lounge?exp2(-delta*delta*1.2):.6;
    fill+=amber*(.13+.35*lamps+.096*cloud)*(.39+.53*pool);
    // Contact shade under the benches and at the edges of the room.
    if(id==3. && horizontal>.85){
      float wall=max(abs(p.x),abs(p.z));
      float underSeat=lounge?max(smoothstep(.29,.41,p.z)*smoothstep(-.28,-.18,p.x),
        smoothstep(.36,.425,p.x)*(1.-smoothstep(.12,.23,p.z))):0.;
      fill*=1.-.46*max(underSeat,smoothstep(.39,.49,wall));
    }
  }
  m.diffuse*=1.-lamps*(inside?.76:.62);
  m.specular*=1.-.47*lamps;
  // Soft bounce under the fascia and a brushed reflection on metal even
  // on the shadow side, where the scene's directional light contributes 0.
  m.emissive+=base*fill+sky*((id==2.?.15:.017)+.115*wet)*(.32+.68*graze);
}
`;
