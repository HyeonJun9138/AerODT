// Aircraft too far off for their model: a small true picture of the airframe itself.
//
// Each type has a sheet of pictures of its own light model, taken from every side (tools/visual_assets/
// build_far_aircraft.mjs). An aircraft is drawn from the four that were taken nearest to where the eye stands off its nose
// and over its wings, each laid on the plane of the wings and seen from the eye's own place, so that it turns, banks and
// foreshortens as the aircraft does and not in steps. The sheet holds the bare colour and the way the surface faces: the
// light is the scene's own, so one side is bright and the belly dark, and it stands in the scene's depth, so the air in
// front of it is drawn by the same pass as everywhere (atmosphere_pass.js).
//
// It is drawn at its true size, and never smaller than can still be found. In the dark its lamps show: red to port, green
// to starboard, white behind, and a soft white pulse on top. From map height an aircraft is a speck whatever is done:
// there a drop of light takes over, coloured for what the aircraft does, with a short tail where it came from and, from the
// overview, the whole way of its last minute behind it (aircraft_trails.js). A ring marks the one that is selected or
// pointed at.
//
// All aircraft of a type are one draw (two with what has no place in the depth: turning rotors, soft edges, lamps,
// rings), whatever their number. Everything is worked out against the eye of the picture being drawn, so the second
// picture of a cockpit's camera screen is right as well.
//
// `entity_scene.js` and `flight_layer.js` hold a mark where they used to hold a billboard or a point, and set the same few
// properties on it. A type without a sheet, or one whose sheet does not arrive, stays the round bead.

import {handheld} from './memory_class.js';
import {overGround} from './corridor_appearance.js';
import {AircraftTrails} from './aircraft_trails.js';
import {overviewShare,unveiled} from './overview_share.js';

export const FAR_PICTURES_URL='/visual-assets/aircraft/far_pictures/';
// How small an aircraft may get on the screen, in CSS pixels across the wings: low over the city a speck among the
// buildings, a little more from higher up, where nothing leads the eye to it but its name.
export const LEAST_PIXELS=Object.freeze({low:14,high:16});
// Camera heights (m) between which the picture gives way to the bead.
export const BEAD_HEIGHTS=Object.freeze([3600,7200]);
const LAMP_PIXELS=11;
const STRIDE=28,FIRST_ROOM=64;
// How long a sheet takes to come up out of the bead, and a mark to come and go.
const ARRIVAL_MS=420,PASSING_MS=240,HUE_MS=520;
const RAD=Math.PI/180;
// The traffic that names no type of its own is drawn as an airliner; an air taxi of an unknown type keeps its glyph.
const STAND_IN=Object.freeze({aircraft:'amvlab_a320'});

const clamp=(value,low,high)=>Math.max(low,Math.min(high,value));
const smooth=(low,high,value)=>{const t=clamp((value-low)/(high-low),0,1);return t*t*(3-2*t);};
const put=(v,x,y,z)=>{v[0]=x;v[1]=y;v[2]=z;};

// Where the eye stands round an aircraft, from its direction in the aircraft's own axes (nose, port, up): the bearing off
// the nose, the height over the wings, and whether it is the starboard side, which is the mirror picture of the port side.
export function eyeRound(nose,port,up,result={}){
  result.bearing=Math.atan2(Math.abs(port),nose)/RAD;result.height=Math.asin(clamp(up,-1,1))/RAD;result.mirror=port<0?-1:1;
  return result;
}
// The place on the sheet for that eye, as a column and a row with the share of the next one behind the point.
export function sheetPlace({bearing,height},{bearings,heights_deg:heights},result={}){
  let row=0;while(row<heights.length-2&&height>heights[row+1])row++;
  const span=heights[row+1]-heights[row];
  result.column=clamp(bearing/180*(bearings-1),0,bearings-1);result.row=row+clamp((height-heights[row])/span,0,1);
  return result;
}
// The size on the screen for a true size: the same until it nears the least one, without a corner in between.
export function shownPixels(pixels,least){
  const p=Math.max(0,pixels);
  return Math.pow(p**6+least**6,1/6);
}
// A display under load draws fewer pixels than it shows (display_resolution.js). Of an aircraft under some nine drawn ones
// only a smear is left, so there the least size grows, up to that of the glyph this picture took the place of.
const COARSE=Object.freeze({drawn:9.5,most:18});
export function leastShown(least,css){return Math.max(least,Math.min(COARSE.most,COARSE.drawn/css));}
// The least size, the share of the bead and the size of it for a camera height over the ground: from very high the
// ground is busier with streets and there is more of it, so the bead is a little larger.
export function markForHeight(metres){
  const h=Number.isFinite(metres)?metres:0,far=smooth(7000,24000,h);
  return {least:LEAST_PIXELS.low+(LEAST_PIXELS.high-LEAST_PIXELS.low)*smooth(500,3200,h),bead:smooth(BEAD_HEIGHTS[0],BEAD_HEIGHTS[1],h),
    radius:4.2+far,tail:21+5*far};
}
// How bright the lamps are: not by day, a little under a dark cloud deck, full once the sky has gone.
export function lampLevel(daylight,overcast=0){
  const day=clamp(daylight,0,1);
  return clamp(smooth(.08,.8,1-day)+.3*smooth(.8,1,overcast)*day,0,1);
}
// The white lamp on top swells and fades instead of flashing: a pulse of a third of a second in every one and a half,
// each aircraft at its own moment. Where motion is not wanted it burns steadily.
export function strobePulse(seconds,phase,still=false){
  if(still)return .55;
  const t=((seconds/1.5+phase)%1+1)%1,d=Math.min(t,1-t);
  return .24+.76*Math.exp(-d*d*150);
}
// In thick air an aircraft still leaves this much of itself on the screen: there is one under every name.
export const LEAST_CLEAR=.38;
// The part of a thing's light that reaches the eye through the air, by the formula of the air pass.
export function clearShare(h0,h1,distance,haze,fade=1){
  if(!haze||!(haze.x>0))return 1;
  const H=haze.y,rise=h1-h0,e0=Math.exp(-Math.max(h0,0)/H),e1=Math.exp(-Math.max(h1,0)/H);
  const depth=haze.x*distance*(Math.abs(rise)<1?e0:H*(e0-e1)/rise);
  return 1-(1-Math.exp(-depth))*clamp(haze.z,0,1)*clamp(fade,0,1);
}
function phaseOf(id){
  let hash=2166136261;for(let i=0;i<id.length;i++)hash=Math.imul(hash^id.charCodeAt(i),16777619);
  return (hash>>>0)/4294967296;
}

