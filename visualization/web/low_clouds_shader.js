// The clouds within reach of the eye (low_clouds.js). A first program walks along the rays of a small picture through a volume
// that stands in the world and gathers the light it meets: one for the torn scraps under a rain or snow deck and the sheet of
// a fog, one for heaps of cumulus. Another lays that small picture over the finished one, up to the edges of what stands in
// the cloud.
import {COMMON_GLSL,HEAPS_GLSL} from './cloud_shader.js';
import {HEAP_BODY_GLSL} from './cloud_field.js';
import {SKY_DOME_GLSL} from './sky_dome_shader.js';
import {SCRAPS,WISPS} from './low_clouds_volume.js';

export const LOW_STEPS=80;
export const HEAP_STEPS=72;                                       // most of them are strides through open air
export const LOW_FAR_M=16384;                                     // the scale distances are kept in
export const LOW_PLATES=6;                                        // name plates all but gone that are looked past

// What stands in the picture, as the frame's own depth has it. A map that clears the ground's depth before it draws its marks
// keeps a copy of it (atmosphere_pass.js): the nearer of the two is what is seen. A name plate on its way out has a depth of
// its own and next to no colour. What is seen there stands behind it: the depth just above or below the plate is taken.
const SEEN_GLSL=`
uniform sampler2D depthTexture;
uniform sampler2D u_groundDepth;
uniform float u_groundKept;
uniform vec4 u_plates[${LOW_PLATES}];     // the middle of each and half its sides
uniform float u_plateCount;
float seenDepth(vec2 at){
  for(int i=0;i<${LOW_PLATES};i++){
    if(float(i)>=u_plateCount)break;
    vec2 off=at-u_plates[i].xy;
    if(abs(off.x)<u_plates[i].z&&abs(off.y)<u_plates[i].w){at.y=u_plates[i].y+(off.y<0.?-u_plates[i].w:u_plates[i].w);break;}
  }
  float raw=textureLod(depthTexture,at,0.).r;
  if(u_groundKept>.5){
    float kept=czm_unpackDepth(textureLod(u_groundDepth,at,0.));
    if(kept>0.)raw=min(raw,kept);
  }
  return raw;
}
`;

