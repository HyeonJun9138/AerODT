// What open water looks like: a dull green-brown body under a surface that mirrors the sky, tilted by
// waves of every size. A wave that a pixel can still show is drawn as a tilt. One it cannot is counted
// as roughness, which spreads the sun's path and dulls the mirror, so water keeps its brightness and
// its glitter to the horizon and nothing in it flickers. Light is added as light (the square of the
// picture's own values), which is what makes a mirror of two parts in a hundred look like one.
//
// The waves come from u_detailMap (detail_map.js), whose tilt varies by WAVE_TILT and which loses it
// by waveKept() as a pixel grows. On the sea and on lakes they run with the wind, on a river with the
// current. A river turns, and a pattern carried round a bend tears: so there are WATER_WAYS headings, every
// pattern runs straight on along one of them for ever, and a pixel takes the two next to its own current.
// Nothing stretches and nothing has to start again.
//
// From the air a current of a metre a second is lost in a pixel, and what one sees of a river that runs
// are its streaks, boils and slicks. They come in sizes that follow the pixel, each size with a speed of
// its own that is as many of its widths a second as the next one's: the smallest run with the true
// current, the largest fast enough to be seen going by from the height at which they are looked at.
import {WATER_WAKE_GLSL} from './water_wakes.js';
import {DETAIL_MAP_SIZE} from './detail_map.js';
import {handheld} from './memory_class.js';

// Low over a river a pixel covers ten times as much of it along the glance as across. A map read as if it covered a
// square there gives every row of pixels another wave, and the river flickers with each turn of the view. So the card
// reads it over the whole of the long pixel (detail_map.js lets it take up to eight places), except on a phone.
const LONG=!handheld();

// What the water shows of the far bank goes by as the image of it does, which lies as deep below the surface as the bank
// stands behind it. The pass that carries the pictures before on (steady_picture.js) is told how far that is by the opacity
// of the pixel, which nothing else reads after this one: 4 m at the first, twice as far with every so much more of it.
export const MIRRORED_FROM_M=4,MIRRORED_AT=.04,MIRRORED_STEP=.036,MIRRORED_BELOW=.42;