export const FAR_VERTEX=`
in vec2 corner;
in vec4 place;   // the aircraft in eye axes (m), half the width of its picture (m)
in vec4 nose;    // where it points, in eye axes; how much of the mark is there
in vec4 roof;    // its up; 1 where its rotors point forward
in vec4 ring;    // colour and strength of the ring
in vec4 bead;    // colour and share of the bead
in vec4 aim;     // column and row on the sheet, 1 port or -1 starboard, metres a pixel
in vec4 glow;    // lamps, pulse, share of the light that comes through the air, drawn size over true size
in vec4 pick;
uniform vec4 u_sheet;      // columns, rows, sheets, width of a CSS pixel in pixels
uniform float u_heights[7];
uniform vec3 u_lamps[4];   // port, starboard, tail, top: nose, port, up (m)
uniform vec3 u_skyUp;      // up, in eye axes
uniform vec3 u_bead;       // radius of the bead and length of its tail (CSS px), size of the lamps
// Some handheld graphics have room for fifteen of these, and the engine needs one or two itself.
out vec2 v_spot;           // where in the mark (px)
out vec4 v_near;           // where on the four pictures
out vec4 v_next;
flat out vec4 v_cell;      // the first of them, and the shares of the next column and row
flat out vec4 v_look;      // alpha, bead, clear, radius of the ring (px)
flat out vec2 v_small;     // subpixel boost, settled snow on this aircraft
flat out vec4 v_ring;
flat out vec4 v_bead;      // colour, length of the tail (px)
flat out vec4 v_side;      // port and starboard lamp (px)
flat out vec4 v_back;      // tail and top lamp (px)
flat out vec4 v_lamp;      // their brightness
flat out vec4 v_sun;       // the light in the axes of the picture; direction of the tail, across
flat out vec4 v_open;      // up in them; direction of the tail, upward
flat out vec4 v_pick;
void main(){
  vec3 F=nose.xyz,T=roof.xyz,L=cross(T,F)*aim.z;
  bool flatMap=czm_orthographicIn3D==1.||czm_sceneMode==czm_sceneMode2D;
  vec3 E=flatMap?vec3(0.,0.,1.):normalize(-place.xyz);
  vec3 e=vec3(dot(E,F),dot(E,L),dot(E,T));
  // Axes of the picture: the aircraft's up is up in it, and starboard is seen as port in a mirror.
  float level=length(e.xy);
  vec3 U=level>.004?(T-E*e.z)/level:-F;
  vec3 R=cross(U,E)*aim.z;
  float px=aim.w,half_=place.w/px,share=1.-bead.w;
  float css=u_sheet.w,span=half_*share;
  float circle=max(half_*.9*share,9.5*css)+2.6*css;
  if(ring.w>0.)span=max(span,circle+3.*css);
  if(glow.x>0.)span=max(span,half_*share+${LAMP_PIXELS.toFixed(1)}*css*u_bead.z);
  if(bead.w>0.)span=max(span,(u_bead.y+4.)*css);
  vec2 spot=corner*span;
  v_spot=spot;v_small=vec2(smoothstep(26.,9.,half_*1.5/css),roof.w);
  // A picture of something flat, seen from a little beside where it was taken: every point of it is looked up where the
  // plane of the wings carries it. Close to edge on, that plane says nothing, and the picture stays as it was taken.
  vec3 Rb=vec3(dot(R,F),dot(R,L),dot(R,T)),Ub=vec3(dot(U,F),dot(U,L),dot(U,T));
  vec3 plane=normalize(mix(e,vec3(0.,0.,e.z<0.?-1.:1.),smoothstep(.16,.62,abs(e.z))*.94));
  vec2 q=spot/max(half_,.001);
  vec3 at=q.x*Rb+q.y*Ub;at-=e*dot(at,plane)/dot(e,plane);
  float c0=min(floor(aim.x),u_sheet.x-2.),r0=min(floor(aim.y),u_sheet.y-2.);
  v_cell=vec4(c0,r0,smoothstep(.12,.88,aim.x-c0),smoothstep(.12,.88,aim.y-r0));
  for(int k=0;k<4;k++){
    float a=(c0+float(k&1))*3.14159265/(u_sheet.x-1.),h=radians(u_heights[int(r0)+(k>>1)]);
    vec3 right=vec3(-sin(a),cos(a),0.),up=vec3(-sin(h)*cos(a),-sin(h)*sin(a),cos(h));
    vec2 uv=vec2(dot(at,right),dot(at,up));
    if(k==0)v_near.xy=uv;else if(k==1)v_near.zw=uv;else if(k==2)v_next.xy=uv;else v_next.zw=uv;
  }
  vec2 back=vec2(dot(-F,R),dot(-F,U)),trail=length(back)>.02?normalize(back):vec2(0.,-1.);
  // One that stands in for its model close by, until that is there, needs no ring to be found.
  v_look=vec4(nose.w,bead.w,glow.z,circle);v_ring=vec4(ring.rgb,ring.w*(1.-smoothstep(26.,46.,half_*share/css)));v_pick=pick;
  v_bead=vec4(bead.rgb,u_bead.y*css*clamp(length(back)*1.15,0.,1.));
  v_sun=vec4(dot(czm_lightDirectionEC,R),dot(czm_lightDirectionEC,U),dot(czm_lightDirectionEC,E),trail.x);
  v_open=vec4(dot(u_skyUp,R),dot(u_skyUp,U),dot(u_skyUp,E),trail.y);
  vec4 lampsX,lampsY;
  for(int k=0;k<4;k++){
    vec3 w=vec3(u_lamps[k].x,u_lamps[k].y*aim.z,u_lamps[k].z)*glow.w/px;
    lampsX[k]=dot(w,Rb);lampsY[k]=dot(w,Ub);
  }
  // In the mirror picture the first lamp still is the red one, which is then on the far side.
  v_side=vec4(lampsX.x,lampsY.x,lampsX.y,lampsY.y);v_back=vec4(lampsX.z,lampsY.z,lampsX.w,lampsY.w);
  float side=e.y*aim.z;
  v_lamp=glow.x*vec4(smoothstep(-.22,.05,side)*smoothstep(-.52,-.2,e.x),smoothstep(-.22,.05,-side)*smoothstep(-.52,-.2,e.x),
    smoothstep(.45,.1,e.x),glow.y)*share;
  vec3 shown=place.xyz+(R*spot.x+U*spot.y)*px;
  // As far towards the eye as the aircraft is deep, so that neither the model it gives way to nor the deck cuts it.
  float room=place.w*.94;
  // The flat map is drawn in slices of its depth, and the eye is set down anew before each of them.
  if(czm_sceneMode==czm_sceneMode2D)shown.z=czm_view[3].z+room;
  else if(flatMap)shown.z+=room;else shown*=max(.2,1.-room/max(length(place.xyz),1.));
  // What a question about a point has found already is out of the way of the next one (passHidden).
  gl_Position=pick.a>.99?vec4(2.,2.,2.,1.):czm_projection*vec4(shown,1.);
  czm_vertexLogDepth();
}`;