export const LOW_MARCH_SHADER=`
in vec2 v_textureCoordinates;
${SEEN_GLSL}
uniform highp sampler3D u_scraps;   // r: metres inside the skin of a cloud, g: how much water hangs there
uniform highp sampler3D u_wisps;    // soft noise drawn out by small eddies, ranked: r broad, g fine
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec4 u_lowEye;      // place of the eye over the volume (m, m), its height above the floor of the scraps, above the ground
uniform vec4 u_lowLayer;    // thickness of the scraps (m), how far their skin is moved out (m), extinction (1/m), how much of all this is shown
uniform vec4 u_lowFog;      // height of the top of the fog above the ground (m), its waves (m), extinction (1/m), share
uniform vec3 u_lowSide;     // a step over the waves towards the sun (m, m), how much light a slope of one metre on it takes or gives
uniform vec4 u_lowReach;    // how far the eye sees any of it (m), how much the light from above loses, what the wind has done to the wisps (m)
uniform vec4 u_lowSubject;  // the followed aircraft from the eye: east, north, up (m); 1 where there is one
uniform vec4 u_lowOpen;     // how much the clouds part round the eye: share, how far (m), where they are themselves again (m), what stays of them

vec2 scrapAt(vec3 at,float level){
  vec2 f=textureLod(u_scraps,vec3(at.xy/${SCRAPS.side}.,at.z/u_lowLayer.x),level).rg;
  return vec2((f.x*2.-1.)*${SCRAPS.range}.+u_lowLayer.y,f.y);
}
// How much water a place in the scraps has, from what the volume says about it. It knows of none where the skin has been moved
// out to: there the way inside alone says it.
float scrapWater(vec2 body){return smoothstep(-30.,95.,body.x)*mix(body.y,1.,clamp((u_lowLayer.y+10.)/45.,0.,.9));}
// How far the top of the fog is above a place; it rolls in long waves with smaller ones on them.
float underFog(vec2 at,float height){
  vec2 broad=textureLod(u_wisps,vec3(at/2900.,.31),0.).rg,small=textureLod(u_wisps,vec3(at/760.,.67),0.).rg;
  return u_lowFog.x+u_lowFog.y*((broad.r-.5)*2.1+(small.r-.5)*.75+(small.g-.5)*.22)-height;
}
void main(){
  out_FragColor=vec4(0.);
  float raw=seenDepth(v_textureCoordinates);
  vec4 eye=czm_windowToEyeCoordinates(gl_FragCoord.xy,min(raw,.9999999));
  vec3 ec=eye.xyz/eye.w;
  float solid=raw>=.9999999?1.e9:length(ec);
  vec3 ray=normalize(czm_inverseViewRotation*normalize(ec));
  vec3 way=vec3(dot(ray,u_east),dot(ray,u_north),dot(ray,cross(u_east,u_north)));
  bool scraps=u_lowLayer.w>0.,fog=u_lowFog.w>0.;
  float floorAt=u_lowEye.w-u_lowEye.z;             // of the scraps, above the ground
  float low=fog?-90.:floorAt,high=max(scraps?floorAt+u_lowLayer.x:-1.e5,fog?u_lowFog.x+u_lowFog.y*1.7:-1.e5);
  float rise=abs(way.z)<1.e-4?1.e-4:way.z;
  float a=(low-u_lowEye.w)/rise,b=(high-u_lowEye.w)/rise;
  float d=max(min(a,b),0.),end=min(min(max(a,b),solid),u_lowReach.x);
  if(d>=end)return;
  float shift=fract(52.982*fract(dot(floor(gl_FragCoord.xy),vec2(.06711056,.00583715))));
  // A volume pressed flat has its skin nearer than the numbers in it say.
  float squash=min(1.,u_lowLayer.x/${SCRAPS.high}.)*.9,pace=.76+.24*shift;   // every ray has its own stride, or the skins show rings
  // What hangs overhead hides nothing of the ground.
  float through=1.,where=0.,clearing=u_lowOpen.x*(1.-.85*smoothstep(.02,.34,way.z));
  vec2 light=vec2(0.),lamp=vec2(0.);
  float texel=2./(czm_projection[1][1]*czm_viewport.w);   // metres a ray of the small picture spans at 1 m away
  d+=shift*(scraps&&!fog?clamp(d*.008,3.5,40.):min(4.+d*.035,60.));
  d=min(d,end);
  // Between two places on a ray the cloud thickens or thins evenly: its skin is seen at once and not step by step.
  float held=-1.,gap=d-max(min(a,b),0.);
  for(int i=0;i<${LOW_STEPS};i++){
    if(through<.03)break;
    vec3 at=vec3(u_lowEye.xy+way.xy*d,u_lowEye.z+way.z*d);
    float parted=mix(1.,mix(u_lowOpen.w,1.,smoothstep(u_lowOpen.y,u_lowOpen.z,d)),clearing);
    float height=at.z+floorAt,len=min(4.+d*.035,60.+max(d-2500.,0.)*.02)*(scraps&&!fog?2.8-1.8*parted:1.)*pace,open=1.e5,thick=0.,above=0.,below=0.,thread=.5,wave=0.,side=0.,about=1.-smoothstep(90.,480.,d);
    if(scraps){
      // Even steps through a cloud, longer ones past it. They grow a little with their number, so that a ray along near clouds
      // still comes to the far ones: much, and thin edges fall into stripes, single rays that met them and rays that did not.
      float fine=clamp(d*.013,4.,60.)*(1.+.010*float(i))*pace,wide=len;
      vec2 body=scrapAt(at,0.);
      if(body.x>-90.&&at.z>0.&&at.z<u_lowLayer.x){
        // The eddies one cell of the volume cannot hold, the great ones first and small ones on them. Each moves the air by
        // less than its own size: the edge of a cloud is drawn out into tongues and threads, and never folded into crumbs.
        vec3 place=vec3(at.xy+u_lowReach.zw,at.z*1.2);
        // What is finer than a ray or a step sees is averaged, not met by chance.
        float grain=max(d*texel,.4*fine),seen=log2(grain*${WISPS.cells}./${WISPS.broad}.);
        vec2 roll=textureLod(u_wisps,place/${WISPS.great}.+vec3(.37,.11,.6),max(0.,seen-2.)).rg,w=vec2(.5);
        body=scrapAt(at+vec3(roll.r-.5,roll.g-.5,(roll.r-roll.g)*.35)*130.,0.);
        if(body.x>-52.){
          w=textureLod(u_wisps,place/${WISPS.broad}.,max(0.,seen)).rg;
          body.x+=(w.r-.5)*20.;
        }
        float water=scrapWater(body);
        len=mix(fine,wide,smoothstep(40.,130.,body.x));
        if(water>.004){
          float near=1.-smoothstep(700.,2200.,d);
          vec2 e=near>0.?textureLod(u_wisps,(place.yzx+vec3(w.g*30.))/${WISPS.fine}.,max(0.,log2(grain*${WISPS.cells}./${WISPS.fine}.))).rg:vec2(.5);
          float small=mix(.5,.7*e.r+.3*e.g,near),threads=.50*roll.g+.34*w.r+.05*w.g+.11*small;
          // Dry air eats into it from outside: thin there, and thick only some way in.
          water=clamp(water*1.75-(1.-threads)*.95,0.,1.);
          water*=water*(1.6-.6*water);
          // What drifts past close to the eye is finer: without it the heart of a cloud is one even grey.
          thread=about>0.?mix(threads,.25*w.r+.4*e.r+.35*textureLod(u_wisps,(place.zxy+vec3(e.g*9.))/43.,max(0.,log2(grain*${WISPS.cells}./43.))).r,about):threads;
        }
        if(water>.003){
          // Close to the eye the folds part: between them one sees some way, and they pass.
          thick=u_lowLayer.z*water*u_lowLayer.w*parted*mix(1.,.22+1.05*smoothstep(.34,.66,thread),about);
          above=u_lowLayer.z*(water*24.+scrapWater(scrapAt(at+vec3(0.,0.,80.),0.))*150.+.28*max(body.x,0.));
          below=u_lowLayer.z*water*clamp(at.z*.5,20.,130.);
        }
      }
      open=body.x>-90.?max(1.7*fine,(-body.x-34.)*.5*squash*pace):max(wide,(-body.x-82.)*squash*pace);
    }
    if(fog){
      float under=underFog(at.xy,height);
      float soft=smoothstep(-6.,34.,under);
      if(soft>.002){
        float w=textureLod(u_wisps,vec3(at.xy+u_lowReach.zw,at.z*2.)/${WISPS.broad}.,0.).r;
        float mist=u_lowFog.z*u_lowFog.w*soft*(.42+1.16*w);
        above+=u_lowFog.z*max(under,0.)*.8;below+=mist*max(0.,height);
        // The crests of the waves see more of the sky than the hollows between them.
        wave=.30*clamp((under+height-u_lowFog.x)/u_lowFog.y,-1.,1.)+.62*(w-.5)*(1.-.7*about);
        // A low sun lights the side of a wave that faces it and leaves the other to the sky.
        if(u_lowSide.z>0.&&under<80.&&d<6000.){
          float lean=(under-underFog(at.xy+u_lowSide.xy,height))*u_lowSide.z;
          side=.62*lean/(1.+abs(lean))*(1.-smoothstep(1800.,6000.,d))*(1.-.7*about);
        }
        thick+=mist;
      }
      open=min(open,under>-30.?len:max(len,-under*.55*pace));
    }
    if(thick>1.e-5){
      if(u_lowSubject.w>0.){
        vec3 from=way*d;
        float along=clamp(dot(from,u_lowSubject.xyz)/dot(u_lowSubject.xyz,u_lowSubject.xyz),0.,1.);
        thick*=mix(1.,mix(.22,1.,smoothstep(16.,120.,distance(from,u_lowSubject.xyz*along))),u_lowSubject.w);
      }
      thick*=1.-smoothstep(.72,1.,d/u_lowReach.x);
      // The sky above and the ground below, each through what lies between: light comes out of a cloud after many turns,
      // so it fades slowly.
      // What is drawn out thin catches more light than what hangs thick beside it: the mist inside is never one even grey.
      float relief=mix(.80+.40*thread,clamp(1.+(thread-.5)*3.6,.3,2.),about)+wave;
      lamp=vec2(relief+side,relief)*vec2((1.+mix(.22,.5,about)*way.z)*(.20+.80/(1.+u_lowReach.y*above)),1./(1.+.55*below));
    }
    float mean=.5*(thick+(held<0.?thick:held));
    if(mean>1.e-5){
      float pass=exp(-mean*gap),part=through*(1.-pass);
      light+=part*lamp;
      where+=part*(d-gap*.6);
      through*=pass;
    }
    if(d>=end)break;
    held=thick;
    float on=thick>1.e-5?len:open;
    gap=min(thick>1.e-5?len:min(open,len),end-d);
    d=min(d+on,end);
  }
  float cover=1.-through;
  if(cover<.003)return;
  // What is all but shut is shut.
  float whole=smoothstep(.0,.975,cover)/cover;
  out_FragColor=vec4(sqrt(light/cover)*cover,where/${LOW_FAR_M}.,cover)*min(whole,1./cover);
}`;