export const WAVE_TILT=.156;
export const WATER_WAYS=20;
// Metres one repeat of the smallest pattern covers, and how many metres it runs in a second for each of them.
export const RUN_SMALLEST_M=58;
export const RUN_PACE=.021;
export const WATER_SURFACE_GLSL=`
// What of the surface is left of this pixel once: tilt east and north, tilt too fine to draw
// (its variance), and the wind on this patch of water (1 is usual).
vec4 waterWaves=vec4(0.,0.,.012,1.);
float waterRough=.012;            // the variance of all its tilt, drawn or not
float waveKept(float repeatM,float pixel){return 1./(1.+max(0.,pixel*512./repeatM-1.)*.125);}
${LONG?`mat2 waterFoot=mat2(1.,0.,0.,1.);  // what a pixel covers of the water, across the glance and along it, metres
mat2 waterTurn=mat2(1.,0.,0.,1.);  // from the ground's axes to those of the pattern being read
vec4 detailOver(vec2 metres,float repeatM,mat2 turn,float least){
  vec2 a=turn*waterFoot[0]/repeatM,b=turn*waterFoot[1]/repeatM;
  least/=repeatM;
  return textureGrad(u_detailMap,metres/repeatM,a*max(1.,least/max(length(a),1.e-6)),b*max(1.,least/max(length(b),1.e-6)));
}
`:''}// The tilt of one size of wave, in units of its own usual tilt. Read a little finer than a pixel: the
// skin of the water is what tells it from painted ground.
vec2 waveTilt(vec2 metres,float repeatM,float pixel,mat2 turn){
  return (${LONG?'detailOver(metres,repeatM,transpose(turn)*waterTurn,0.)':'detailAt(metres,repeatM,pixel*.7)'}.rg-.5)*vec2(${(1/WAVE_TILT).toFixed(3)},8.2);
}
// What the current has drawn on the water, of one size and along one heading: x lines of smoother
// (positive) and rougher water, y the boils and eddies that drift with them, a little slower, push the lines
// aside and gather them. In units of their own usual height.
vec2 waterRun(vec2 q,float repeatM,float pixel,float time){
  q.x-=time*repeatM*${RUN_PACE};
  float broad=repeatM*1.7,eddy=q.x+time*repeatM*${(RUN_PACE*.18).toFixed(5)};
  vec2 at=vec2(.31*eddy+.17*q.y,q.y)+broad*vec2(.31,.57);
  float boil=(${LONG?'detailOver(at,broad,mat2(.31,0.,.17,1.)*waterTurn,broad*.026)':'detailAt(at,broad,max(pixel,broad*.026))'}.a-.547)*5.;
  q.y+=repeatM*.015*boil;
  // Every line leans a little against its map, so that the next repeat across the river is another one.
  at=vec2(.17*q.x+.31*q.y,q.y);
  float line=(${LONG?'detailOver(at,repeatM,mat2(.17,0.,.31,1.)*waterTurn,repeatM*.0062)':'detailAt(at,repeatM,max(pixel,repeatM*.0062))'}.g-.5)*10.5;
  return vec2(line*(1.+.30*boil),boil);
}
vec2 waterDrift=vec2(0.);         // the two for this pixel, about -1.5 to 1.5
float waterBehind=0.;             // how far behind the water stands what it shows here, metres (0: the sky)
float waterTold(float opacity){
  return waterBehind>0.?${MIRRORED_AT}+${MIRRORED_STEP}*clamp(log2(waterBehind/${MIRRORED_FROM_M}.),0.,10.):max(opacity,${MIRRORED_BELOW+.01});
}
vec4 waterFoam=vec4(0.);          // of a ship's wake: white water, churned water, how much it stills the ripples
// Waves of one heading: ripples of half a metre, chop of two or three metres, waves of ten.
vec2 waterChop(vec2 p,float time,vec3 kept,float ample,float pixel){
  const mat2 a=mat2(.97,.24,-.24,.97),b=mat2(.93,-.37,.37,.93),c=mat2(.98,.17,-.17,.98);
  vec2 tilt=vec2(0.);
  if(kept.x>.12)tilt+=.62*waveTilt(p-vec2(time*1.15,0.),3.1,pixel,mat2(1.));
  if(kept.y>.12)tilt+=.47*(waveTilt(p*a-vec2(time*2.1,time*.21),13.,pixel,a)
    +waveTilt(p*b-vec2(time*2.,0.)+vec2(5.7,2.9),17.3,pixel,b));
  if(kept.z>.08&&ample>0.)tilt+=ample*waveTilt(p*c-vec2(time*4.,0.),53.,pixel,c)*.42;
  return tilt;
}
${WATER_WAKE_GLSL}
// The water that runs along one heading: its waves, and of what the current draws the two sizes next to the one
// that is right here. Written out and not as a loop: the driver takes twice as long over a loop.
void waterWay(vec2 site,vec2 to,float heading,float share,float time,vec3 kept,float ample,float pixel,float low,float next,float shown,inout vec2 tilt){
  if(share>.01){
    mat2 frame=mat2(to,vec2(-to.y,to.x));
    ${LONG?'waterTurn=transpose(frame);':''}
    vec2 p=site*frame+vec2(311.,127.)*heading;
    tilt+=share*(frame*waterChop(p,time,kept,ample,pixel));
    if(shown>0.){
      float repeatM=${RUN_SMALLEST_M}.*exp2(low);
      p+=vec2(431.,-977.)*low;
      if(next<.99)waterDrift+=share*(1.-next)*waterRun(p,repeatM,pixel,time);
      if(next>.01)waterDrift+=share*next*waterRun(p+vec2(431.,-977.),2.*repeatM,pixel,time);
    }
  }
}
void waterMotion(vec2 site,float pixel,float d,vec4 here,float shallows){
  float time=u_view.z*u_streetMotion,wind=length(u_climate.zw);
  vec2 axis=wind>.08?u_climate.zw/wind:vec2(.89,-.456);
  // Gusts lie on the water in patches drawn out along the wind and travel with it, across the river as
  // well. Near a bank and on a narrow stream the wind does not reach the water as it does in the open.
  vec2 gustAt=site*mat2(axis,vec2(-axis.y,axis.x))-vec2(time*(.75*wind+.4),0.);
  float gust=.62*(detailAt(gustAt*vec2(.42,1.),980.,max(pixel,8.)).b-.5)*7.5;
  float ample=clamp(2.*u_waterCells.w-1.,0.,1.);      // what only a screen with time to spare is given
  float open=.42+.58*smoothstep(3.,75.,here.x);
  float force=clamp(1.+.85*gust,.14,2.8)*open;
  float energy=(.0017+.0019*min(wind,14.))*force+.0045*u_weather.z;
  float speed=length(here.yz),runs=smoothstep(.05,.30,speed);
  // The two headings next to the current's, and the wind's own where nothing runs.
  const float wedge=6.2831853/${WATER_WAYS}.;
  float turn=runs>0.?atan(here.z,here.y)/wedge:0.,first=floor(turn),part=smoothstep(.22,.78,turn-first);
  vec3 shares=vec3(runs*vec2(1.-part,part),1.-runs);
  // The size of streak whose lines are some ten pixels wide in a picture 1080 lines high, and the next one.
  // Beside a bank they are finer, and so run slower.
  float line=max(pixel*czm_viewport.w/1080.,.05);
  float size=clamp(log2(line*${(330/RUN_SMALLEST_M).toFixed(3)})-1.1*exp(-max(0.,here.x)/(7.+16.*line)),0.,6.);
  float low=floor(size),next=smoothstep(.2,.8,size-low),shownRuns=runs*(1.-smoothstep(20.,34.,pixel));
  vec3 kept=vec3(waveKept(3.1,pixel),waveKept(13.,pixel),waveKept(53.,pixel));
  vec2 tilt=vec2(0.);
  waterDrift=vec2(0.);
  waterWay(site,vec2(cos(first*wedge),sin(first*wedge)),mod(first,${WATER_WAYS}.),shares.x,time,kept,ample,pixel,low,next,shownRuns,tilt);
  waterWay(site,vec2(cos((first+1.)*wedge),sin((first+1.)*wedge)),mod(first+1.,${WATER_WAYS}.),shares.y,time,kept,ample,pixel,low,next,shownRuns,tilt);
  if(shares.z>.01){
    mat2 frame=mat2(axis,vec2(-axis.y,axis.x));
    ${LONG?'waterTurn=transpose(frame);':''}
    tilt+=shares.z*(frame*waterChop(site*frame,time,kept,ample,pixel));
  }
  // Two that do not know of each other take from each other's contrast where they meet.
  float even=inversesqrt(dot(shares,shares));
  tilt*=even;
  waterDrift*=even*shownRuns*inversesqrt(1.-2.*next*(1.-next));
  waterDrift.x*=mix(.55,.9,smoothstep(0.,2.2,size));      // close by, waves tell of the current more than lines do
  energy*=clamp(1.-.26*waterDrift.x-.16*waterDrift.y,.5,1.6);
  kept*=step(vec3(.12,.12,.08),kept)*vec3(1.,1.,ample);
  float drawn=dot(vec3(.385,.436,.176),kept*kept);
  tilt*=sqrt(energy*.5);
  if(u_weather.z>.02&&pixel<.05){
    // A drop leaves a ring that widens and dies. Two layers of them, each cell with its own moment.
    for(int i=0;i<2;i++){
      vec2 cell=site*(i==0?1.7:2.6)+float(i)*17.3,id=floor(cell);
      float own=hash(id),age=fract(time*(1.15+.4*own)+own*7.);
      vec2 off=fract(cell)-.5-.28*(vec2(own,hash(id+31.7))-.5);
      float r=length(off),front=age*.42;
      float ring=exp(-pow((r-front)*26.,2.))*(1.-age)*step(own,.25+.75*u_weather.z);
      tilt+=off/max(r,.02)*sin((r-front)*62.)*ring*.42*(1.-smoothstep(.02,.05,pixel));
    }
  }
  waterWaves=vec4(tilt,max(.0007,energy*(1.-drawn)),force);waterRough=max(.0007,energy);
  waterFoam=vec4(0.);
  if(pixel<9.&&dot(u_wakes[0].zw,u_wakes[0].zw)>0.){
    shipWakes(site,pixel);
    waterWaves.xy*=1.-.5*waterFoam.z;waterWaves.z*=1.-.45*waterFoam.z;
  }
}
// Where a mirrored light is read in steps the waves move the steps, a crest as one: a grain of its own
// for every pixel would lie on the water as a screen of dots.
float waterStir(vec2 ahead){
  float grain=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))-.5;
  float slope=14.*dot(waterWaves.xy,ahead);
  return .84*slope/(1.+2.*abs(slope))+.16*grain;
}
float waterFresnel(float facing,float sigma){
  return .02+.98*pow(1.-facing,5.*exp(-2.69*sigma))/(1.+22.7*pow(sigma,1.5));
}

// The sun's path is made of single facets that flash for half a second. Each patch of water a little
// larger than a pixel has a moment of its own; together they are as bright as ever.
float waterFacet(vec2 site,float size,float time){
  vec2 cell=site/size,id=floor(cell),f=cell-id-.5;
  float own=textureLod(u_detailMap,(id+.5)/${DETAIL_MAP_SIZE}.,0.).b*7.;
  float flash=max(0.,sin(time*(1.9+fract(own*3.1))+own*61.));
  flash*=flash;flash*=flash;
  return flash*flash*9.9*max(0.,1.-1.6*dot(f,f));
}
float waterTwinkle(vec2 site,float pixel){
  float size=log2(max(pixel,.03)*2.6),low=floor(size),time=u_view.z*u_streetMotion;
  return mix(waterFacet(site,exp2(low),time),waterFacet(site+13.7,exp2(low+1.),time),smoothstep(.25,.75,size-low));
}

// The far bank, its buildings and the bridges in the water, from the finished picture. The ray the
// calm surface sends up is followed in a dozen growing steps over the frame's own depth, straight
// from the logarithm it is kept as. Fewer and longer steps would end short of the towers a kilometre
// off and pass over a thin bank. What is not in the picture leaves the sky where it is.
float waterDepth(vec2 uv){
  float raw=textureLod(depthTexture,uv,0.).r;
#ifdef LOG_DEPTH
  return exp2(raw*czm_log2FarDepthFromNearPlusOne)-1.+czm_currentFrustum.x;
#else
  vec4 q=czm_windowToEyeCoordinates(uv*czm_viewport.zw,raw);
  return -q.z/q.w;
#endif
}
// The scene was drawn over the photograph of the river, which is nearly black: the rim of a crown or of a bridge
// that stands before the water has taken some of that dark, and stood out in a black outline. It takes the
// colour of its own inner side instead.
vec3 rimBeforeWater(vec3 color,vec3 ray,float d){
  // Breakwaters and quays took the green of the sea they were photographed in. They are of stone.
  if(waterHere.x>-45.&&waterHere.x<250.&&dot(waterHere.yz,waterHere.yz)<.0025){
    float green=smoothstep(1.25,1.5,color.g/max(color.r,.02))*smoothstep(1.02,1.18,color.b/max(color.r,.02));
    if(green>0.)color=mix(color,dot(color,vec3(.3,.5,.2))*vec3(1.02,1.,.95),.85*green*(1.-smoothstep(.9,.97,color.b/max(color.g,.02))));
  }
  if(u_waterEye.z<=0.||waterHere.x<-62.||d>2400.)return color;
  vec2 uv=v_textureCoordinates,px=1./czm_viewport.zw,to=vec2(0.);
  float own=waterDepth(uv),last=own+max(2.5,.03*own);
  for(int i=0;i<4;i++){
    vec2 step_=i==0?vec2(px.x,0.):i==1?vec2(-px.x,0.):i==2?vec2(0.,px.y):vec2(0.,-px.y);
    float there=waterDepth(uv+step_);
    if(there>last){last=there;to=step_;}
  }
  if(to==vec2(0.))return color;
  vec4 kept=waterHere;
  float level,have=waterMap(waterMetres(ray*(d*last/own)),level),bank=waterHere.x;
  waterHere=kept;
  if(have<.5||bank<0.)return color;
  const vec3 y=vec3(.2126,.7152,.0722);
  vec3 a=textureLod(colorTexture,uv-to,0.).rgb,b=textureLod(colorTexture,uv-2.*to,0.).rgb;
  vec3 inner=dot(a,y)>dot(b,y)?a:b;
  return mix(color,inner,.9*smoothstep(1.,1.25,dot(inner,y)/max(dot(color,y),.004)));
}
vec3 waterMirror(vec3 ec,vec3 r,float d,float sigma,vec3 haze,out float seen){
  seen=0.;
  vec4 from=czm_projection*vec4(ec,1.),to=czm_projection*vec4(czm_viewRotation*r,0.);
  float last=0.,at=max(5.,.03*d),hit=0.,behind=0.,start=from.w*.985-1.;
  vec2 uv=vec2(0.);
  for(int i=0;i<13;i++){
    vec4 clip=from+at*to;
    if(clip.w<=1.)break;
    vec2 place=.5+.5*clip.xy/clip.w,edge=min(place,1.-place);
    if(min(edge.x,edge.y)<.002)break;
    // What stands nearer than the water itself, a crown on this bank, is before it and not in it.
    float there=waterDepth(place);
    behind=clip.w-there;
    if(behind>0.&&behind<30.+1.3*(at-last)&&there>start){hit=at;uv=place;break;}
    last=at;at=at*1.43+5.;
    if(at>3600.)break;
  }
  if(hit==0.)return vec3(0.);
  for(int i=0;i<4;i++){           // halves the last step down to where it is met
    float middle=.5*(last+hit);
    vec4 clip=from+middle*to;
    vec2 place=.5+.5*clip.xy/clip.w;
    float there=waterDepth(place),gap=clip.w-there;
    if(gap>0.&&there>start){hit=middle;uv=place;behind=gap;}else last=middle;
  }
  // A ray that has only gone behind something, over it or past its side, has not met it.
  if(behind>7.+.05*hit)return vec3(0.);
  vec2 edge=min(uv,1.-uv);
  seen=smoothstep(.002,.06,min(edge.x,edge.y));
  waterBehind=hit;
${LONG?`  // Waves draw a mirrored light out up and down, more the further it stands behind them, and a little to the sides:
  // read close enough together that nothing is seen twice, and from two rows, one beside the other.
  float blur=clamp(.46*sigma*czm_projection[1][1]*hit/(hit+d),1.5/czm_viewport.w,.034),side=.10*blur*czm_viewport.w/czm_viewport.z;
  vec3 sum=vec3(0.);
  for(int i=-8;i<=8;i++){
    float t=float(i)*.125;
    vec3 c=textureLod(colorTexture,clamp(uv+vec2((i&1)==0?side:-side,t*blur),vec2(.001),vec2(.999)),0.).rgb;
    sum+=c*c*(.0806-.0580*t*t);
  }