export const FAR_FRAGMENT=`
in vec2 v_spot;
in vec4 v_near;
in vec4 v_next;
flat in vec4 v_cell;
flat in vec4 v_look;
flat in vec2 v_small;
flat in vec4 v_ring;
flat in vec4 v_bead;
flat in vec4 v_side;
flat in vec4 v_back;
flat in vec4 v_lamp;
flat in vec4 v_sun;
flat in vec4 v_open;
flat in vec4 v_pick;
uniform sampler2D u_colour;
uniform sampler2D u_facing;
uniform vec4 u_sheet;
uniform vec2 u_airFilm;   // rain and snow, shared by all picture batches
uniform vec4 u_light;     // direct, from the sky, from the ground, pictures on the sheet
uniform float u_soft;     // 0: what stands in the depth, 1: what does not, 2: the same laid straight on the picture
uniform float u_state;
uniform vec3 u_bead;
void look(vec2 q,vec2 cell,float weight,vec2 across,vec2 along,inout vec4 colour,inout vec2 facing){
  if(weight<=0.||max(abs(q.x),abs(q.y))>=1.)return;
  q=clamp(q,-.965,.965);
  vec2 size=vec2(u_sheet.x,u_sheet.y*u_sheet.z);
  vec2 uv=(cell+vec2(.5+.5*q.x,.5-.5*q.y))/size;
  across=across*vec2(.5,-.5)/size;along=along*vec2(.5,-.5)/size;
  vec4 c=textureGrad(u_colour,uv,across,along);
  float w=weight*c.a;
  colour+=vec4(c.rgb*w,w);
  facing+=(textureGrad(u_facing,uv,across,along).rg*2.-1.)*w;
}
vec4 airframe(){
  // A little sharper than the filter alone: these are pictures of a few pixels.
  vec4 nearX=dFdx(v_near)*.78,nearY=dFdy(v_near)*.78,nextX=dFdx(v_next)*.78,nextY=dFdy(v_next)*.78;
  if(u_light.w<.5||v_look.y>=1.)return vec4(0.);
  vec4 colour=vec4(0.);vec2 facing=vec2(0.);
  vec2 cell=v_cell.xy+vec2(0.,u_state*u_sheet.y),f=v_cell.zw;
  look(v_near.xy,cell,(1.-f.x)*(1.-f.y),nearX.xy,nearY.xy,colour,facing);
  look(v_near.zw,cell+vec2(1.,0.),f.x*(1.-f.y),nearX.zw,nearY.zw,colour,facing);
  look(v_next.xy,cell+vec2(0.,1.),(1.-f.x)*f.y,nextX.xy,nextY.xy,colour,facing);
  look(v_next.zw,cell+vec2(1.,1.),f.x*f.y,nextX.zw,nextY.zw,colour,facing);
  if(colour.a<.004)return vec4(0.);
  vec3 bare=pow(colour.rgb/colour.a,vec3(2.2));facing/=colour.a;
  vec3 n=vec3(facing,sqrt(max(0.,1.-dot(facing,facing))));
  float open=.5+.5*dot(n,v_open.xyz);
  vec3 light=czm_lightColorHdr*u_light.x*max(0.,dot(n,v_sun.xyz))
    +mix(vec3(.96,.94,.88)*u_light.z,vec3(.90,.96,1.04)*u_light.y,open*open);
  // The existing normal sheet tells which side faces the sky. The navigation lamps
  // and the flat map's symbols are composed separately and keep their colours.
  float powder=v_small.y*smoothstep(.71,.97,open);
  float wet=min(1.,u_airFilm.x+.25*u_airFilm.y)*(1.-powder);
  bare=mix(bare*(1.-.073*wet),vec3(.78,.84,.90),.87*powder);
  vec3 lit=bare*light;
  // The smallest ones a little brighter, as white paint in the sun outshines the grey of a city.
  lit*=1.+.38*v_small.x;
  float peak=max(lit.r,max(lit.g,lit.b));
  if(peak>.76)lit*=(1.-.24*.24/(peak-.76+.24))/peak;
  // Drawn larger than it was taken, its outline stays an outline and does not melt into the air: pixels to a point of the
  // sheet, a cell of which is two of these units wide.
  float points=max(length(vec2(nearX.x,nearY.x)),length(vec2(nearX.y,nearY.y)))*.5*float(textureSize(u_colour,0).x)/(.78*u_sheet.x);
  float alpha=clamp((colour.a-.36)*clamp(1./max(points,.01),1.,9.)+.36,0.,1.);
  return vec4(pow(lit,vec3(1./2.2)),alpha);
}
// The soft shade round a small one, as every camera leaves round a small bright thing: it parts white wings from white walls.
float shadeRound(){
  vec2 cell=v_cell.xy+vec2(0.,u_state*u_sheet.y)+floor(v_cell.zw+.5);
  vec2 q=clamp(v_cell.w<.5?(v_cell.z<.5?v_near.xy:v_near.zw):(v_cell.z<.5?v_next.xy:v_next.zw),-.9,.9);
  float a=textureLod(u_colour,(cell+vec2(.5+.5*q.x,.5-.5*q.y))/vec2(u_sheet.x,u_sheet.y*u_sheet.z),3.4).a;
  return smoothstep(.02,.34,a)*(.26+.36*v_small.x);
}
// A drop of light: a white heart in a colour that melts into the ground, and a tail that narrows and thins to nothing.
vec4 mapBead(float css){
  if(v_look.y<=0.)return vec4(0.);
  float r=u_bead.x*css,d=length(v_spot),day=clamp(u_light.x/.28,0.,1.);
  vec2 trail=vec2(v_sun.w,v_open.w);
  float s=dot(v_spot,trail),t=clamp(s/max(v_bead.a,.01),0.,1.),aside=abs(dot(v_spot,vec2(-trail.y,trail.x)));
  float width=r*.62*pow(1.-t,.86),soft=(.6+.9*t)*css;
  float tail=s>0.?(1.-smoothstep(width-soft,width+soft*.5,aside))*pow(1.-t,1.2)*.8:0.;
  float heart=1.-smoothstep(r*.34-.2*css,r*.34+1.6*css,d),body=1.-smoothstep(r*.66,r*1.10,d);
  float glow=exp(-d*d/(r*r*2.6))*mix(.78,.62,day);
  float shade=max(mix(.03,.24,day)*(1.-smoothstep(r*1.1,r+7.*css,d)),s>0.?.20*(1.-t)*(1.-smoothstep(width,width+2.4*css,aside)):0.);
  float cover=1.-(1.-max(body*.94,tail))*(1.-glow),alpha=cover+(1.-cover)*shade;
  vec3 tone=mix(v_bead.rgb,vec3(1.),heart*.97+body*.16*(1.-heart));
  return vec4(mix(vec3(.02,.07,.13),tone,cover/max(alpha,.001)),alpha);
}
vec4 over(vec4 top,vec4 below){
  float a=top.a+below.a*(1.-top.a);
  return vec4((top.rgb*top.a+below.rgb*below.a*(1.-top.a))/max(a,.0001),a);
}
vec4 lamp(vec2 at,vec3 colour,float level,float css){
  vec2 d=(v_spot-at)/(css*u_bead.z);float r=dot(d,d);
  // The glow round it belongs to the dark: under a grey sky a lamp is only a point.
  float a=level*(1.25*exp(-r*.55)+.36*level*exp(-r*.075));
  return vec4(mix(colour,vec3(1.),.7*level*exp(-r*1.1)),min(1.,a));
}
void main(){
  float css=u_sheet.w;
  vec4 craft=airframe(),dot_=mapBead(css);
  // Wings a fraction of a pixel deep would leave next to nothing of a small one: it keeps the weight an eye would give it.
  // Between the two heights the bead comes in over the aircraft and only then is the aircraft taken away from under it:
  // two halves would make a ghost.
  craft.a=min(1.,craft.a+max(0.,craft.a-.05)*1.9*v_small.x)*(1.-smoothstep(.5,1.,v_look.y));dot_.a*=smoothstep(0.,.5,v_look.y);
  vec4 mark=over(dot_,craft);
  // One that comes or goes is not in the depth: it would cut a hole into the model it gives way to. Of a drop only the
  // heart is: its rim lies over the path of light under it.
  bool stands=mark.a>=mix(.36,.62,v_look.y)&&v_look.x>.98;
  if(u_soft<.5){
    if(!stands)discard;
    out_FragColor=vec4(mark.rgb,mix(mark.a,1.,v_look.y));
  }else{
    // What is not in the depth has the air in front of it taken off here.
    if(u_light.w>.5&&v_look.y<1.)mark=over(mark,vec4(.04,.07,.11,shadeRound()*(1.-v_look.y)));
    float clear=max(v_look.z,${LEAST_CLEAR}),kept=(clear-v_look.z)/max(1.-v_look.z,.001);
    // The picture gives whatever stands in the depth the light of the hour, as it does the ground. A drop is a light of its
    // own: its heart is laid on once more.
    vec4 sum=vec4(mark.rgb,stands?mix(kept,1.,u_soft<1.5?v_look.y:0.):mark.a*v_look.x*mix(clear,1.,v_look.y));
    if(v_ring.a>0.){
      float d=abs(length(v_spot)-v_look.w)/css;
      sum=over(vec4(v_ring.rgb,v_ring.a*(1.-smoothstep(.55,1.35,d))),over(vec4(.03,.07,.12,.34*v_ring.a*(1.-smoothstep(.8,2.9,d))),sum));
    }
    float air=sqrt(clear)*v_look.x;
    if(v_lamp.x>.003)sum=over(lamp(v_side.xy,vec3(1.,.13,.07),v_lamp.x*air*.95,css),sum);
    if(v_lamp.y>.003)sum=over(lamp(v_side.zw,vec3(.10,1.,.42),v_lamp.y*air*.85,css),sum);
    if(v_lamp.z>.003)sum=over(lamp(v_back.xy,vec3(1.,.93,.80),v_lamp.z*air*.8,css),sum);
    if(v_lamp.w>.003)sum=over(lamp(v_back.zw,vec3(.94,.97,1.),v_lamp.w*air,css),sum);
    if(sum.a<.006)discard;
    out_FragColor=sum;
  }
  czm_writeLogDepth();
}`;
const ATTRIBUTES=['corner','place','nose','roof','ring','bead','aim','glow','pick'];

