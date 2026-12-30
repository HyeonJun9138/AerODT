// The program that paints the clouds into the sky picture (sky_dome.js), one tile at a time. It knows
// nothing of the scene: an eye, a sun, a deck of cloud and the noise it is carved from (cloud_noise.js).
//
// What it writes is light, not colour, so that an hour or a haze can change without a new painting:
//   r  root of the sun's light in the cloud, g  root of the sky's light in it (both times the cover),
//   b  the high ice cloud behind, a  how much the low cloud covers.
// The shadow tile holds how much of the sun comes through, in all four.
//
// The sky picture is a disc: the zenith in the middle, the horizon on the rim, azimuth as on a compass.
// Close to the horizon, where the clouds one sees from the air are, it has the most room.
import {CLOUD_FIELD_M} from './cloud_noise.js';
import {HEAP_BODY_GLSL,HEAP_TABLE} from './cloud_field.js';
export const SKY_DISC_POWER=.55;
export const SKY_DISC_DIP=.008;
// Height of the sine above the horizon for a distance from the middle of the disc (0..1).
export const discHeight=rho=>Math.max(0,1-rho*rho)**(1/SKY_DISC_POWER)*(1+SKY_DISC_DIP)-SKY_DISC_DIP;
export const DISC_GLSL=`
// Between a direction (east, north, up) and its place on the sky picture, -1..1 both ways.
vec2 skyDisc(vec3 dir){
  float m=clamp((dir.z+${SKY_DISC_DIP})/${1+SKY_DISC_DIP},0.,1.);
  return dir.xy*(sqrt(max(0.,1.-pow(m,${SKY_DISC_POWER})))*inversesqrt(max(1.e-9,dot(dir.xy,dir.xy))));
}
`;
export const COMMON_GLSL=`
precision highp sampler3D;
uniform sampler3D u_cloudDetail;
uniform sampler2D u_cloudMap;
uniform vec4 u_paintPart;  // corner and size of this tile on the disc, or on the shadow's square (m)
uniform vec4 u_paintEye;   // eye in the field, east and north (m), its height (m), metres a texel spans at 1 m away
uniform vec4 u_paintSun;   // towards the light: east, north, up; 1 paints the shadow, 2 the table of light of the heaps,
                           // 3 the deck from above (clouds_above.js)
uniform vec4 u_deck;       // how far the skins of the heaps move out (m) or the share of a sheet, base (m), height (m), what is
                           // nearer to the eye than this (m) stands in the air as a volume (low_clouds.js): heaps are painted beyond
uniform vec4 u_grain;      // droplets (1/m), size of the knobs, scud under the base, high ice cloud
uniform vec2 u_age;        // how far the noise has crept since the start, in metres, for the deck and its edges
in vec2 v_textureCoordinates;

const float EARTH=6371000.;
const float FIELD=${CLOUD_FIELD_M}.;
const float DETAIL=768.;
const float STRIDE=.0042;

float speck(vec2 p){return fract(52.9829189*fract(dot(p,vec2(.06711056,.00583715))));}

float heightOf(float r0,float mu,float t){return (t*t+2.*r0*mu*t)/(r0+sqrt(max(0.,r0*r0+t*t+2.*r0*mu*t)));}
float toShell(float r0,float mu,float rise){
  float b=r0*mu,delta=rise*(2.*r0+rise);
  return delta/(b+sqrt(max(0.,b*b+delta)));
}
float lobe(float c,float g){float g2=g*g;return (1.-g2)/pow(max(1.e-4,1.+g2-2.*g*c),1.5);}
// The high ice cloud: fibres drawn out by the wind at nine kilometres, in patches.
float iceAt(vec3 dir,float mu,float r0){
  if(u_grain.w<=0.||u_paintEye.z>=8500.)return 0.;
  float t=toShell(r0,max(mu,.004),9200.-u_paintEye.z);
  vec2 q=u_paintEye.xy+dir.xy*t;
  vec2 along=vec2(.94,.34)*q.x+vec2(-.34,.94)*q.y;
  vec4 a=textureLod(u_cloudMap,along/vec2(98304.,122880.)+vec2(.13,.41),0.);
  vec4 b=textureLod(u_cloudMap,(along+vec2(0.,a.a-.5)*3800.)/vec2(30720.,40960.)+vec2(.57,.22),0.);
  vec4 c=textureLod(u_cloudMap,(along+vec2(0.,b.a-.5)*1900.)/vec2(12288.,20480.),0.);
  float veil=smoothstep(.40,.95,a.a*.55+a.b*.45);
  float fibres=veil*(.24+.76*smoothstep(.25,.9,b.b*.62+c.b*.38));
  // A thin, wind-stretched layer below the ice. These three samples run only while
  // painting the dome, never in the full-resolution per-frame atmosphere pass.
  float drift=0.;
  if(u_paintEye.z<4200.){
    float mid=toShell(r0,max(mu,.03),4550.-u_paintEye.z);
    vec2 p=u_paintEye.xy+dir.xy*mid;
    vec2 axis=vec2(.93,.37),crosswind=vec2(-.37,.93);
    vec2 uv=vec2(dot(p,axis),dot(p,crosswind));
    vec4 patchAir=textureLod(u_cloudMap,uv/vec2(49152.,24576.)+vec2(.23,.71),0.);
    float extent=smoothstep(.33,.77,patchAir.a*.55+patchAir.b*.45);
    vec3 shear=textureLod(u_cloudDetail,vec3(uv/vec2(20300.,12700.),.42),1.).rgb;
    uv.y+=1260.*(patchAir.a-.5)+730.*(shear.r-.5)+240.*(shear.g-.5);
    vec2 ray=vec2(dot(dir.xy,axis),dot(dir.xy,crosswind));
    for(int i=0;i<3;i++){
      float dz=(float(i)-1.)*90.;
      vec2 at=uv+ray*dz/max(mu,.13)+vec2(u_age.x+dz*.9,0.);
      vec3 n=textureLod(u_cloudDetail,vec3(at/vec2(6400.,2340.),.34+dz/640.),.65).rgb;
      drift+=smoothstep(.41,.7,n.r*.6+n.g*.3+n.b*.1+extent*.09)*extent;
    }
  }
  return min(.65,(fibres*.74+drift*.26)*u_grain.w)*smoothstep(.0,.16,mu);
}
`;
// ---- a sheet: pillows beside each other, or one lying deck ----------------------------------------------
export const SHEET_GLSL=`
uniform sampler3D u_cloudShape;
const float SHAPE=6144.;
const float CLOSED=1.05;   // a share of the sky above this is a deck without a gap
// Everything below is in metres: how far inside the skin of a cloud a place is, negative outside, so
// that a ray can stride through open sky as far as the answer allows.
vec4 weatherAt(vec2 q,float level){return textureLod(u_cloudMap,q/FIELD,level);}
// The most cloudAt() can answer there, from the map alone.
float roomAt(vec4 m,float z){
  return u_deck.x>CLOSED?u_deck.z*1.25-z:min((m.g-1.+u_deck.x)*1500.+260.,u_deck.z*1.25-z);
}
// How far a deck is one lying sheet, rather than pillows beside each other: all of it where it rains or snows.
float calmDeck(){return smoothstep(1.,1.06,u_deck.x);}
// Where the air is drier a cloud wears thin: a soft, frayed side beside a crisp one. n: noise g, b, a.
// The rim of a sheet is such a veil all round.
float wispOf(vec4 m,vec3 n){
  return max(smoothstep(.50,.26,n.x*.5+n.y*.2+m.a*.3)*.85,.94*(1.-smoothstep(.02,.26,m.g-1.+u_deck.x)))*(1.-calmDeck());
}
// at: east, north, height (m), z: height above the base. The rest is the noise found on the way,
// which tells knobs from creases.
vec4 cloudAt(vec3 at,vec4 m,float z,float level,float fine,float grain){
  vec4 n=textureLod(u_cloudShape,at/SHAPE+vec3(u_age.x*.35,0.,u_age.x)/SHAPE,level);
  // A sheet: pillows from the map with thin seams between them, level on top, hanging a little
  // lower under the thick ones. What one sees from below is how much of it the light has to pass.
  float cell=clamp((m.g-1.+u_deck.x)*1.15,0.,1.),pillow=((n.g-.5)*.62+(n.b-.5)*.38)*u_grain.y;
  // A lying sheet has no pillows but broad soft folds, drawn out by the wind and bent.
  float calm=calmDeck();
  if(calm>0.){
    vec2 q=at.xy+(n.gb-.5)*vec2(700.,900.);
    float fold=textureLod(u_cloudMap,q*vec2(9.,3.)/FIELD+vec2(.31,.17),max(level+1.,2.)).b*.52
              +textureLod(u_cloudMap,q*vec2(3.,1.)/FIELD+vec2(.11,.67),max(level,1.)).b*.33+m.a*.15;
    cell=mix(cell,.24+.70*fold,.9*calm);
    pillow=mix(pillow,(.5-fold)*1.5+(n.r-.5)*.20,calm);
    // What hangs lower is darker. What lies higher is hardly lighter, or it stands in the grey like a scratch.
    float hang=fold-.5;
    n.gba=mix(n.gba,vec3(clamp(.5-hang*(hang>0.?1.9:.8)+(n.r-.5)*.22,0.,1.)),.92*calm);
  }
  float a=max((m.g-1.+u_deck.x)*1500.+pillow*330.,calm*500.);   // and no thin places the light comes through
  float top=u_deck.z*(.26+.74*sqrt(cell))*(.72+.56*m.a)+pillow*u_deck.z*.42;
  float under=90.-70.*cell-pillow*110.;
  float s=min(a,min((z-under)*1.5,(top-z)*1.5));
  // What it rains or snows from has thin places, but no gap.
  if(u_deck.x>CLOSED)s=max(s,min(z-50.,(.24+.28*cell)*u_deck.z+90.-z)+(n.g-.5)*70.);
  // Rags of cloud torn off below the base of a deck that rains.
  if(u_grain.z>0.)s=max(s,(n.r-.80+.10*m.a)*520.*u_grain.z-abs(z+70.)*.9);
  if(fine>0.&&s>-70.&&s<150.){
    vec3 d=textureLod(u_cloudDetail,vec3(at.xy,at.z+u_age.y)/DETAIL+n.gba*.10,max(0.,level-.6)).rgb;
    // Knobs belong to what is firm. On a veil they would stand like the holes of a lace.
    float firm=1.-.55*wispOf(m,n.gba);
    float knobs=(d.r-.5)*85.+((d.g-.5)*50.+(d.b-.5)*26.)*firm;
    if(fine>1.){
      vec3 e=textureLod(u_cloudDetail,vec3(at.xy,at.z+u_age.y).yzx/171.+d*.07,0.).rgb;
      knobs+=((e.r-.5)*24.+(e.g-.5)*15.)*firm;
    }
    // Tops boil in round knobs, the underside frays. Thin cloud has small ones, and no crumb of it hangs free.
    s+=knobs*u_grain.y*(smoothstep(0.,140.,z)*1.35-.35)*min(1.,u_deck.z/480.)*smoothstep(-80.,20.,s)-12.;
  }
  return vec4(s,n.gba);
}
float droplets(float s,float z,float wisp){
  return u_grain.x*smoothstep(0.,mix(46.,190.,wisp),s)*mix(.62,1.15,smoothstep(0.,450.,z));
}
// Droplets between a place in the deck and the sun, as an optical depth.
float sunward(vec3 at,float level){
  float sum=0.,far=0.,span=22.;
  vec3 dir=normalize(vec3(u_paintSun.xy,max(u_paintSun.z,.13)));
  for(int i=0;i<6;i++){
    vec3 p=at+dir*(far+span*.5);
    float z=p.z-u_deck.y;
    if(z<-160.||z>u_deck.z*1.5)break;
    vec4 m=weatherAt(p.xy,0.);
    // Each sample stands for a ball as wide as its stride, so that shade never comes in steps.
    float wide=span*.55+24.;
    if(roomAt(m,z)>-wide)sum+=u_grain.x*smoothstep(-wide,wide,cloudAt(p,m,z,level+float(i)*.4,i<3?1.:0.,20.).x)*span;
    far+=span;span*=1.9;
  }
  return sum;
}

vec4 paintClouds(vec3 dir,float mu,float r0,float facing,float ice){
  float t0=toShell(r0,mu,u_deck.y-150.*u_grain.z-u_paintEye.z),t1=toShell(r0,mu,u_deck.y+u_deck.z*1.45-u_paintEye.z);
  float t=t0,through=1.,sun=0.,sky=0.;
  // Two lobes: light mostly goes on ahead, some comes back. Each bounce blunts both.
  float ahead=mix(lobe(facing,-.18),lobe(facing,.72),.52);
  float ahead2=mix(lobe(facing,-.10),lobe(facing,.36),.52);
  float ahead3=mix(1.,lobe(facing,.15),.5);
  float level=max(0.,log2(t0*u_paintEye.w/64.)),outside=t0,fine=t0*u_paintEye.w<11.?2.:1.;
  bool within=false;
  // What one texel spans there; what passes by so near still covers a part of it.
  float edge=0.,texel=u_paintEye.w;
  t+=speck(gl_FragCoord.xy)*clamp(t0*STRIDE,12.,90.)*.35;
  for(int i=0;i<150;i++){
    // A sheet goes on to the horizon and a little below it, or the open sky shows there as a bright line.
    if(t>=t1||through<.012||t>150000.+60000.*u_deck.w)break;
    float rise=u_paintEye.z+heightOf(r0,mu,t),z=rise-u_deck.y,grain=t*texel;
    vec3 at=vec3(u_paintEye.xy+dir.xy*t,rise);
    // Rags hang everywhere just below a deck that rains: longer strides, or a low ray spends all of them there
    // and never comes to the deck. A veil that stops little needs few.
    float step=max(clamp(t*STRIDE,12.,260.)*(1.+.025*u_grain.z*float(i)),.12/u_grain.x);
    vec4 m=weatherAt(at.xy,max(0.,level-1.));
    float room=roomAt(m,z);
    if(room<=0.){outside=t;within=false;edge=0.;t+=max(step,-room*.8);continue;}
    vec4 found=cloudAt(at,m,z,level,fine,grain);
    // The skin of a firm cloud covers half of a texel it runs through. A veil begins with nothing.
    float a=0.,stride=step,wisp=wispOf(m,found.yzw),skin=.5*(1.-wisp)*smoothstep(5.,26.,grain);
    if(found.x<=0.){
      outside=t;within=false;
      stride=max(skin>.02&&i<90?min(step,1.2*grain):step,-found.x*.42);
      float near=skin*clamp(1.+found.x/(1.4*grain),0.,1.);
      if(near<=edge){if(near<=0.)edge=0.;t+=stride;continue;}
      // It brushes past: the texel is covered in part.
      a=(near-edge)/(1.-edge);edge=near;
    }else if(!within){
      // The stride that came in has gone past the skin: go back to it, or the cloud shows the
      // strides as terraces.
      within=true;
      float near=outside,far=t;
      for(int j=0;j<3;j++){
        float mid=(near+far)*.5,up=u_paintEye.z+heightOf(r0,mu,mid);
        vec3 p=vec3(u_paintEye.xy+dir.xy*mid,up);
        if(cloudAt(p,weatherAt(p.xy,max(0.,level-1.)),up-u_deck.y,level,fine,grain).x>0.)far=mid;else near=mid;
      }
      stride=far+min(step,40.)*.3-t;
      a=max(0.,skin-edge)/(1.-edge);edge=max(edge,skin);
    }else a=1.-exp(-droplets(found.x,z,wisp)*step);
    float shade=sunward(at,level);
    // Hillaire and Wrenninge: every further bounce is weaker, spreads wider and is stopped less.
    float lit=ahead*exp(-shade)+.52*ahead2*exp(-shade*.36)+.30*ahead3*exp(-shade*.115)+.30/(1.+shade*.07);
    lit*=.55*(1.-.42*exp(-u_grain.x*smoothstep(0.,60.,found.x)*step*2.2));
    // The sky lights it from above, the bright ground a little from below. Creases stay dark.
    float crease=.60+.80*(found.y*.35+found.z*.35+found.w*.30);
    float open=mix(.56,1.,smoothstep(0.,u_deck.z*.7,z+found.x*.4))*crease*exp(-max(0.,found.x-90.)*.0016);
    sun+=through*a*lit;sky+=through*a*open;
    through*=1.-a;
    t+=stride;
  }
  float cover=1.-through;
  if(through<.03)cover=1.;
  sun/=max(1.-through,1.e-4);sky/=max(1.-through,1.e-4);
  return vec4(sqrt(clamp(sun/1.6,0.,1.))*cover,sqrt(clamp(sky,0.,1.))*cover,ice,cover);
}
// How much of the sun comes down through the deck to a place at sea level.
float paintShadow(vec2 place){
  vec3 dir=vec3(u_paintSun.xy,max(u_paintSun.z,.10));dir/=dir.z;
  float sum=0.,high=u_deck.z;
  for(int i=0;i<9;i++){
    float z=(float(i)+.5)/9.*high;
    vec3 at=vec3(place,0.)+dir*(u_deck.y+z);
    vec4 m=weatherAt(at.xy,0.);
    if(roomAt(m,z)>0.)sum+=droplets(cloudAt(at,m,z,1.,0.,20.).x,z,0.);
  }
  return exp(-sum*high/9.*.22);
}
`;
// ---- heaps of cumulus, from a computed field (cloud_field.js) ---------------------------------------------
export const HEAPS_GLSL=`
uniform sampler2D u_heapSun;   // the table of light, painted before with u_paintSun.w=2
const float TABLE_SIDE=${HEAP_TABLE.side}.;
const float TABLE_TILE=${HEAP_TABLE.tile}.;
const float TABLE_LAYER=HEAP_HIGH/${HEAP_TABLE.layers}.;
const float GLOW=1.90;         // what the camera opens for them
vec3 towardSun(){return normalize(vec3(u_paintSun.xy,max(u_paintSun.z,.05)));}
// x: droplets on the way to the sun as an optical depth, y: share of the sky's light.
vec2 heapTable(vec3 at){
  float layer=clamp((at.z-u_deck.y+HEAP_LOW)/TABLE_LAYER-.5,0.,30.999),k=floor(layer);
  vec2 q=fract(at.xy/HEAP_SIDE)*TABLE_SIDE+1.;
  vec4 t=textureLod(u_heapSun,(vec2(mod(k,8.),floor(k/8.))*TABLE_TILE+q)/vec2(TABLE_TILE*8.,TABLE_TILE*4.),0.);
  vec2 v=mix(t.rb,t.ga,layer-k);
  return vec2(exp2(v.x*7.)-1.,v.y);
}
float tableSun(vec3 at){
  vec3 dir=towardSun();
  float sum=0.,far=20.;
  // From skin to skin: a low sun shines through kilometres of gaps before it is lost.
  for(int i=0;i<44;i++){
    vec3 p=at+dir*far;float z=p.z-u_deck.y;
    if(z>HEAP_HIGH-HEAP_LOW||sum>90.)break;
    float s=heapBody(p,z,u_deck.x,0.).x-10.;
    if(s<-45.){far+=max(70.,-s-40.);continue;}
    // Of a low sun's light much comes round what stands far off: a small cloud in the shade of another is not a dark fleck.
    sum+=heapDroplets(1.e3,1.,z)*smoothstep(-45.,60.,s)*70.*mix(exp(-far/1100.),1.,smoothstep(.12,.42,u_paintSun.z));
    far+=70.;
  }
  return log2(1.+sum)/7.;
}
float tableSky(vec3 at){
  float light=0.,all=0.;
  for(int i=0;i<14;i++){
    float c=1.-1.72*(float(i)+.5)/14.,a=float(i)*2.399963,s=sqrt(1.-c*c);
    vec3 dir=vec3(s*cos(a),s*sin(a),c);
    float sum=0.,far=0.,span=70.;
    for(int j=0;j<6;j++){
      vec3 p=at+dir*(far+span*.5);float z=p.z-u_deck.y;
      if(z>HEAP_HIGH-HEAP_LOW||z<-HEAP_LOW)break;
      float wide=min(span*.45,130.)+20.;
      sum+=u_grain.x*smoothstep(-wide,wide,heapBody(p,z,u_deck.x,clamp(log2(span/96.),0.,2.)).x-14.)*span;
      far+=span;span*=1.5;
    }
    float w=c>0.?1.:.42;                 // the ground sends less back up than the sky sends down
    light+=w/(1.+.10*sum);all+=w;
  }
  return light/all;
}
// One layer of the table after the other, u_paintPart holding the layer and the texels it takes.
vec4 paintTable(){
  float cell=HEAP_SIDE/TABLE_SIDE;
  vec2 xy=(floor(v_textureCoordinates*TABLE_TILE)-.5)*cell;
  vec3 low=vec3(xy,u_deck.y+(u_paintPart.x+.5)*TABLE_LAYER-HEAP_LOW),high=low+vec3(0.,0.,TABLE_LAYER);
  return vec4(tableSun(low),tableSun(high),tableSky(low),tableSky(high));
}
// Droplets between a place and the sun: close by with the knobs, farther on from the table.
float heapShade(vec3 at,float grain){
  vec3 dir=towardSun();
  float sum=0.,far=0.,span=max(30.,grain*1.5),c;
  if(grain<30.)for(int i=0;i<2;i++){
    vec3 p=at+dir*(far+span*.5);float z=p.z-u_deck.y;
    vec2 body=heapBody(p,z,u_deck.x+heapWeather(p.xy),0.);
    float wide=span*.5+8.;
    if(body.x>-wide-90.)sum+=heapDroplets(1.e3,1.,z)*smoothstep(-wide,wide,heapSkin(p,z,body,max(grain,span*.4),false,c))*span;
    far+=span;span*=2.6;
  }
  return sum+heapTable(at+dir*(far+60.)).x;
}
// How much light turns towards the eye, in few terms fitted to light that was followed droplet by droplet through
// such a field: a share still bound ahead, one half spread, one that has lost its way, one that comes from all round.
vec4 paintClouds(vec3 dir,float mu,float r0,float facing,float ice){
  float t0=toShell(r0,mu,u_deck.y-60.-u_paintEye.z),t1=toShell(r0,mu,u_deck.y+HEAP_HIGH-HEAP_LOW-u_paintEye.z);
  t0=max(t0,u_deck.w*.7);
  float t=t0+speck(gl_FragCoord.xy)*clamp(t0*STRIDE,8.,60.),through=1.,sun=0.,sky=0.;
  float ahead=.127*(.9*lobe(facing,.85)+.1*lobe(facing,-.1)),spread=.209*lobe(facing,.6),around=.113*max(u_paintSun.z,0.);
  // What the last sun meets head on shines back at an eye that has the sun behind it.
  float front=.80*smoothstep(.35,-.85,facing)*(1.-smoothstep(.10,.42,u_paintSun.z));
  float shade=0.,open=0.;int inside=0;
  for(int i=0;i<200;i++){
    if(t>=t1||through<.02||t>150000.)break;
    float rise=u_paintEye.z+heightOf(r0,mu,t),z=rise-u_deck.y,grain=t*u_paintEye.w;
    vec3 at=vec3(u_paintEye.xy+dir.xy*t,rise);
    float step=clamp(t*STRIDE*.75,9.,190.)*(1.+.9*(1.-through));
    vec2 body=heapBody(at,z,u_deck.x+heapWeather(at.xy),max(0.,log2(grain/96.)));
    if(body.x<-95.){t+=max(step,(-body.x-85.)*.92);inside=0;continue;}
    // Far off a knob is less than a texel: the computed body alone is all there is to see.
    float crease=.55,s=body.x;
    if(grain<46.)s=mix(heapSkin(at,z,body,grain,grain<24.,crease),s,smoothstep(26.,46.,grain));
    if(s<=0.){t+=max(step*.6,-s*.6);inside=0;continue;}
    float a=1.-exp(-heapDroplets(s,body.y,z)*step*(u_deck.w>0.?smoothstep(.7*u_deck.w,u_deck.w,t):1.));
    // The light changes slowly from stride to stride: every other one looks it up.
    if((inside&1)==0){shade=heapShade(at,grain);open=heapTable(at).y;}
    inside++;
    float relief=mix(.64,1.04,smoothstep(-25.,370.,z))*mix(.84,1.,open);
    sun+=through*a*relief*(ahead*exp(-.5*shade)+(spread*exp(-.25*shade)+.117/(1.+.04*shade)+around*open)*(.60+.72*crease)+front*exp(-.22*shade)*(.18+1.05*crease));
    sky+=through*a*open*(.57+.61*crease)*mix(.76,1.,relief);
    through*=1.-a;
    t+=step;
  }
  float cover=1.-through;
  if(through<.03)cover=1.;
  sun*=GLOW/max(1.-through,1.e-4);sky/=max(1.-through,1.e-4);
  return vec4(sqrt(clamp(sun/1.6,0.,1.))*cover,sqrt(clamp(sky,0.,1.))*cover,ice,cover);
}
float paintShadow(vec2 place){
  vec3 dir=vec3(u_paintSun.xy,max(u_paintSun.z,.10));dir/=dir.z;
  float sum=0.;
  for(int i=0;i<12;i++){
    float z=(float(i)+.5)/12.*u_deck.z;
    vec3 at=vec3(place,0.)+dir*(u_deck.y+z);
    vec2 body=heapBody(at,z,u_deck.x+heapWeather(at.xy),0.);
    sum+=heapDroplets(body.x-10.,body.y,z);
  }
  return exp(-sum*u_deck.z/12.*.22);
}
`;
const MAIN_GLSL=`
vec4 paintSky(vec2 disc){
  float rim=dot(disc,disc);
  if(rim>1.08)return vec4(0.);
  float mu=pow(max(0.,1.-min(rim,1.)),${1/SKY_DISC_POWER})*${1+SKY_DISC_DIP}-${SKY_DISC_DIP};
  vec3 dir=vec3(disc*inversesqrt(max(rim,1.e-9))*sqrt(max(0.,1.-mu*mu)),mu);
  float r0=EARTH+u_paintEye.z,facing=dot(dir,u_paintSun.xyz),ice=iceAt(dir,mu,r0);
  if(u_grain.x<=0.||u_deck.w<=0.&&u_paintEye.z>u_deck.y-20.-150.*u_grain.z)return vec4(0.,0.,ice,0.);
  return paintClouds(dir,mu,r0,facing,ice);
}
void main(){
  vec2 place=u_paintPart.xy+v_textureCoordinates*u_paintPart.zw;
  float grain=(speck(gl_FragCoord.xy+11.7)-.5)/255.;
  if(u_paintSun.w>.5){out_FragColor=vec4(clamp(paintShadow(place)+grain,0.,1.));return;}
  vec4 c=paintSky(place);
  out_FragColor=clamp(c+vec4(grain)*step(.004,c),0.,1.);
}
`;
export const SHEET_PAINT_GLSL=COMMON_GLSL+SHEET_GLSL+MAIN_GLSL;
export const HEAPS_PAINT_GLSL=COMMON_GLSL+HEAP_BODY_GLSL+HEAPS_GLSL+MAIN_GLSL.replace('void main(){\n','void main(){\n  if(u_paintSun.w>1.5){out_FragColor=paintTable();return;}\n');