`:`  // Waves draw a mirrored light out up and down, more the further it stands behind them. The reads
  // are stirred, or a deck would be seen five times.
  float grain=waterStir(normalize(vec2(dot(r,u_east),dot(r,u_north))));
  float blur=clamp(.46*sigma*czm_projection[1][1]*hit/(hit+d),1.5/czm_viewport.w,.034);
  vec3 sum=vec3(0.);
  for(int i=-2;i<=2;i++){
    vec2 at2=uv+vec2(0.,(float(i)+grain)*blur*.5);
    vec3 c=textureLod(colorTexture,clamp(at2,vec2(.001),vec2(.999)),0.).rgb;
    sum+=c*c*(i==0?.28:abs(i)==1?.22:.14);
  }
`}  // The light has come through the air behind the water as well.
  return mix(sum,haze*haze,(1.-exp(-u_haze.x*hit))*u_haze.z);
}

// The hull of a ship or a pier upside down in the water (river_bus_shader.js draws it there and marks it), as the
// waves let it through: broken up along the glance, more the further off the thing stands behind them.
vec3 waterHull(vec3 water,vec3 ray,float d,float wet){
  vec3 up=cross(u_east,u_north);
  float facing=max(.012,-dot(ray,normalize(up-u_east*waterWaves.x-u_north*waterWaves.y)));
  float share=waterFresnel(facing,.5*sqrt(waterWaves.z)),bend=dot(waterWaves.xy,normalize(vec2(dot(ray,u_east),dot(ray,u_north))));
  float reach=6.5*czm_projection[1][1]/(d+9.),blur=max(.8/czm_viewport.w,.07*reach),part=0.;
  vec3 sum=vec3(0.);
  for(int i=-1;i<=1;i++){
    vec4 c=textureLod(colorTexture,v_textureCoordinates+vec2(.25*bend*reach,bend*reach+float(i)*blur),0.);
    if(abs(c.a*255.-245.)<.4){sum+=c.rgb*c.rgb;part+=1.;}
  }
  if(part<.5)return water;
  water*=water;
  float seen=wet*part/3.;
  // It takes the light of half the sky from the water beside it, too.
  float day=smoothstep(0.,.92,u_sun.z);
  return sqrt(mix(water*(1.-.26*seen),sum/part,seen*min(1.,.06*day+mix(1.15,1.5,day)*share)));
}

// Draws the water of this pixel over the photograph. survey.x comes back as how much of it is water.
vec3 openWater(vec3 photo,vec3 ec,vec3 ray,vec3 haze,float d,inout vec4 survey){
  vec3 up=cross(u_east,u_north);
  float down=-dot(ray,up);
  vec3 across=cross(surfaceAcross,surfaceAlong);
  float level=abs(dot(across,up))/max(length(across),1.e-6);
  // A pile, a hull and the wall of a pier stand at the water's own height.
  float wet=survey.x*max(survey.w,smoothstep(.7,.96,level));
  survey.x=wet;
  // Stones and sand just above the water stay dark from it.
  photo*=mix(vec3(1.),vec3(.60,.64,.66),waterDamp);
  if(wet<.004||down<.001)return photo;
  vec4 here=waterHere;
  vec2 site=waterMetres(ray*d);
  float footprint=2.*d/max(1.,czm_viewport.w*czm_projection[1][1]);
  float pixel=footprint*min(3.6,inversesqrt(max(down,.02)));
${LONG?`  vec2 ahead=normalize(vec2(dot(ray,u_east),dot(ray,u_north))+1.e-6);
  float narrow=.7*pixel;
  waterFoot=mat2(vec2(-ahead.y,ahead.x)*narrow,ahead*clamp(footprint/max(down,.01),narrow,mix(4.,8.,clamp(2.*u_waterCells.w-1.,0.,1.))*narrow));