// What `entity_scene.js` holds for an aircraft. It answers to the few properties of a billboard that are set there.
// `size` is the length of the aircraft (m); `weight` is over 1 for the one the screen is about, which stays larger from afar.
// `ahead` is how far in front of its place it stands in the depth (m, in steps): whoever asks the depth whether something
// hides the aircraft has to allow for the aircraft itself (whole_label_occlusion.js).
export class FarMark{
  constructor(layer,id,{asset,kind,tint}){
    const {C}=layer;
    Object.assign(this,{layer,id,asset,kind,tint,show:false,position:null,color:C.Color.WHITE,scale:1,width:0,height:0,rotation:0,
      heading:0,pitch:0,roll:0,tilt:0,size:0,ahead:0,opacity:1,weight:1,phase:phaseOf(String(id)),shown:0,pickId:null,
      // The time its place belongs to (s), whether its way is drawn behind it, that way, and the colour it has now.
      time:NaN,trails:false,places:null,hue:[tint.red,tint.green,tint.blue]});
  }
  // Billboards fade by distance; here the near value is the opacity of all of it.
  set translucencyByDistance(range){this.opacity=Number.isFinite(range?.nearValue)?range.nearValue:1;}
  get translucencyByDistance(){return this.opacity===1?undefined:{nearValue:this.opacity};}
}