// Heaps of cumulus hung so low that aircraft fly among them: the field, the light and the noise are those of the painted sky
// (cloud_shader.js), which is painted only from u_deck.w on. Here they stand in the air up to there.
export const LOW_HEAPS_SHADER=`
${COMMON_GLSL}${HEAP_BODY_GLSL}${HEAPS_GLSL}
${SEEN_GLSL}
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec4 u_lowReach;    // how far the eye sees any of it (m), share of all this that is shown
uniform vec4 u_lowSubject;  // the followed aircraft from the eye: east, north, up (m); 1 where there is one
uniform vec4 u_lowOpen;     // how much of the heap about the eye goes: share, after how much open air (m) they begin and are whole again, what stays
void main(){
  out_FragColor=vec4(0.);
  float raw=seenDepth(v_textureCoordinates);
  vec4 eye=czm_windowToEyeCoordinates(gl_FragCoord.xy,min(raw,.9999999));
  vec3 ec=eye.xyz/eye.w;
  float solid=raw>=.9999999?1.e9:length(ec);
  vec3 ray=normalize(czm_inverseViewRotation*normalize(ec));
  vec3 way=vec3(dot(ray,u_east),dot(ray,u_north),dot(ray,cross(u_east,u_north)));
  float rise=abs(way.z)<1.e-4?1.e-4:way.z;
  float a=(u_deck.y-60.-u_paintEye.z)/rise,b=(u_deck.y+u_deck.z-u_paintEye.z)/rise;
  float d=max(min(a,b),0.),end=min(min(max(a,b),solid),u_lowReach.x);
  if(d>=end)return;
  float facing=dot(way,u_paintSun.xyz);
  float ahead=.127*(.9*lobe(facing,.85)+.1*lobe(facing,-.1)),spread=.209*lobe(facing,.6),around=.113*max(u_paintSun.z,0.);
  float front=.62*smoothstep(.35,-.85,facing)*(1.-smoothstep(.10,.42,u_paintSun.z));
  float through=1.,sun=0.,sky=0.,where=0.,shade=0.,open=0.,air=d,clearing=u_lowOpen.x*(1.-.85*smoothstep(.02,.34,way.z));
  int inside=0;
  // Every ray has its own stride: strides that end at the skin would all end at one depth, and the skin show rings.
  float own=speck(floor(gl_FragCoord.xy)),pace=.7+.3*own;
  d+=own*min(8.+d*.02,60.);
  for(int i=0;i<${HEAP_STEPS};i++){
    if(d>=end||through<.02)break;
    vec3 at=vec3(u_paintEye.xy+way.xy*d,u_paintEye.z+way.z*d);
    // Short steps through the skin: where a ray only brushes a cloud, its place in the pattern would show as crumbs. Longer
    // ones in the open and inside, or the mist about the eye takes them all and what stands behind it is never reached.
    float z=at.z-u_deck.y,grain=max(d*u_paintEye.w,.5),grow=(1.+.03*float(i))*pace,parted=mix(1.,mix(u_lowOpen.w,1.,smoothstep(u_lowOpen.y,u_lowOpen.z,air)),clearing),fine=clamp(d*.006,4.5,44.)*grow,len=min(8.+d*.04,110.)*grow;
    vec2 body=heapBody(at,z,u_deck.x+heapWeather(at.xy),0.);
    if(body.x<-95.){float on=max(len,(-body.x-85.)*.92*pace);d+=on;air+=on;inside=0;continue;}
    float crease=.55,s=body.x;
    if(grain<46.)s=mix(heapSkin(at,z,body,grain,grain<24.,crease),s,smoothstep(26.,46.,grain));
    if(s<=0.){float on=max(fine,-s*.6*pace);d+=on;air+=on;inside=0;continue;}
    len=mix(fine,len,smoothstep(0.,50.,s))*(3.-2.*parted);
    float thick=parted*heapDroplets(s,body.y,z)*(1.-smoothstep(.7*u_deck.w,u_deck.w,d)),near=1.-smoothstep(60.,520.,d);
    // Seen from this near the skin has depth: light is lost in its folds and caught by what bulges out of them, and one looks
    // some way into it. Towards the painted heaps this goes over into what they show.
    float plain=1.-smoothstep(2200.,.7*u_deck.w,d);
    if(near>0.)crease=mix(crease,.45*crease+.55*textureLod(u_cloudDetail,at.zxy/57.,max(0.,log2(len*.3))).r,near);
    float fold=smoothstep(.42,.80,crease);
    thick*=mix(1.,.35+1.1*fold,plain*.8)*mix(1.,.16+.80*fold,near);
    if(u_lowSubject.w>0.){
      vec3 from=way*d;
      float along=clamp(dot(from,u_lowSubject.xyz)/dot(u_lowSubject.xyz,u_lowSubject.xyz),0.,1.);
      thick*=mix(1.,mix(.10,1.,smoothstep(16.,120.,distance(from,u_lowSubject.xyz*along))),u_lowSubject.w);
    }
    float last=min(len,end-d),part=through*(1.-exp(-thick*last));
    if((inside&1)==0){shade=heapShade(at,grain);open=heapTable(at).y;}
    inside++;
    // The floor of a heap lies in the shade of the heap.
    float relief=mix(1.,(.48+.86*fold)*mix(.60,1.,smoothstep(-40.,420.,z)),plain);
    sun+=part*relief*(ahead*exp(-.5*shade)+(spread*exp(-.25*shade)+.117/(1.+.04*shade)+around*open)*(.60+.72*crease)+front*exp(-.22*shade)*(.18+1.05*crease));
    sky+=part*relief*open*(.62+.62*crease);
    where+=part*(d+last*.4);
    through-=part;
    d+=len;
  }
  float cover=1.-through;
  if(cover<.003)return;
  float whole=smoothstep(.0,.975,cover)/cover;
  out_FragColor=vec4(sqrt(clamp(vec2(sun*GLOW/1.6,sky)/cover,0.,1.))*cover,where/${LOW_FAR_M}.,cover)*min(whole,1./cover)*u_lowReach.y;
}`;