`:''}  waterMotion(site,pixel,d,here,survey.z);
  float rain=u_weather.z,snow=u_weather.w,cloud=u_climate.x;
  vec2 tilt=waterWaves.xy;
  float unseen=waterWaves.z,sigma=sqrt(unseen);
  vec3 normal=normalize(up-u_east*tilt.x-u_north*tilt.y);
  float facing=max(.012,-dot(ray,normal));
  float mirror=waterFresnel(facing,sigma);
  // At a low glance the wave fronts turned to the eye hide the others: they show higher sky.
  vec3 back=reflect(ray,normal);
  float rise=dot(back,up);
  back=normalize(back+up*(max(0.,.02-rise)+.55*sigma+max(0.,-rise)));
  // A cloud lies on moving water as a pale stain without an outline, and the waves do not cut it up.
  vec3 way=domeWay(back);
  way.z=max(way.z,.012);way=normalize(way);
  vec3 sky=openSky(way);
  vec3 calmest=reflect(ray,normalize(up-.22*(u_east*tilt.x+u_north*tilt.y)));
  vec4 cloudy=domeClouds(domeWay(normalize(calmest+up*.5*sigma)),max(czm_eyeHeight,0.),true);
  sky=mix(sky,cloudColor(cloudy),cloudy.a*mix(.5,1.,cloud)*smoothstep(0.,.10,way.z));
  // The glow over a lit city lies on its river too.
  float overhead=max(0.,dot(back,up)),glow=u_streetEye.z*(1.-smoothstep(4200.,19000.,czm_eyeHeight));
  sky+=glow*(vec3(.038,.060,.119)*exp(-overhead*4.2)+vec3(.145,.079,.053)*exp(-overhead*11.));
  // Many facets are seen in one pixel, turned to many parts of the sky: paler than any one of them. A low
  // sun colours the whole horizon, and the water takes that.
  float day=smoothstep(0.,.92,u_sun.z),low=1.-smoothstep(.10,.62,dot(u_sunDirection,up)),evening=low*day*(1.-cloud);
  sky=mix(sky,vec3(dot(sky,vec3(.30,.45,.25)))*vec3(1.01,1.,.95),mix(.40,.10,low*day));
  sky*=sky;
  // The light that is left at sunset is in the sky: a camera set for the darkening banks has the river the
  // brightest thing in its picture.
  sky*=1.+.40*evening;
  // Rough water shows a higher sky than smooth water does and more of its own body.
  sky*=clamp(1.+.055*waterDrift.x+.035*waterDrift.y,.8,1.2);
  // Silt makes it a grey green, browner and lighter in the shallows, a little otherwise from place to place,
  // and where the current boils it up.
  float silt=detailAt(site+vec2(300.,170.),2300.,max(pixel,55.)).b-.5;
  vec3 body=mix(vec3(.0052,.0081,.0105),vec3(.0470,.0660,.0590),day);
  body*=1.+vec3(.95,.70,.44)*silt-.11*clamp(waterWaves.w-1.,-1.,1.6)
    +vec3(.115,.095,.070)*clamp(.75*waterDrift.y+.55*waterDrift.x,-1.6,1.9);
  body*=1.+vec3(.24,.15,.05)*exp(-max(0.,here.x)*.042);
  body=mix(body,dot(body,vec3(.3,.5,.2))*vec3(.98,1.,1.03),.45*snow);
  body*=mix(1.,.80,cloud*day)*(1.-.12*rain);
  vec3 dusk=mix(vec3(1.),vec3(.76,.66,.58),evening);
  body*=dusk;
  // Where it is shallow the ground under it is seen through it, as the photograph has it.
  float bank=here.x;
  // Sand is warm: what is pale and grey there floats.
  float shoal=smoothstep(.27,.52,dot(photo,vec3(.24,.65,.11)))*smoothstep(.02,.10,photo.r-photo.b)*(1.-smoothstep(9.,85.,bank));
  float clear=exp(-max(0.,bank)*.135);
  vec3 floorTone=photo*photo*vec3(.62,.70,.66);
  float through=survey.z>0.?max(clear*.9,.42*shoal):0.;
  body=mix(body,mix(floorTone,body*vec3(1.75,1.5,1.2),.35),through);
  float shade=sunShade(ec,d)*cloudLight(ray*d);
  // A shadow is hardly seen on water, and the long ones of evening are too coarse to be drawn on it.
  body*=mix(mix(.80,.96,low),1.,shade);
  vec3 seenIn=sky;
  float hidden=0.;
  // Where the mirrored city would change the pixel by a hundredth it is not looked for; a lean screen
  // keeps it for the low glance over the water, where it is what one sees.
  float ample=clamp(2.*u_waterCells.w-1.,0.,1.);
  float share=(1.-smoothstep(mix(1000.,1700.,ample),mix(1900.,2900.,ample),d))
    *(1.-smoothstep(mix(.08,.14,ample),mix(.17,.27,ample),down))*smoothstep(.05,.09,mirror);
  if(u_waterCells.w>0.&&share*mirror>.012&&wet>.2){
    float seen;
${LONG?`    // A wave bends what it mirrors only where it is larger than a pixel. Smaller ones, bent one by one, broke the far
    // bank into points that were others in every picture of a flight: they draw it out instead (waterMirror). A little of
    // it is left, or the crowns of the trees would show the steps they are sought in.
    float bent=mix(.6,.12,smoothstep(.04,.30,pixel));
    vec3 calm=normalize(up-(u_east*tilt.x+u_north*tilt.y)*bent);