class Sheet{
  constructor(layer,record,plan){
    Object.assign(this,{layer,record,plan,state:'idle',since:0,textures:[],keys:[record.asset+' up',record.asset+' forward']});
    this.lamps=['port','starboard','tail','top'].map(name=>new layer.C.Cartesian3(...record.lamps_m[name].map((v,i)=>v-record.centre_m[i])));
  }
  async load(){
    if(this.state!=='idle')return;
    this.state='loading';
    const {C,scene}=this.layer;
    // Decode together. Keep ownership of each bitmap even if its mate fails
    // or the view closes before both have reached the GPU.
    const images=this.images=[];
    try{
      await Promise.all([this.record.colour,this.record.normal].map(async(file,i)=>{
        const image=await C.Resource.fetchImage({
          url:`${FAR_PICTURES_URL}${file}?v=${this.record.version}`,preferImageBitmap:true,flipY:false,skipColorSpaceConversion:true});
        if(!image)throw new Error('missing aircraft sheet');
        if(this.images!==images)image.close?.();else images[i]=image;
      }));
      if(this.images!==images)return;
      this.layer.uploads.push(this);
      scene.requestRender?.();
    }catch{this.release();}
  }
  uploadNext(){
    const {C,scene}=this.layer,i=this.textures.length,source=this.images[i];
    try{
      const texture=new C.Texture({context:scene.context,source,flipY:false,preMultiplyAlpha:false,pixelFormat:i?C.PixelFormat.RG:C.PixelFormat.RGBA,
        sampler:new C.Sampler({wrapS:C.TextureWrap.CLAMP_TO_EDGE,wrapT:C.TextureWrap.CLAMP_TO_EDGE,
          minificationFilter:C.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,magnificationFilter:C.TextureMagnificationFilter.LINEAR})});
      this.textures.push(texture);
      texture.generateMipmap();
      this.images[i]=null;source.close?.();
      if(i===1){this.images=null;this.since=performance.now();this.state='ready';}
    }catch{this.release();}
  }
  arrival(now){return this.state==='ready'?smooth(0,ARRIVAL_MS,now-this.since):0;}
  release(){
    this.state='failed';
    for(const image of this.images??[])image?.close?.();
    this.images=null;
    for(const texture of this.textures)if(!texture.isDestroyed?.())texture.destroy();
    this.textures=[];
  }
}

