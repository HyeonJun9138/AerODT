// Clouds as they lie under an eye that is kilometres over them: true small clouds and decks with their tops in the sun, their
// sides towards the eye and their shadows on the land, never a picture from a satellite.
//
// From below, the sky is a picture of all directions round the eye (sky_dome.js). From above it is a square of the same field
// of cloud, looked straight down on, that goes on for ever beside itself. It is painted into the room of the other picture by
// the same means, holds besides the light how high the top of each cloud is, and is read along the look like a relief.
//
// The map is there for its air routes. Over the city the clouds shrink and leave a gap, and it shows, whatever the weather.
import {CLOUD_FIELD_M} from './cloud_noise.js';
import {HEAP_BODY_GLSL,HEAP_VOLUME} from './cloud_field.js';
import {COMMON_GLSL,HEAPS_GLSL,SHEET_GLSL} from './cloud_shader.js';
import {EARTH_RADIUS_M} from './scene_look.js';

export const OVER_KEY='|over';
// Droplets (1/m) below which a sheet is a veil, and from which on it is a deck.
export const OVER_VEIL=Object.freeze([.004,.02]);
// Side of the square (m): two of the computed fields of heaps, or the map of the sheets.
export const overSide=form=>form==='heaps'?2*HEAP_VOLUME.side:CLOUD_FIELD_M;
// What the tops of a sheet reach, in its thickness.
export const SHEET_TOP=1.3;
// A tower is seen from the side as what it is, but its picture from above knows only its top: drawn as high as it is, it would
// stand there like a pillar.
export const HEAP_RELIEF=.52;
// A fog seen from above is a sheet that lies in the valleys: its floor and the height of its waves (m). Hills stand out of it.
export const FOG_SEA=Object.freeze({floor:-70,high:330});

const DITHER=`
  float grain=(speck(gl_FragCoord.xy+11.7)-.5)/255.;
  out_FragColor=clamp(c+vec4(grain)*step(.004,c.a),0.,1.);
}
`;
// Straight down through the deck. Light of the sun and of the sky (roots) and how high it is met (share of the deck), all three
// times the cover, and the cover. grain: metres of a texel.
export const HEAPS_OVER_GLSL=COMMON_GLSL+HEAP_BODY_GLSL+HEAPS_GLSL+`
const float SIDE=${overSide('heaps')}.;
// The broad weather of the sky from below (heapWeather), as one that goes on beside itself.
float broadWeather(vec2 at){return 26.*(sin(at.x*${(4*Math.PI/overSide('heaps')).toExponential(6)}+.7)+sin((at.y+at.x)*${(2*Math.PI/overSide('heaps')).toExponential(6)}+2.1));}
float overShade(vec3 at,float shift){
  vec3 dir=towardSun();
  float sum=0.,far=0.,span=42.;
  for(int i=0;i<3;i++){
    vec3 p=at+dir*(far+span*.5);float z=p.z-u_deck.y,wide=span*.5+10.;
    sum+=heapDroplets(1.e3,1.,z)*smoothstep(-wide,wide,heapBody(p,z,shift,0.).x-12.)*span;
    far+=span;span*=2.1;
  }
  return sum+heapTable(at+dir*(far+60.)).x;
}
vec4 paintOver(vec2 place,float grain){
  float high=u_deck.z,step=clamp(grain*.8,30.,70.),z=high,through=1.,sun=0.,sky=0.,tall=0.;
  float facing=-u_paintSun.z,ahead=.127*(.9*lobe(facing,.85)+.1*lobe(facing,-.1)),spread=.209*lobe(facing,.6),around=.113*max(u_paintSun.z,0.);
  float shift=u_deck.x+broadWeather(place),level=max(0.,log2(grain/96.));
  for(int i=0;i<110;i++){
    if(z<-60.||through<.02)break;
    vec3 at=vec3(place,u_deck.y+z);
    vec2 body=heapBody(at,z,shift,level);
    if(body.x<-95.){z-=max(step,(-body.x-85.)*.92);continue;}
    float crease=.55,s=heapSkin(at,z,body,grain,false,crease);
    if(s<=0.){z-=max(step*.5,-s*.6);continue;}
    float a=1.-exp(-heapDroplets(s,body.y,z)*step),shade=overShade(at,shift),open=heapTable(at).y;
    sun+=through*a*(ahead*exp(-.5*shade)+(spread*exp(-.25*shade)+.117/(1.+.04*shade)+around*open)*(.60+.72*crease));
    sky+=through*a*open*(.62+.62*crease);
    tall+=through*a*z/high;
    through*=1.-a;
    z-=step;
  }
  float cover=1.-through,all=max(cover,1.e-4);
  return vec4(sqrt(clamp(sun*GLOW/all/1.6,0.,1.))*cover,sqrt(clamp(sky/all,0.,1.))*cover,clamp(tall/all,0.,1.)*cover,cover);
}
void main(){
  if(u_paintSun.w<2.5){out_FragColor=paintTable();return;}
  vec4 c=paintOver(u_paintPart.xy+v_textureCoordinates*u_paintPart.zw,u_paintEye.w);`+DITHER;