// The rays of neighbouring pixels begin at different places within a step, by a pattern that never changes. Nine of them
// together have begun everywhere: their mean shows neither steps nor the pattern. Only what ends at the same depth is mixed.
// Heaps have an edge to lose: there the pixel itself counts most.
// Here the clouds also get their colours, and the air before them, those of the painted sky and the air pass
// (atmosphere_pass.js): they change so slowly over the picture that the small one is enough for them.
export const LOW_SMOOTH_SHADER=`
in vec2 v_textureCoordinates;
${SEEN_GLSL}
uniform sampler2D u_lowPicture;    // light from above, from below (roots, times the cover), distance times the cover, cover
uniform vec3 u_east;
uniform vec3 u_north;
uniform vec3 u_sunDirection;
uniform vec4 u_haze;
uniform vec4 u_cloud;
uniform vec3 u_grade;
uniform vec3 u_lowLit;             // the light that reaches the clouds from above and from below
uniform vec3 u_lowShade;
uniform vec4 u_lowNight;           // the light of the city, share of a closed deck over it, how much a step in depth parts, share of the grade
uniform float u_lowFirm;           // 1 for heaps
uniform vec4 u_lowSun;             // w: how much of the golden hour it is (sun_shade.js)
const float EARTH=6371000.0;
${SKY_DOME_GLSL}
float opticalDepth(float h0,float h1,float d){
  float H=u_haze.y,e0=exp(-max(h0,0.0)/H),e1=exp(-max(h1,0.0)/H),rise=h1-h0;
  return u_haze.x*d*(abs(rise)<1.0?e0:H*(e0-e1)/rise);
}
vec3 airTaken=vec3(1.);
vec3 throughAir(vec3 color,vec3 haze,float depth){return haze+(color-haze)*exp(-depth*airTaken);}
vec3 cityDome(float mu,float deck){
  return (vec3(.250,.229,.206)*exp(-abs(mu)*(10.5-(mu>0.?7.1:5.6)*deck))+vec3(.050,.047,.046)*exp(-abs(mu)*2.4))*(1.+.3*deck);
}
void main(){
  out_FragColor=vec4(0.);
  ivec2 size=textureSize(u_lowPicture,0),p=ivec2(gl_FragCoord.xy);
  vec2 cell=1./vec2(size);
  float raw=seenDepth((vec2(p)+.5)*cell),total=0.;
  vec4 seen=vec4(0.);
  for(int j=-1;j<2;j++)for(int i=-1;i<2;i++){
    ivec2 q=clamp(p+ivec2(i,j),ivec2(0),size-1);
    float weight=1.e-3+exp2(-abs(seenDepth((vec2(q)+.5)*cell)-raw)*u_lowNight.z-u_lowFirm*float(i*i+j*j));
    seen+=texelFetch(u_lowPicture,q,0)*weight;total+=weight;
  }
  seen/=total;
  if(seen.a<.002)return;
  vec2 light=seen.rg/seen.a;light*=light;
  float d=seen.b/seen.a*${LOW_FAR_M}.;
  vec4 eye=czm_windowToEyeCoordinates(gl_FragCoord.xy,.5);
  vec3 ray=normalize(czm_inverseViewRotation*normalize(eye.xyz)),way=domeWay(ray);
  airTaken=mix(u_airTint.rgb,vec3(1.5,1.5,1.45),u_lowSun.w*smoothstep(.1,.95,dot(ray,u_sunDirection)));
  vec3 cloud=skyFilm(u_lowLit*light.x+u_lowShade*light.y),haze=airLight(way);
  float h0=czm_eyeHeight,h1=h0+way.z*d;
  if(u_lowNight.x>0.){
    // Scraps hang nearer to the lamps than the deck behind them: they are no darker than it. A heap keeps its shaded sides.
    vec3 glow=cityDome(way.z,u_lowNight.y);
    haze+=u_lowNight.x*glow;
    cloud=mix(cloud,cloud*.62+vec3(.094,.084,.074)*(1.+1.2*u_lowNight.y)*mix(.78+.52*light.y,.30+.95*light.y,u_lowFirm)+glow*(.92-.4*u_lowNight.y),u_lowNight.x);
  }
  cloud=throughAir(cloud,haze,opticalDepth(h0,h1,d)*u_haze.z);
  // The camera's answer, as the sky gets it.
  vec3 graded=max(cloud-.004,0.);
  vec3 over=max(graded-.75,0.)*4.;
  graded=min(graded,.75)+.25*over*inversesqrt(sqrt(1.+over*over*over*over));
  float luma=dot(graded,vec3(.2126,.7152,.0722));
  graded=max(mix(vec3(luma),graded,u_grade.y),0.);
  graded=mix(graded,graded*graded*(3.-2.*graded),(u_grade.x-1.)*.4);
  vec2 corner=v_textureCoordinates-.5;
  graded*=1.-u_grade.z*dot(corner,corner);
  cloud=mix(cloud,graded,u_lowNight.w);
  out_FragColor=vec4(cloud,1.)*clamp(seen.a,0.,1.);
}`;

