// How a cruise corridor is drawn: the flat, see-through fill it always was, thinned out
// along its own length so the far end of a long corridor is gone before the near end is.
// A corridor is one mesh, so a single strength for the whole of it either hides the part
// beside the camera or keeps a bar across the horizon; the distance has to be read where
// each pixel is.
//
// The colour still comes from each corridor's own attribute, so hover, selection and the
// building warnings recolour it exactly as before. Where the engine cannot give this
// shader what it needs, the plain fill is returned and nothing else changes.
//
// A corridor is also given its edges here. One even tint from side to side is a sheet of
// coloured film laid over the city; a lane has sides. So the fill is thinnest down the
// middle and a fine line runs along each edge, a pixel or two wide however far away the
// corridor is, which is what lets the fill itself be much lighter than it was.
const MATERIAL_TYPE='AeroDTCorridorReach';
// The engine's flat per-instance colour shader with one more number carried through:
// how far across the corridor this vertex is, -1 on one edge to 1 on the other. Where two
// corridors part, the one ends half way to the other's middle, short of its own edge, and
// no edge is drawn.
const VERTEX_SOURCE=`in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 color;
in float batchId;
in float edge;
in vec2 guide;
out vec2 v_guide;
out vec4 v_color;
out float v_edge;
out vec3 v_ray;
void main(){
  vec4 p=czm_computePosition();
  v_ray=p.xyz;
  v_color=color;
  v_edge=edge;
  v_guide=guide;
  gl_Position=czm_modelViewProjectionRelativeToEye*p;
}`;
// How much of the corridor's own strength the fill keeps down the middle and beside the
// edge, and how many times that strength the edge line is drawn at.
export const CORRIDOR_FILL=[.44,.92],CORRIDOR_EDGE_GAIN=4.2;
// Metres between the eye and the corridor's own height: nothing of the fill below the first, all of it above the second.
export const CORRIDOR_CLEAR=[60,420];
// The material exists to carry three numbers to the shader below; it has no look of its own.
const MATERIAL_SOURCE=`czm_material czm_getMaterial(czm_materialInput materialInput){
  czm_material material=czm_getDefaultMaterial(materialInput);
  material.alpha=reach;
  material.shininess=begin;
  material.specular=dress;
  return material;
}`;
const FRAGMENT_SOURCE=`in vec4 v_color;
in float v_edge;
in vec2 v_guide;
in vec3 v_ray;
void main(){
  czm_materialInput none;
  none.s=0.0;none.st=vec2(0.0);none.str=vec3(0.0);none.normalEC=vec3(0.0,0.0,1.0);
  none.tangentToEyeMatrix=mat3(1.0);none.positionToEyeEC=vec3(0.0);
  czm_material carried=czm_getMaterial(none);
  // gl_FragCoord.w is one over how far in front of the eye this pixel is.
  float away=1.0/gl_FragCoord.w;
  float keep=1.0-smoothstep(carried.alpha*carried.shininess,carried.alpha,away);
  // 0 down the middle, 1 at either edge; a pixel of it is what the edge line is measured in.
  float across=abs(v_edge);
  float pixel=max(fwidth(v_edge),0.00001);
  // fwidth covers the antialias band. Use the Euclidean length for
  // zoom transitions so rotating the map never changes a line's weight.
  float halfWidth=1.0/max(length(vec2(dFdx(v_edge),dFdy(v_edge))),0.00001);
  vec2 onward=vec2(dFdx(v_guide.x),dFdy(v_guide.x)),outward=vec2(dFdx(v_edge),dFdy(v_edge));
  float along=max(length(onward),0.00001);
  float terminal=step(0.5,abs(v_guide.y));
  float space=smoothstep(3.15,5.5,halfWidth);
  float line=1.0-smoothstep(pixel*0.9,pixel*2.1,1.0-across);
  float body=v_color.a*mix(${CORRIDOR_FILL[0].toFixed(2)},${CORRIDOR_FILL[1].toFixed(2)},across*across);
  // Flown along, with the eye a few metres over it, a sheet of tint this wide lies over everything on the ground. There
  // only its edges and marks are left; the tint comes back as the eye rises above the corridor, or sinks below it.
  if(czm_sceneMode==czm_sceneMode3D){
    float over=abs(dot(v_ray,normalize(czm_viewerPositionWC))),skim=over/max(1.0,length(v_ray));
    body*=smoothstep(${CORRIDOR_CLEAR[0].toFixed(1)},${CORRIDOR_CLEAR[1].toFixed(1)},over)*mix(smoothstep(0.015,0.070,skim),1.0,smoothstep(500.0,1200.0,over));
  }
  float rail=min(1.0,v_color.a*${CORRIDOR_EDGE_GAIN.toFixed(1)});
  // Colour at the lip, a narrow dark bevel inside it, then transparent glass.
  float bevel=1.0-smoothstep(1.55,3.6,(1.0-across)*halfWidth);
  vec3 ink=vec3(0.018,0.082,0.135);
  vec3 tint=clamp(v_color.rgb*1.33-0.28,0.0,1.0);
  vec3 tone=mix(tint,ink,bevel*0.83);
  tone=mix(tone,mix(tint,vec3(1.0),0.24),line);
  float alpha=mix(body,rail*0.54,bevel);
  alpha=mix(alpha,rail,line);
  // From city scale rail pairs merge into one bright stroke. The terminal
  // links already have their own centre stroke, so let their wings recede.
  float core=1.0-smoothstep(0.83,1.80,across*halfWidth);
  vec3 stroke=mix(ink,mix(tint,vec3(1.0),0.10),core);
  tone=mix(stroke,tone,space);
  float outline=(1.0-smoothstep(1.55,2.8,across*halfWidth))*mix(0.69,1.0,core);
  alpha=mix(min(1.0,v_color.a*4.65)*outline,alpha,space);
  alpha*=mix(0.12,1.0,smoothstep(0.25,1.12,halfWidth));
  // The marks live in the surface, not in screen space. They keep their
  // direction below the strip and disappear before aliasing. Down the middle
  // of a through corridor a slim stroke that swells and thins again; on a way
  // with one direction a drop, its round head to where it goes and its tail
  // thinning out behind it.
  float phase=fract(v_guide.x)-0.5;
  float room=(1.0-smoothstep(0.018,0.047,along))*smoothstep(7.0,15.0,halfWidth);
  float wing=across*halfWidth;
  float swell=1.0-phase*phase*34.0;
  float dash=smoothstep(-0.70,0.70,1.35*swell-wing)*smoothstep(0.0,0.55,swell);
  float head=clamp(halfWidth*0.18,2.2,4.8);
  // How far along its line this pixel is from the mark, in pixels of the
  // screen: seen at a slant the head of a drop stays round.
  float slant=onward.x*outward.y-onward.y*outward.x;
  vec2 from=vec2(phase*outward.y-v_edge*onward.y,v_edge*onward.x-phase*outward.x)/(abs(slant)<1e-9?1e-9:slant);
  vec2 course=vec2(outward.y,-outward.x)*halfWidth;
  float ahead=dot(from,course)*sign(dot(onward,course))*sign(v_guide.y)-1.9*head;
  float behind=clamp(-ahead/(head*5.4),0.0,1.0);
  float lip=ahead>0.0?length(vec2(ahead,wing))-head:wing-head*pow(1.0-behind,1.3);
  float drop=(1.0-smoothstep(-0.85,0.85,lip))*(1.0-0.88*behind);
  float mark=mix(dash,drop,terminal)*room;
  tone=mix(tone,mix(tint,vec3(1.0),0.52),mark);
  alpha=mix(alpha,rail*mix(0.68,1.2,terminal),mark);
  // Several pads can share the same waypoint. Ease their outer margins
  // into the junction while the individual centre strokes continue to it.
  float progress=v_guide.x/max(abs(v_guide.y),1.0);
  float margin=1.0-smoothstep(0.18,0.93,progress);
  alpha*=mix(1.0,smoothstep(2.0,8.0,halfWidth)*0.80*margin,terminal)*keep*carried.specular;
  if(alpha<0.004)discard;
  out_FragColor=czm_gammaCorrect(vec4(tone,alpha));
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

// Whether this engine can draw a corridor with its edges. The geometry has to carry the
// `edge` number for the shader above to read, so whoever builds the corridors asks first.
export function corridorEdged(C){
  return typeof C?._shadersPerInstanceFlatColorAppearanceVS==='string'&&Boolean(C.Appearance?.getDefaultRenderState)&&Boolean(C.Material);
}
export function corridorAppearance(C,{reach=260000,begin=CORRIDOR_FADE_BEGINS[1],dress=1}={}){
  const plain=()=>new C.PerInstanceColorAppearance({flat:true,translucent:true,closed:false});
  if(!corridorEdged(C))return plain();
  try{
    const material=new C.Material({translucent:true,fabric:{type:MATERIAL_TYPE,uniforms:{reach,begin,dress},source:MATERIAL_SOURCE}});
    const appearance=new C.Appearance({translucent:true,closed:false,material,vertexShaderSource:VERTEX_SOURCE,
      fragmentShaderSource:FRAGMENT_SOURCE,renderState:C.Appearance.getDefaultRenderState(true,false,undefined)});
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