export const SHEET_OVER_GLSL=COMMON_GLSL+SHEET_GLSL+`
vec4 paintOver(vec2 place,float grain){
  float level=max(0.,log2(grain/64.)),high=u_deck.z*${SHEET_TOP},step=high/38.,z=high-step*.5,through=1.,sun=0.,sky=0.,tall=0.;
  float facing=-u_paintSun.z;
  float ahead=mix(lobe(facing,-.18),lobe(facing,.72),.52),ahead2=mix(lobe(facing,-.10),lobe(facing,.36),.52),ahead3=mix(1.,lobe(facing,.15),.5);
  vec4 m=weatherAt(place,max(0.,level-1.));
  for(int i=0;i<44;i++){
    if(z<-150.||through<.02)break;
    float room=roomAt(m,z);
    if(room<=0.){z-=max(step,-room*.8);continue;}
    vec3 at=vec3(place,u_deck.y+z);
    vec4 found=cloudAt(at,m,z,level,1.,grain);
    if(found.x<=0.){z-=max(step*.6,-found.x*.42);continue;}
    float a=1.-exp(-droplets(found.x,z,wispOf(m,found.yzw))*step),shade=sunward(at,level);
    float lit=ahead*exp(-shade)+.52*ahead2*exp(-shade*.36)+.30*ahead3*exp(-shade*.115)+.30/(1.+shade*.07);
    lit*=.55*(1.-.42*exp(-u_grain.x*smoothstep(0.,60.,found.x)*step*2.2));
    float crease=.60+.80*(found.y*.35+found.z*.35+found.w*.30);
    sun+=through*a*lit;sky+=through*a*mix(.56,1.,smoothstep(0.,u_deck.z*.7,z+found.x*.4))*crease;
    tall+=through*a*z/high;
    through*=1.-a;
    z-=step;
  }
  float cover=1.-through,all=max(cover,1.e-4);
  return vec4(sqrt(clamp(sun/all/1.6,0.,1.))*cover,sqrt(clamp(sky/all,0.,1.))*cover,clamp(tall/all,0.,1.)*cover,cover);
}
void main(){
  vec4 c=paintOver(u_paintPart.xy+v_textureCoordinates*u_paintPart.zw,u_paintEye.w);`+DITHER;

// Where the square and its two smaller copies for what is far lie in a slot of the sky's texture, and the pieces it is painted
// in. A rim one texel wide carries on round the edge, so that nothing is seen of a seam.
export function overPieces(layout,slot,side,tile=256){
  const pieces=[];
  for(const [size,[x,y]] of [[layout.disc,layout.sky(slot)],[layout.shade,layout.shadeAt(slot)],[layout.small,layout.smallAt(slot)]]){
    const cell=side/(size-2);
    for(let j=0;j<size;j+=tile)for(let i=0;i<size;i+=tile){
      const span=Math.min(tile,size);
      pieces.push({x:x+i,y:y+j,size:span,left:(i-1)*cell,low:(j-1)*cell,step:span*cell,grain:cell,cost:(span/128)**2*.8});
    }
  }
  return pieces;
}
// The air routes the clouds make room for: middle, and how far to the east and to the north they go (m).
const ROUTES=[{longitude:126.86,latitude:37.545,east:38000,north:19000},{longitude:129.27,latitude:35.50,east:26000,north:30000}];
const RAD=Math.PI/180;
export function openingAt({longitude,latitude}){
  let best=null,least=Infinity;
  for(const r of ROUTES){
    const north=(r.latitude*RAD-latitude)*EARTH_RADIUS_M,east=(r.longitude*RAD-longitude)*EARTH_RADIUS_M*Math.cos(latitude),far=Math.hypot(east,north);
    if(far<least){least=far;best={x:east,y:north,east:r.east,north:r.north};}
  }
  return best;
}

