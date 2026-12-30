import {skyVector} from './kp2_optics.js';

export const FACILITY_VERSION='20261229-remodel3';

// A shared shader program for the layer, including warm-up. The second
// UV set is authored in Blender (tools/visual_assets/facility_atlas.py: which
// finish, and which facility or door leaf). The other UVs and the PBR maps still work in a viewer without custom shaders.
export function facilityShader(C, scene, lift=false) {
  if (!C.CustomShader || !C.UniformType?.VEC4 || !C.Cartesian4) return undefined;
  const uniforms={u_facilitySky:{type:C.UniformType.VEC4,value:skyVector(C,scene)}};
  if(lift)uniforms.u_liftDoor={type:C.UniformType.FLOAT,value:0};
  return new C.CustomShader({
    uniforms,vertexShaderText:lift?LIFT_DOOR:undefined,
    fragmentShaderText: FACILITY_FINISH,
  });
}

// The two leaves of the lounge's lift say so in the second UV set (LIFT_LEAF
// in facility_atlas.py). Units here are model widths: .45 m of travel each.
const LIFT_DOOR = `
void vertexMain(VertexInput vsInput, inout czm_modelVertexOutput vsOutput) {
  float leaf=vsInput.attributes.texCoord_1.y;
  float side=step(3.5,leaf)-step(2.5,leaf)*(1.-step(3.5,leaf));
  vsOutput.positionMC.x+=side*(.45/9.6)*u_liftDoor;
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
  vec3 sizeM=lounge?vec3(9.6,3.6,5.2):vec3(3.6,2.8,2.6);
  vec3 q=(p+.5)*sizeM;
  vec3 pixel=max(fwidth(q),vec3(.0001));
  vec3 view=normalize(-fsInput.attributes.positionEC);
  vec3 up=normalize(czm_normal*vec3(0.,1.,0.));
  vec3 n=normalize(fsInput.attributes.normalEC);
  if(dot(n,view)<0.)n=-n;
  // The front of both lounges has 30 oak battens on a graphite panel
  // (facility_lounge.py). Measure the pixel on their common front plane.
  // Measuring each bevel separately leaves dark diagonal beats as the
  // pilot turns. Filter the normal and reflection as well as the paint.
  if(lounge && (id==4. || id==1.)){
    const float pitch=3.60/29.;
    vec3 look=(p-czm_inverseModelView[3].xyz)*sizeM;
    float frontX=q.x-(q.z-.038)*look.x/max(.001,look.z);
    float span=fwidth(frontX)/pitch;
    // A sample of a thin bevel may be shaded at the centre of a pixel
    // outside its triangle. Identify the timber by finish, not its 45 mm depth.
    bool oak=id==4. && q.z<.25;
    bool backing=id==1. && q.z>.055 && q.z<.105 && q.x>.12 && q.x<3.88;
    if((oak || backing) && look.z>0.){
      // Even an edge-on bevel covers the pixel's width on the fascia.
      float pixelM=2.*abs(fsInput.attributes.positionEC.z)/(czm_viewport.w*max(.001,abs(czm_projection[1][1])));
      span=max(span,pixelM/pitch);
      float blend=smoothstep(.16,.47,span);
      vec3 panel=normalize(czm_normal*vec3(0.,0.,-1.));
      vec3 mean=mix(vec3(.067,.089,.101),vec3(.48,.295,.147),.068/pitch);
      // The backing and recessed sides sit in contact shade. Include
      // their loss of light in the average, and the falloff under the eave.
      mean*=.69-.16*smoothstep(2.43,2.86,q.y);
      m.diffuse=mix(m.diffuse,mean,blend);
      m.occlusion=mix(m.occlusion,.87,blend);
      m.emissive*=1.-blend;
      m.normalEC=normalize(mix(m.normalEC,panel,blend));
      m.specular=mix(m.specular,vec3(.04),blend);
      m.roughness=mix(m.roughness,.58,blend);
      n=normalize(mix(n,panel,blend));
    }
  }
  vec3 ray=reflect(-view,n);
  float horizontal=dot(n,up), graze=pow(1.-clamp(dot(n,view),0.,1.),4.);
  float day=u_facilitySky.x, rain=u_facilitySky.y, snow=u_facilitySky.z;
  float lamps=1.-smoothstep(.10,.72,day);
  float cloud=min(1.,rain+snow);
  vec3 sky=vpReflection(ray,up,day,cloud);
  vec3 amber=vec3(1.,.71,.43);
  float nearView=1.-smoothstep(28.,105.,length(fsInput.attributes.positionEC));
  // 9 is cloth and leaves: matt, and shaded with the rest below.
  if(id==8.){
    m.emissive=m.diffuse*(.92+.61*lamps);
    return;
  }
  if(id==7.){
    m.emissive=m.diffuse*(.62+1.55*lamps+.22*cloud);
    return;
  }
  if(id==6.){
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
  // Under the lounge's ceiling (2.87 m) and within its walls' inner faces.
  vec3 room=lounge?vec3(.481,.298,.467):vec3(.488,.396,.486);
  bool inside=!cabinet && p.y<room.y && abs(p.x)<room.x && abs(p.z)<room.z;
  float exposed=inside?0.:1.;
  float top=exposed*smoothstep(.64,.94,horizontal);
  float wet=rain*exposed*(.25+.75*top);
  vec3 base=m.diffuse;
  if(id==5. && !cabinet && !lounge && p.y>.32 && horizontal>.8){
    // The pavilion's cool standing-seam roof. The lounge's is modelled.
    float pan=(q.x-2.72)/1.22;
    float rib=vpJoint(pan,.014,pixel.x/1.22);
    float fold=vpJoint(pan-.028,.011,pixel.x/1.22);
    float shade=.96+.085*vpGrain(vec2(floor(pan),1.))-.29*rib+.12*fold;
    base=vec3(.37,.422,.445)*shade+base*.48;
    m.roughness=.49;
  }
  if(id==4. && !lounge){
    // The pavilion's slats cut across different parts of the grain.
    base*=vec3(.87,.96,1.)*(.87+.20*vpGrain(vec2(floor(q.x/.62),3.)));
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
    fill+=mix(amber,vec3(1.,.86,.68),lamps)*(.36+.50*lamps+.096*cloud)*(.44+.48*pool);
  }
  m.diffuse*=1.-lamps*(inside?.76:.62);
  m.specular*=1.-.47*lamps;
  // Soft bounce under the fascia and a brushed reflection on metal even
  // on the shadow side, where the scene's directional light contributes 0.
  m.emissive+=base*fill+sky*((id==2.?.15:.017)+.115*wet)*(.32+.68*graze);
}
`;