export class FarAircraft{
  // `atmosphere()` gives the light of the hour and the air (atmosphere_pass.js); without one it is a clear day.
  static fits(C,scene){
    return Boolean(scene?.context?.webgl2&&C.Buffer&&C.DrawCommand&&C.ShaderProgram&&C.VertexArray&&C.Texture&&C.Resource?.fetchImage&&C.Resource?.fetchJson);
  }
  constructor(C,scene,{onLost=()=>{},atmosphere=()=>scene.aerodtAtmosphere,small=handheld()}={}){
    Object.assign(this,{C,scene,onLost,atmosphere,small});
    this.marks=new Set();this.sheets=new Map();this.groups=new Map();this.commands=[];this.closed=false;this.broken=false;this.plan=null;
    this.uploads=[];
    this.up=new C.Cartesian3();this.light=new C.Cartesian4();this.film=new C.Cartesian2();this.beadSize=new C.Cartesian3();this.drawnAt=0;
    // Set while a cockpit's camera screen is drawn: it shows and hides marks of its own for that one picture.
    this.lens=false;
    this.bounds=new C.BoundingSphere(new C.Cartesian3(),1);this.point=new C.Cartesian3();this.carto=new C.Cartographic();
    this.axes=Object.fromEntries([...'UONFTP'].map(name=>[name,[0,0,0]]));this.round={};this.at={};
    this.motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')??null;
    this.trails=new AircraftTrails(C,scene);this.trail=null;this.seen={};
    this.primitive=scene.primitives.add({update:frame=>this.update(frame),isDestroyed:()=>this.closed,destroy:()=>this.release()});
    this.listing=C.Resource.fetchJson({url:FAR_PICTURES_URL+'far_aircraft.json'}).then(plan=>{
      if(this.closed)return;
      if(!(plan?.cell>0)||plan.heights_deg?.length!==7)throw new Error('unknown sheet');
      this.plan=plan;
      for(const [asset,record] of Object.entries(plan.pictures))this.sheets.set(asset,new Sheet(this,{...record,asset},plan));
      scene.requestRender?.();
    }).catch(()=>{});
  }
  sheetOf(mark){return this.sheets.get(mark.asset)??this.sheets.get(STAND_IN[mark.kind])??null;}
  // Whether an aircraft of this type has a picture to show.
  pictures(asset){const sheet=this.draws?this.sheets.get(asset):null;return Boolean(sheet)&&sheet.state!=='failed';}
  // Whether that picture is here. Asking for it sends for it.
  ready(asset){const sheet=this.draws?this.sheets.get(asset):null;sheet?.load();return sheet?.state==='ready';}
  // A distant jump used to submit all colour/normal pairs from network
  // callbacks in the very same turn. Only a real render spends a slot.
  uploadSheet(frame){
    if(!this.uploads.length||this.lens||this.uploadedFrame===(frame.frameNumber??frame))return;
    this.uploadedFrame=frame.frameNumber??frame;
    const sheet=this.uploads[0];
    sheet.uploadNext();
    if(sheet.state!=='loading')this.uploads.shift();
    this.scene.requestRender?.();
  }
  // Whether this machine can draw them at all.
  get draws(){return !this.closed&&!this.broken;}
  add(id,options){
    const mark=new FarMark(this,id,options);this.marks.add(mark);return mark;
  }
  remove(mark){
    mark.pickId?.destroy?.();mark.pickId=null;this.marks.delete(mark);
  }
  get still(){return Boolean(this.motion?.matches||globalThis.document?.documentElement?.classList?.contains?.('reduce-motion'));}
  group(key,sheet,state){
    let group=this.groups.get(key);
    if(!group)this.groups.set(key,group={sheet,state,count:0,soft:false,values:new Float32Array(STRIDE*FIRST_ROOM),view:null,batch:null});
    return group;
  }
  // While the routes are still fading in the batch contains no instances.
  // Derive its real pick program without putting an empty draw in the scene.
  prepareBeadDraw(){
    if(!this.draws||!this.scene.updateDerivedCommands||!this.scene.frameState)return;
    const group=this.group('bead',null,0);
    const batch=group.batch??=this.createBatch(this.scene.context,group);
    const draw=batch.commands[0];
    this.scene.updateDerivedCommands(draw);
    return draw;
  }
  reserve(group){
    if(group.count*STRIDE>=group.values.length){
      const larger=new Float32Array(group.values.length*2);larger.set(group.values);
      group.values=larger;group.view=null;group.batch?.release();group.batch=null;
    }
    return STRIDE*group.count++;
  }
  update(frame){
    if(this.closed||this.broken)return;
    const {passes}=frame;
    if(passes.pick&&!passes.render){
      this.passHidden();
      // A press on the core of a map bead belongs to the solid depth-tested
      // mark. Another mark's glow or tail can extend well over that core.
      const core=this.scene.aerodtBeadPick===this;
      for(const command of this.commands)if(!core||command.pass!==this.C.Pass.TRANSLUCENT)frame.commandList.push(command);
      return;
    }
    if(!passes.render)return;
    this.uploadSheet(frame);
    this.commands.length=0;this.trail=null;
    if(!this.marks.size)return;
    try{this.collect(frame);this.upload(frame);}
    catch{
      this.broken=true;this.commands.length=0;this.trail=null;
      this.uploads.length=0;
      for(const sheet of this.sheets.values())sheet.release();
      this.onLost();
    }
    if(this.trail)frame.commandList.push(this.trail);
    for(const command of this.commands)frame.commandList.push(command);
  }
  // Every mark against the eye of this picture: its place and axes in eye coordinates, its size, its picture on the sheet.
  collect(frame){
    const {C}=this,camera=frame.camera,now=performance.now(),still=this.still;
    const flat=frame.mode!==C.SceneMode.SCENE3D,air=this.atmosphere(),sky=air?.active?air.parameters:null;
    if(frame.mode===C.SceneMode.MORPHING)return;
    const height=camera.positionCartographic?.height??0,{least,bead,radius,tail}=markForHeight(height);
    const since=this.lens?0:Math.max(0,now-this.drawnAt),passed=clamp(since/PASSING_MS,0,1),turning=still?1:1-Math.exp(-since/HUE_MS);
    if(!this.lens)this.drawnAt=now;
    // From the overview the way it came is drawn as it was flown, and the short tail gives way to it.
    const trailing=this.lens?0:overviewShare(height);
    // While the map opens they come up with the light of the routes, once it has left the vertiports.
    const come=trailing>0?1-trailing*(1-clamp((unveiled(this.scene,'routes')-.25)/.6,0,1)):1;
    // A phone is held close and its points are fine: the lamps are a little larger there.
    // From so high that the whole network is a small thing the drops are smaller, as its paths are finer (route_light.js).
    C.Cartesian3.fromElements(radius*(1-.26*clamp((height-14000)/30000,0,1)),tail*(1-.6*trailing),this.small?1.3:1,this.beadSize);
    if(!this.lens)this.beadPickRadius=!flat&&bead===1?this.beadSize.x:0;
    const lamps=lampLevel(sky?.tones?.daylight??1,sky?.overcast??0);
    const {drawingBufferHeight,drawingBufferWidth,canvas}=this.scene;
    const css=this.css=Math.max(.5,drawingBufferHeight/(canvas?.clientHeight||drawingBufferHeight));
    const frustum=camera.frustum,view=camera.viewMatrix;
    let pixel=0,constant=false;
    if(Number.isFinite(frustum.right)&&!Number.isFinite(frustum.fovy)){pixel=(frustum.right-frustum.left)/Math.max(1,drawingBufferWidth);constant=flat;}
    else pixel=2*Math.tan((frustum.fovy??1)/2)/Math.max(1,drawingBufferHeight);
    if(Number.isFinite(frustum.width)&&frustum.aspectRatio&&!Number.isFinite(frustum.fovy)){pixel=frustum.width/Math.max(1,drawingBufferWidth);constant=true;}
    const eye=camera.positionWC,rx=view[0],ux=view[1],bx=view[2],ry=view[4],uy=view[5],by=view[6],rz=view[8],uz=view[9],bz=view[10];
    for(const group of this.groups.values()){group.count=0;group.soft=false;}
    this.far=0;
    const {U,O,N,F,T,P}=this.axes,length=Math.hypot(eye.x,eye.y,eye.z)||1;
    if(flat)C.Cartesian3.fromElements(rx,ux,bx,this.up);
    else C.Cartesian3.fromElements((rx*eye.x+ry*eye.y+rz*eye.z)/length,(ux*eye.x+uy*eye.y+uz*eye.z)/length,(bx*eye.x+by*eye.y+bz*eye.z)/length,this.up);
    for(const mark of this.marks){
      const p=mark.position,wanted=mark.show&&p?mark.opacity*mark.color.alpha*come:0;
      let opacity=wanted;
      if(!this.lens)opacity=mark.shown=still?wanted:wanted>mark.shown?Math.min(wanted,mark.shown+passed):mark.show?wanted:Math.max(0,mark.shown-passed);
      if(!p||!(opacity>.004))continue;
      // Up, east and north where the aircraft is, then its own axes, all in the axes of the eye.
      const across=Math.hypot(p.x,p.y)||1,lift=p.z*1.0067395,n=Math.hypot(across,lift);
      let x,y,z;
      if(flat){
        const carto=C.Cartographic.fromCartesian(p,C.Ellipsoid.WGS84,this.carto);if(!carto)continue;
        const at=frame.mapProjection.project(carto,this.point),h=frame.mode===C.SceneMode.SCENE2D?0:at.z;
        x=view[0]*h+view[4]*at.x+view[8]*at.y+view[12];y=view[1]*h+view[5]*at.x+view[9]*at.y+view[13];z=view[2]*h+view[6]*at.x+view[10]*at.y+view[14];
        put(U,rx,ux,bx);put(O,ry,uy,by);put(N,rz,uz,bz);
      }else{
        const dx=p.x-eye.x,dy=p.y-eye.y,dz=p.z-eye.z;
        x=rx*dx+ry*dy+rz*dz;y=ux*dx+uy*dy+uz*dz;z=bx*dx+by*dy+bz*dz;
        const a=p.x/n,b=p.y/n,c=lift/n,oe=-p.y/across,on=p.x/across;
        put(U,rx*a+ry*b+rz*c,ux*a+uy*b+uz*c,bx*a+by*b+bz*c);put(O,rx*oe+ry*on,ux*oe+uy*on,bx*oe+by*on);
        put(N,U[1]*O[2]-U[2]*O[1],U[2]*O[0]-U[0]*O[2],U[0]*O[1]-U[1]*O[0]);
      }
      if(!constant&&z>-2)continue;
      const heading=(Number.isFinite(mark.heading)?mark.heading:0)*RAD,pitch=flat?0:mark.pitch*RAD,roll=flat?0:mark.roll*RAD;
      const sh=Math.sin(heading),ch=Math.cos(heading),sp=Math.sin(pitch),cp=Math.cos(pitch),sr=Math.sin(roll),cr=Math.cos(roll);
      for(let i=0;i<3;i++){
        const ahead=N[i]*ch+O[i]*sh,right=O[i]*ch-N[i]*sh;
        F[i]=ahead*cp+U[i]*sp;T[i]=(U[i]*cp-ahead*sp)*cr+right*sr;
      }
      put(P,T[1]*F[2]-T[2]*F[1],T[2]*F[0]-T[0]*F[2],T[0]*F[1]-T[1]*F[0]);
      const sheet=this.sheetOf(mark),record=sheet?.record;
      if(sheet&&!flat&&bead<1)sheet.load();
      const arrived=sheet&&!flat?sheet.arrival(now):0,beadShare=Math.max(bead,1-arrived);
      const metres=mark.size>0?mark.size:record?.size_m??12,scale=record?metres/record.size_m:1;
      const distance=Math.hypot(x,y,z),metresPixel=constant?pixel:pixel*distance;
      const pixels=metres/(metresPixel*css),grown=shownPixels(pixels,leastShown(least*mark.weight,css))/Math.max(pixels,1e-6)*scale;
      if(record&&beadShare<1){
        // The picture is centred on the middle of the body, not on the point the aircraft is placed by.
        const [cx,cy,cz]=record.centre_m;
        x+=(F[0]*cx+P[0]*cy+T[0]*cz)*grown;y+=(F[1]*cx+P[1]*cy+T[1]*cz)*grown;z+=(F[2]*cx+P[2]*cy+T[2]*cz)*grown;
      }
      const d=Math.hypot(x,y,z)||1,ex=constant?0:-x/d,ey=constant?0:-y/d,ez=constant?1:-z/d;
      const round=eyeRound(ex*F[0]+ey*F[1]+ez*F[2],ex*P[0]+ey*P[1]+ez*P[2],ex*T[0]+ey*T[1]+ez*T[2],this.round);
      const at=this.plan?sheetPlace(round,this.plan,this.at):{column:0,row:0};
      const state=record?.states===2&&mark.tilt>45?1:0;
      const group=beadShare>=1?this.group('bead',null,0):this.group(sheet.keys[state],sheet,state);
      const k=this.reserve(group),v=group.values,marked=mark.scale>1;
      v[k]=x;v[k+1]=y;v[k+2]=z;v[k+3]=(record?record.span_m/2:6)*grown;
      if(!this.lens)mark.ahead=20*Math.ceil(1.3*v[k+3]/20);
      v[k+4]=F[0];v[k+5]=F[1];v[k+6]=F[2];v[k+7]=opacity;
      v[k+8]=T[0];v[k+9]=T[1];v[k+10]=T[2];v[k+11]=flat?0:mark.snowCover?.mean??0;
      v[k+12]=mark.color.red;v[k+13]=mark.color.green;v[k+14]=mark.color.blue;v[k+15]=marked?.95*opacity:0;
      const {hue,tint}=mark;
      hue[0]+=(tint.red-hue[0])*turning;hue[1]+=(tint.green-hue[1])*turning;hue[2]+=(tint.blue-hue[2])*turning;
      v[k+16]=hue[0];v[k+17]=hue[1];v[k+18]=hue[2];v[k+19]=beadShare;
      v[k+20]=at.column;v[k+21]=at.row;v[k+22]=round.mirror;v[k+23]=constant?pixel:pixel*d;
      let clear=1;
      if(sky&&!flat){
        clear=clearShare(height,Math.hypot(p.x,p.y,p.z)-length+height,d,air.values?.haze,air.values?.view?.w??1);
      }
      v[k+24]=flat?0:lamps*(.86+.3*(least-LEAST_PIXELS.low)/(LEAST_PIXELS.high-LEAST_PIXELS.low));v[k+25]=lamps>0?strobePulse(now/1000,mark.phase,still):0;v[k+26]=clear;v[k+27]=grown;
      const key=mark.pickId??=frame.context.createPickId?.({primitive:mark,id:mark.id})??null,c=key?.color;
      group.picks??=[];group.marks??=[];const j=group.count-1;group.picks[j]=c??null;group.marks[j]=mark;
      if(marked||lamps>0||beadShare>0||opacity<=.98||!this.small)group.soft=true;
      this.far=Math.max(this.far,frame.mode===C.SceneMode.SCENE2D?Math.hypot(x,y):d);
    }
    // The light on the pictures, fitted to the models they stand in for (airframe_lighting.js) from morning to night.
    const day=sky?.tones?.daylight??1;
    this.film.x=flat?0:sky?.precipitation?.rain??0;
    this.film.y=flat?0:sky?.precipitation?.snow??0;
    this.light.x=.28*day;this.light.y=.16+.27*day;this.light.z=.08+.41*day;
    C.Cartesian3.clone(eye,this.bounds.center);this.bounds.radius=this.far+200;
    // On the flat map the first coordinate is the height: they lie on the paper, in one of its slices.
    if(frame.mode===C.SceneMode.SCENE2D)this.bounds.center.x=0;
    if(lamps>.02&&!still&&this.far)this.scene.requestRender?.();
    if(this.lens)return;
    Object.assign(this.seen,{view,at:eye,css,pixel,constant,flat,day,project:flat?(px,py,pz)=>{
      const place=C.Cartographic.fromCartesian(C.Cartesian3.fromElements(px,py,pz,this.point),C.Ellipsoid.WGS84,this.carto);
      if(!place)return null;
      const at=frame.mapProjection.project(place,this.point);
      return [frame.mode===C.SceneMode.SCENE2D?0:at.z,at.x,at.y];
    }:null});
    this.trail=this.trails.collect(frame,this.marks,trailing,this.seen);
  }
  upload(frame){
    for(const [key,group] of this.groups){
      if(!group.count)continue;
      const batch=group.batch??=this.createBatch(frame.context,group),length=group.count*STRIDE;
      if(group.view?.length!==length)group.view=group.values.subarray(0,length);
      batch.instances.copyFromArrayView(group.view);
      for(let i=0;i<group.count;i++)this.pickBytes(group,i);
      batch.pickBuffer.copyFromArrayView(batch.picks.subarray(0,group.count*4));
      for(const command of batch.commands)command.instanceCount=group.count;
      this.commands.push(batch.commands[0]);
      if(group.soft)this.commands.push(batch.commands[1]);
    }
  }
  // Asking for all that lies under a point hides what was found and asks again, between two frames. Pick colours count
  // up from one, so their last byte is free to say so.
  passHidden(){
    for(const group of this.groups.values()){
      if(!group.count||!group.batch)continue;
      let changed=false;
      for(let i=0;i<group.count;i++){
        const hidden=group.marks[i]?.show===false;
        if(hidden===(group.batch.picks[4*i+3]===255))continue;
        this.pickBytes(group,i,hidden);changed=true;
      }
      if(changed)group.batch.pickBuffer.copyFromArrayView(group.batch.picks.subarray(0,group.count*4));
    }
  }
  pickBytes(group,i,hidden=false){
    const {picks}=group.batch,c=group.picks[i];
    picks[4*i]=c?Math.round(c.red*255):0;picks[4*i+1]=c?Math.round(c.green*255):0;picks[4*i+2]=c?Math.round(c.blue*255):0;picks[4*i+3]=hidden?255:c?Math.round(c.alpha*255):0;
  }
  createBatch(context,group){
    const {C}=this,layer=this,room=group.values.length/STRIDE;
    const mesh=C.Buffer.createVertexBuffer({context,typedArray:Float32Array.from([-1,-1,1,-1,1,1,-1,-1,1,1,-1,1]),usage:C.BufferUsage.STATIC_DRAW});
    const instances=C.Buffer.createVertexBuffer({context,sizeInBytes:group.values.byteLength,usage:C.BufferUsage.DYNAMIC_DRAW});
    const pickBuffer=C.Buffer.createVertexBuffer({context,sizeInBytes:4*room,usage:C.BufferUsage.DYNAMIC_DRAW});
    const array=new C.VertexArray({context,attributes:ATTRIBUTES.map((name,index)=>index===0
      ?{index,vertexBuffer:mesh,componentsPerAttribute:2,componentDatatype:C.ComponentDatatype.FLOAT,offsetInBytes:0,strideInBytes:8}
      :name==='pick'?{index,vertexBuffer:pickBuffer,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.UNSIGNED_BYTE,normalize:true,offsetInBytes:0,strideInBytes:4,instanceDivisor:1}
        :{index,vertexBuffer:instances,componentsPerAttribute:4,componentDatatype:C.ComponentDatatype.FLOAT,offsetInBytes:16*(index-1),strideInBytes:4*STRIDE,instanceDivisor:1})});
    const program=C.ShaderProgram.fromCache({context,attributeLocations:Object.fromEntries(ATTRIBUTES.map((name,i)=>[name,i])),
      vertexShaderSource:new C.ShaderSource({sources:[FAR_VERTEX]}),fragmentShaderSource:new C.ShaderSource({sources:[FAR_FRAGMENT]})});
    const {sheet}=group,none=new C.Cartesian3(),plan=this.plan,shape=new C.Cartesian4(plan?.bearings??2,plan?.heights_deg.length??2,sheet?.record.states??1,1);
    const light=new C.Cartesian4(),heights=plan?.heights_deg??[0,1,2,3,4,5,6];
    const uniforms={
      u_sheet:()=>{shape.w=layer.css;return shape;},u_heights:()=>heights,u_lamps:()=>sheet?.lamps??[none,none,none,none],
      u_colour:()=>sheet?.textures[0]??context.defaultTexture,u_facing:()=>sheet?.textures[1]??context.defaultTexture,
      u_light:()=>{C.Cartesian4.clone(layer.light,light);light.w=sheet?.textures.length?1:0;return light;},
      u_airFilm:()=>layer.film,u_skyUp:()=>layer.up,u_state:()=>group.state,u_bead:()=>layer.beadSize};
    const command=soft=>new C.DrawCommand({owner:layer,vertexArray:array,shaderProgram:program,primitiveType:C.PrimitiveType.TRIANGLES,count:6,instanceCount:1,
      pass:soft?C.Pass.TRANSLUCENT:C.Pass.OPAQUE,boundingVolume:layer.bounds,pickId:'v_pick',
      // The lamps lie in the plane of the picture itself: what is just as near is drawn over it.
      renderState:C.RenderState.fromCache({depthTest:{enabled:true,func:C.DepthFunction?.LESS_OR_EQUAL},depthMask:!soft,blending:soft?overGround(C):C.BlendingState.ALPHA_BLEND}),
      uniformMap:{...uniforms,u_soft:()=>!soft?0:layer.scene.orderIndependentTranslucency&&layer.scene._environmentState?.useOIT!==false?1:2}});
    return {commands:[command(false),command(true)],instances,pickBuffer,picks:new Uint8Array(4*room),
      release:()=>{array.destroy();for(const buffer of [mesh,instances,pickBuffer])if(!buffer.isDestroyed())buffer.destroy();program.destroy();}};
  }
  release(){
    if(this.closed)return;
    this.closed=true;this.commands.length=0;this.trail=null;this.trails.release();
    this.uploads.length=0;
    for(const group of this.groups.values())group.batch?.release();
    this.groups.clear();
    for(const sheet of this.sheets.values())sheet.release();
    for(const mark of this.marks)mark.pickId?.destroy?.();
    this.marks.clear();
  }
  destroy(){
    if(this.closed)return;
    this.scene.primitives.remove(this.primitive);this.release();
  }
}