// Needs what the sky brings (sky_dome_shader.js: u_skyDome, u_domeSize, u_domeLight, cloudColor) and u_east, u_north, EARTH.
export const CLOUDS_ABOVE_GLSL=`
uniform vec4 u_over;       // where the eye stands on the square (m, several squares long), side of the square, how much of it shows
uniform vec4 u_overSpan;   // metres across the two independent cloud fields, whether a pixel is looked at more than once
uniform vec4 u_overDeck;   // floor of the deck (m), how high it is, weights of the two pictures
uniform vec4 u_overOpen;   // middle of the gap over the routes east and north of the eye (m), one over how far it goes each way (1/m)
uniform vec4 u_overSun;    // how wide open the gap is, share of the land under cloud, how much of the sun a cloud takes from the land, how dark it hangs
vec4 overSlot(vec2 f,float slot,float level){
  float disc=u_domeSize.z,side=level<.5?disc:level<1.5?u_domeSize.w:128.;
  vec2 corner=vec2(slot*disc,0.)+(level<.5?vec2(0.):vec2(level<1.5?0.:u_domeSize.w,disc));
  return textureLod(u_skyDome,(corner+1.+f*(side-2.))*u_domeSize.xy,0.);
}
// The cloud at a place east and north of the eye (m), as far as it stays. Where it has to go, it shrinks to its summits first,
// and they sink: what is left of a tower is a small cloud and no pillar, which a look would find on some steps only.
vec4 overAt(vec2 way,float level){
  vec2 at=u_over.xy+way;
  vec4 c=vec4(0.);
  if(u_overDeck.z>0.)c+=u_overDeck.z*overSlot(fract(at/u_overSpan.x),0.,level);
  if(u_overDeck.w>0.)c+=u_overDeck.w*overSlot(fract(at/u_overSpan.y),1.,level);
  if(c.a<.004)return vec4(0.);
  // A small one is not as high as it is wide, and the shoulders of a large one are round.
  c.b*=mix(.42,1.,smoothstep(.25,1.,c.a));
  vec2 off=(way-u_overOpen.xy)*u_overOpen.zw;
  // Two squares side by side are not the same either: clouds gather here and leave the land clear there.
  vec2 turn=at*(6.2831853/${CLOUD_FIELD_M}.);
  float broad=.5+.25*(sin(turn.x*.25+turn.y*.5+.7)+sin(turn.y*.25-turn.x*.75+2.1));
  // The rim of the gap has bays and capes as a real one has.
  float bays=.13*sin(turn.x*2.+turn.y+.4)+.10*sin(turn.y*3.-turn.x*2.+1.9)+.07*sin(turn.x*5.+turn.y*3.);
  float low=1.35*u_overSun.x*(1.-smoothstep(.62,1.5,length(off)+.24*(broad-.5)+bays))+.95*smoothstep(.25,.85,broad)*(1.-smoothstep(.25,.9,u_overSun.y));
  float stays=smoothstep(low-.30,low+.04,c.b/c.a);
  c.b=max(.06*c.a,c.b-.75*max(0.,low)*c.a);
  return c*stays;
}
// Whether a height (share of the deck) lies inside a cloud whose rim is thin and whose middle goes down to the floor. The
// underside only ever falls from the rim inwards, for some looks would find a way through under an arch, and no cloud is
// thinner than a step of a look is deep.
bool within(vec4 c,float z,float step){float top=c.b/max(c.a,.004);return c.a>.04&&z<=top&&z>=top*(1.-smoothstep(.02,.42,c.a))-step;}
// The deck along a look from above: light and cover as in the painted sky, reach: how far off it is met. d: where the land is.
vec4 cloudsBelow(vec3 ray,float mu,float h0,float d,out float reach){
  float r=EARTH+h0,over=h0-u_overDeck.x-u_overDeck.y,q=mu*mu-2.*over/r;
  reach=0.;
  if(mu>=0.||over<=0.||q<=0.)return vec4(0.);
  float near=2.*over/(sqrt(q)-mu);
  if(near>=d)return vec4(0.);
  float low=over+u_overDeck.y,p=mu*mu-2.*low/r,last=min(d,p>0.?2.*low/(sqrt(p)-mu):near*1.7);
  vec2 way=vec2(dot(ray,u_east),dot(ray,u_north));
  // The shape is taken from the smaller pictures: tops round like those of heaps, and no texel stands up as a splinter.
  float cell=u_over.z/u_domeSize.w,wide=2.*near/(czm_viewport.w*czm_projection[1][1]),grain=max(wide,wide/sqrt(q)*.28);
  float level=grain>1.5*cell?2.:1.,size=level<1.5?cell:u_over.z/126.;
  // By night they are dim shapes over the lamps, and half as many steps find them.
  float steps=clamp((last-near)/(1.5*size),10.,18.)*(u_sun.z<.001?.5:1.),t=near,before=near,z=1.;
  vec4 body=vec4(0.),brim=vec4(0.);
  // A look that only just misses a cloud goes through the mist about it: without that a rim is cut out in steps of one pixel.
  float mist=1.5*wide+45.,miss=mist,brimAt=near,brimZ=1.;
  bool met=false;
  for(float i=1.;i<=18.;i++){
    if(i>steps+.99)break;
    before=t;t=mix(near,last,min(1.,i/steps));
    z=(h0+mu*t+t*t*.5/r-u_overDeck.x)/u_overDeck.y;
    body=overAt(way*t,level);
    if(within(body,z,1./steps)){met=true;break;}
    if(body.a>.04){
      float crest=body.b/body.a,off=max(z-crest,crest*(1.-smoothstep(.02,.42,body.a))-1./steps-z)*u_overDeck.y;
      if(off<miss){miss=off;brim=body;brimAt=t;brimZ=min(z,crest);}
    }
  }
  vec4 seen=vec4(0.);
  float share=1.;
  if(!met&&miss<mist){share=1.-smoothstep(0.,mist,miss);body=brim;t=before=brimAt;z=brimZ;}
  if(met||share<1.){
    if(met)for(int i=0;i<4;i++){
      float mid=.5*(before+t),high=(h0+mu*mid+mid*mid*.5/r-u_overDeck.x)/u_overDeck.y;
      vec4 c=overAt(way*mid,level);
      if(within(c,high,1./steps)){t=mid;z=high;body=c;}else before=mid;
    }
    // Which way the skin looks there: the tops up, the sides at the eye.
    vec2 at=way*t;
    float top=smoothstep(.45,.95,z*body.a/max(body.b,.004)),lie=u_overDeck.y/size;
    vec3 skin=normalize(vec3((body.b-vec2(overAt(at+vec2(size,0.),level).b,overAt(at+vec2(0.,size),level).b))*lie,1.));
    skin=normalize(mix(vec3(-way,.35),skin,top));
    vec3 sunward=normalize(vec3(u_domeLight.xy,1.));
    float lit=dot(skin,sunward),low=1.-smoothstep(.12,.5,sunward.z);
    vec4 fine=overAt(at,level-1.);
    vec2 light=mix(body.rg/body.a,fine.rg/max(fine.a,.05),top*smoothstep(.3,.8,fine.a)*(1.-smoothstep(.9,1.8,grain/(size*.34))));
    // The foot of a cloud stands in the shade of its own top.
    // The last sun reaches the tops long after it has left the land, and all of a cloud shines with it.
    light.x*=sqrt(clamp(.42+.72*lit+low*(.55+.9*lit),.22,2.4));
    light*=mix(.66,1.,smoothstep(0.,.85,z*body.a/max(body.b,.004)))*(1.-.26*u_overSun.w);
    seen.a=smoothstep(.04,.55,body.a)*share;
    seen.rg=light*seen.a;
  }
  reach=t;
  // Towards the horizon the gaps close up behind each other.
  float even=smoothstep(500.,2400.,grain);
  if(even>0.){
    float all=1.-pow(max(0.,1.-min(.97,.7*u_overSun.y)),1.+.22/max(.05,sqrt(q)));
    seen=mix(seen,vec4(.62*all,.92*all,0.,all),even);
    reach=mix(t,near,even);
  }
  // Fog on a slope thins out on it.
  seen*=1.-exp(-max(0.,d-reach)*.004);
  return seen;
}
// The same for the whole of a pixel. From the height of a map a far cloud is a few pixels wide and one or two high: a single
// look finds it or does not, and a sky of small clouds is a heap of squares. Two looks tell the open land and the middle of
// a cloud; where they do not agree two more are taken. A machine on the light setting takes one.
vec4 cloudsBelowPixel(vec3 ray,float mu,float h0,float d,out float reach){
  float pixel=u_overSpan.z*2./(czm_viewport.w*czm_projection[1][1]),looks=mix(1.,4.,u_overSpan.z),n=0.,far=0.,at;
  vec3 up=cross(u_east,u_north),side=normalize(cross(ray,up)),lift=cross(side,ray);
  vec4 sum=vec4(0.),last=vec4(0.);
  vec2 off=pixel*vec2(.125,.375);
  // One call in a loop: written out four times it would take the driver far longer to prepare.
  for(int i=0;i<4;i++){
    if(n>=looks)break;
    vec3 one=normalize(ray+side*off.x+lift*off.y);
    vec4 c=cloudsBelow(one,dot(one,up),h0,d,at);
    sum+=c;far+=at*c.a;n+=1.;
    if(i==1&&abs(c.a-last.a)<=.06&&abs(c.r-last.r)+abs(c.g-last.g)<=.12)break;
    last=c;off=i==1?pixel*vec2(.375,-.125):-off;
  }
  reach=far/max(sum.a,1.e-4);
  return sum/n;
}
// How much of the sun is left on the land at a place, h1 metres high.
float underClouds(vec2 way,float h1,float grain){
  if(u_overSun.z<=0.)return 1.;
  float level=grain>2.4*u_over.z/u_domeSize.z?1.:0.;
  vec4 c=overAt(way+u_domeLight.xy*max(0.,u_overDeck.x+.35*u_overDeck.y-h1),level);
  return 1.-u_overSun.z*smoothstep(.03,.75,c.a);
}
`;
