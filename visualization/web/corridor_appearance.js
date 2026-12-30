// How the bodies of the route network are drawn, corridors (corridor_tubes.js), climbs and approaches (terminal_tubes.js)
// alike: see-through, light on top and deeper below, and without a line anywhere. A line along an edge or around a body reads
// before the picture does; the volume of a body is told by its shades alone, and where it turns away from the eye it thins
// out into what is behind it.
//
// Only the side that faces the eye is drawn, once: a body is one layer over the picture, and from inside it is not there.
//
// It is thinned out along its own length so the far end of a long corridor is gone before the near end is. A corridor is one
// mesh, so a single strength for the whole of it either hides the part beside the camera or keeps a bar across the horizon;
// the distance has to be read where each pixel is.
//
// The colour still comes from each body's own attribute, so hover, selection and the building warnings recolour it. Where
// the engine cannot give this shader what it needs, a plain fill is returned.
const MATERIAL_TYPE='AeroDTCorridorReach';
const VERTEX_SOURCE=`in vec3 position3DHigh;
in vec3 position3DLow;
in vec3 normal;
in vec4 color;
in float lean;
in float strength;
in float batchId;
out vec4 v_color;
out vec3 v_ray;
out vec3 v_normal;
out float v_lean;
void main(){
  vec4 p=czm_computePosition();
  v_ray=p.xyz;v_normal=normal;v_lean=lean;
  v_color=vec4(color.rgb,color.a*strength);
  gl_Position=czm_modelViewProjectionRelativeToEye*p;
}`;
// Metres from the eye: nothing of a body nearer than the first, all of it beyond the second. Beside one, or a few metres over
// it, its tint would lie over everything on the ground.
export const TUBE_CLEAR=[60,420];
// What is left of the colour on the side that faces down, and of the strength where a side is about to turn away.
export const TUBE_SHADE=.62,TUBE_THIN=.55;
// The material exists to carry three numbers to the shader below; it has no look of its own.
const MATERIAL_SOURCE=`czm_material czm_getMaterial(czm_materialInput materialInput){
  czm_material material=czm_getDefaultMaterial(materialInput);
  material.alpha=reach;
  material.shininess=begin;
  material.specular=dress;
  return material;
}`;
const FRAGMENT_SOURCE=`in vec4 v_color;
in vec3 v_ray;
in vec3 v_normal;
in float v_lean;
void main(){
  czm_materialInput none;
  none.s=0.0;none.st=vec2(0.0);none.str=vec3(0.0);none.normalEC=vec3(0.0,0.0,1.0);
  none.tangentToEyeMatrix=mat3(1.0);none.positionToEyeEC=vec3(0.0);
  czm_material carried=czm_getMaterial(none);
  // gl_FragCoord.w is one over how far in front of the eye this pixel is.
  float away=1.0/gl_FragCoord.w;
  float alpha=v_color.a*(1.0-smoothstep(carried.alpha*carried.shininess,carried.alpha,away))*carried.specular;
  vec3 tone=v_color.rgb;
  if(czm_sceneMode==czm_sceneMode3D){
    vec3 n=normalize(v_normal);
    float metres=length(v_ray),facing=clamp(dot(n,-v_ray)/max(1.0,metres),0.0,1.0);
    float up=(dot(n,normalize(czm_viewerPositionWC))<0.0?-1.0:1.0)*sqrt(max(0.0,1.0-v_lean*v_lean));
    // Light on top, its own colour on the way down, deeper below, and most to be seen of it at the sides: where a tube
    // bends over and shows its underside, that is no other than the rest.
    tone=up>0.62?mix(tone,mix(tone,vec3(1.0),0.40),smoothstep(0.62,1.0,up)):mix(tone*${TUBE_SHADE.toFixed(2)},tone,smoothstep(-0.25,0.62,up));
    alpha*=mix(1.5,up<0.0?0.95:0.80,smoothstep(0.0,1.0,abs(up)))*mix(${TUBE_THIN.toFixed(2)},1.0,smoothstep(0.0,0.22,facing))*smoothstep(0.0,0.08,facing);
    alpha*=smoothstep(${TUBE_CLEAR[0].toFixed(1)},${TUBE_CLEAR[1].toFixed(1)},metres);
  }
  if(alpha<0.004)discard;
  out_FragColor=czm_gammaCorrect(vec4(tone,min(1.0,alpha)));
}`;
// Seen whole from above a corridor fades over its last sixth, as the rest of the network
// does; seen along the ground it starts fading half way out.
export const CORRIDOR_FADE_BEGINS=[.5,.85];
export const corridorFadeBegin=share=>CORRIDOR_FADE_BEGINS[0]+(CORRIDOR_FADE_BEGINS[1]-CORRIDOR_FADE_BEGINS[0])*Math.max(0,Math.min(1,share));

// Where translucent things lie in one picture with the ground (a phone), the water painted into that picture afterwards would
// cover what flies over a river. As the twigs of a tree do, these take their cover off the opacity of the ground, and the
// painter leaves them there (atmosphere_pass.js). Before the sky, which has none, they add to it.
export const overGround=C=>C.BlendingState?.ALPHA_BLEND&&C.BlendFunction?{...C.BlendingState.ALPHA_BLEND,
  functionSourceAlpha:C.BlendFunction.ONE_MINUS_DESTINATION_ALPHA,functionDestinationAlpha:C.BlendFunction.ONE_MINUS_SOURCE_ALPHA}:C.BlendingState?.ALPHA_BLEND;

// Whether this engine can draw the bodies of the network. The geometry has to carry what the shader above reads, so whoever
// builds them asks first.
export function tubesReady(C){
  return typeof C?._shadersPerInstanceFlatColorAppearanceVS==='string'&&Boolean(C.Appearance?.getDefaultRenderState)&&Boolean(C.Material);
}
export function corridorAppearance(C,{reach=260000,begin=CORRIDOR_FADE_BEGINS[1],dress=1}={}){
  const plain=()=>new C.PerInstanceColorAppearance({flat:true,translucent:true,closed:false});
  if(!tubesReady(C))return plain();
  try{
    const material=new C.Material({translucent:true,fabric:{type:MATERIAL_TYPE,uniforms:{reach,begin,dress},source:MATERIAL_SOURCE}});
    // Not told to the engine as closed: it would draw the sides that face away as well.
    const renderState={...C.Appearance.getDefaultRenderState(true,false,undefined),cull:{enabled:true,face:C.CullFace?.BACK}};
    const appearance=new C.Appearance({translucent:true,closed:false,material,vertexShaderSource:VERTEX_SOURCE,
      fragmentShaderSource:FRAGMENT_SOURCE,renderState});
    // The engine puts its own way of blending into the state of whatever is translucent.
    const state=appearance.getRenderState,blending=overGround(C);
    if(state&&blending)appearance.getRenderState=function(){return {...state.call(this),blending};};
    return appearance;
  }catch{return plain();}
}
// Write a new reach into an appearance made above; one made plain has nowhere to put it. `dress` is what is left of the
// corridors where the network turns into light (route_light.js).
export function setCorridorReach(appearance,reach,begin,dress=1){
  const uniforms=appearance?.material?.uniforms;
  if(!uniforms||!Number.isFinite(reach)||!('reach' in uniforms))return false;
  if(Math.abs(uniforms.reach-reach)<=reach*.01&&Math.abs(uniforms.begin-begin)<=.005&&uniforms.dress===dress)return false;
  uniforms.reach=reach;uniforms.begin=begin;uniforms.dress=dress;
  return true;
}