// The small picture over the finished one, up to the edges of what stands in the cloud.
export const LOW_LAY_SHADER=`
uniform sampler2D colorTexture;
in vec2 v_textureCoordinates;
${SEEN_GLSL}
uniform sampler2D u_lowPicture;    // the clouds as they are seen (times the cover), cover
uniform sampler2D u_lowRays;       // as they were met: their distance stands there
uniform sampler2D u_frontColor;    // the engine's transparent layer: names, route lines
uniform sampler2D u_frontWeight;
uniform float u_frontMode;
uniform vec4 u_lowNight;
uniform float u_lowFirm;           // 1 for heaps: their edge is drawn sharp again
uniform vec2 u_plateMarks[${LOW_PLATES}];  // how much of a plate is there, how far it is (m)
void main(){
  vec4 base=textureLod(colorTexture,v_textureCoordinates,0.);
  out_FragColor=base;
  ivec2 size=textureSize(u_lowPicture,0),most=size-1;
  vec2 q=v_textureCoordinates*vec2(size)-.5,f=fract(q);
  ivec2 p=ivec2(floor(q));
  ivec2 p0=clamp(p,ivec2(0),most),p1=clamp(p+1,ivec2(0),most);
  vec4 a=texelFetch(u_lowPicture,p0,0),b=texelFetch(u_lowPicture,ivec2(p1.x,p0.y),0);
  vec4 c=texelFetch(u_lowPicture,ivec2(p0.x,p1.y),0),e=texelFetch(u_lowPicture,p1,0);
  if(a.a+b.a+c.a+e.a<.004)return;
  vec4 weight=vec4((1.-f.x)*(1.-f.y),f.x*(1.-f.y),(1.-f.x)*f.y,f.x*f.y);
  // Each of the four rays was walked to what stood in its own way: those that ended where this pixel does count.
  float raw=seenDepth(v_textureCoordinates);
  vec2 cell=1./vec2(size);
  vec4 ends=vec4(seenDepth((vec2(p0)+.5)*cell),seenDepth((vec2(p1.x,p0.y)+.5)*cell),
    seenDepth((vec2(p0.x,p1.y)+.5)*cell),seenDepth((vec2(p1)+.5)*cell));
  weight*=1.e-3+exp2(-abs(ends-raw)*u_lowNight.z);
  weight/=dot(weight,vec4(1.));
  vec4 seen=a*weight.x+b*weight.y+c*weight.z+e*weight.w;
  if(seen.a<.002)return;
  vec3 cloud=seen.rgb/seen.a;
  cloud+=(fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5)*(1.05/255.);
  float cover=clamp(seen.a,0.,1.);
  if(u_lowFirm>0.)cover=smoothstep(.14,.86,cover);
  for(int i=0;i<${LOW_PLATES};i++){
    if(float(i)>=u_plateCount)break;
    vec2 off=abs(v_textureCoordinates-u_plates[i].xy);
    if(off.x<u_plates[i].z&&off.y<u_plates[i].w){
      vec4 rays=texelFetch(u_lowRays,p0,0);
      float d=rays.a>.002?rays.b/rays.a*${LOW_FAR_M}.:0.;
      cover*=1.-u_plateMarks[i].x*smoothstep(-150.,250.,d-u_plateMarks[i].y);
    }
  }
  vec3 color=mix(base.rgb,cloud,cover);
  // The lines of the map stay readable: they lie on the engine's transparent layer, are laid over the cloud again and sink
  // into it only a little. They are bright or full of colour; what is dark there is glass and shade, and sinks with the wall.
  if(u_frontMode>.5){
    vec4 sum=textureLod(u_frontColor,v_textureCoordinates,0.);
    float other=textureLod(u_frontWeight,v_textureCoordinates,0.).r;
    bool twoPass=u_frontMode>1.5;
    float total=twoPass?sum.a:other,hides=1.-clamp(twoPass?other:sum.a,0.,1.);
    vec3 mark=clamp(sum.rgb/clamp(total,1.e-4,5.e4),0.,1.);
    if(total>0.&&hides>.0001)color=mix(color,mark,hides*cover*.72*smoothstep(.22,.45,max(mark.r,max(mark.g,mark.b))));
  }
  out_FragColor=vec4(clamp(color,0.,1.),base.a);
}`;