`:`    vec3 calm=normalize(up-(u_east*tilt.x+u_north*tilt.y)*mix(.6,.06,smoothstep(40.,620.,d)));
`}    vec3 r=reflect(ray,calm);
    r+=up*max(0.,.012-dot(r,up));
    vec3 city=waterMirror(ec,normalize(r),d,${LONG?'sqrt(mix(waterRough,unseen,bent*bent*2.78))':'sigma'},haze,seen);
    hidden=seen*smoothstep(.012,.05,share*mirror);
    seen*=share;
    // A rough surface mixes in the sky above the roofs.
    seen*=mix(.94,.55,smoothstep(.06,.2,sigma));
    seenIn=mix(sky,city,seen);
    if(seen<.2)waterBehind=0.;
  }
  vec3 light=mix(body,seenIn,mirror);
  // The sun on facets too many to see: how many of them are tilted to send it here.
  bool moon=u_sun.z<=.01;
  vec3 key=moon?nightKey():u_sunDirection;
  float power=moon?.018*u_climate.y:u_sun.x*smoothstep(-.02,.1,dot(key,up))*1.9;
  power*=shade*(1.-.96*cloud)*(1.-.85*hidden);
  if(power>.0005){
    vec3 half_=normalize(key-ray);
    float hz=dot(half_,up);
    if(hz>.05){
      float spread=unseen+.0019;
      vec2 need=-vec2(dot(half_,u_east),dot(half_,u_north))/hz-tilt;
      float facets=exp(-min(40.,.5*dot(need,need)/spread))/(6.2832*spread);
      float back2=1.-clamp(dot(half_,-ray),0.,1.),quad=back2*back2;
      float glint=facets*(.02+.98*quad*quad*back2)/(4.*max(down,.09)*hz*hz*hz*hz)*power;
      if(glint>.012&&u_waterCells.w>0.)glint*=mix(1.,waterTwinkle(site,pixel),moon?.35:.62);
      glint=.34*log(1.+2.6*glint);
      light+=(moon?vec3(.62,.76,1.):u_sunColor*u_sunColor)*glint;
    }
  }
  if(waterFoam.x+waterFoam.y>.003){
    // Air beaten into the water makes the lane pale and greenish; the foam on it is white.
    light*=1.+vec3(.34,.44,.36)*waterFoam.y*mix(.4,1.,day);
    light=mix(light,vec3(.60,.65,.66)*mix(vec3(.025),dusk,day)*mix(.55,1.,shade),.92*clamp(waterFoam.x,0.,1.));
  }
  // White water below a weir, and a thin line of it that comes and goes along the shore.
  float white=here.w;
  if(white>.01&&pixel<30.){
    float time=u_view.z*u_streetMotion;
    // Drawn out downstream, in tufts and gaps, more over one part of a weir than over the next.
    white*=.25+.75*smoothstep(.12,.72,detailAt(site,1150.,pixel).b);
    vec2 run=here.yz*time*1.3,step_=here.yz*(1.1/max(.05,length(here.yz)));
    float froth=0.;
    for(int i=-1;i<=1;i++)froth+=detailAt(site-run+float(i)*step_*2.9,37.,pixel).b;
    froth=.25*froth+.25*detailAt(site-run*.7+vec2(7.),9.7,pixel).b;
    froth=mix(.5,.5+2.9*(froth-.5),1.-smoothstep(2.,9.,pixel));
    white*=smoothstep(.95-.80*white,1.40-.80*white,froth);
    light=mix(light,vec3(.52,.57,.58)*mix(vec3(.02),dusk,day)*(.75+.4*froth),white*.9);
  }
  if(pixel<1.3&&bank>-2.&&bank<5.&&survey.z>0.){
    float time=u_view.z*u_streetMotion;
    float reach=.9+.7*sin(time*.55+6.*detailAt(site,300.,pixel).b);
    float lap=detailAt(site+vec2(time*.05),4.7,pixel).b;
    float edge=(1.-smoothstep(.15,.9,abs(bank-reach)))*smoothstep(.52,.75,lap)*(1.-smoothstep(.5,1.3,pixel));
    light=mix(light,vec3(.42,.45,.44)*mix(.03,1.,day),.42*edge);
  }
  return mix(photo,sqrt(max(vec3(0.),light)),wet);
}
`;
