// Lighting in the existing UAM depth/atmosphere pass. A lamp is projected
// onto a visible road or a raised deck at its world position. It never adds
// a pickable object or changes terrain height, network geometry or imagery.
import {CITY_REFLECTION_GLSL} from './river_surface.js';
import {WATER_SURFACE_GLSL} from './water_surface.js';
import {PAVEMENT_GLSL} from './road_pavement.js';
import {WEATHER_SURFACE_GLSL} from './weather_surface_shader.js';

export const STREET_GLSL=`
uniform vec3 u_streetEast;
uniform vec3 u_streetNorth;
uniform vec3 u_streetEye;
uniform float u_streetMotion;
uniform float u_carRange;
uniform vec3 u_streetReady;
uniform sampler2D u_streetAtlas;
uniform vec3 u_streetRiverEast;
uniform vec3 u_streetRiverNorth;
uniform vec3 u_streetField;
uniform vec3 u_streetLevels;
// What one pixel covers of the surface seen in it, across and up the
// picture: in metres on the axes of the world, and on the street grid.
// main() takes them once for every pixel, before its first branch. No
// function here may take a derivative, nor call texture(), which takes one
// to choose its level: below a branch either makes ANGLE's Direct3D compiler
// run every branch and every turn of the loops for every pixel. The maps have
// one level, so textureLod(...,0.) reads the same texels.
vec3 surfaceAcross,surfaceAlong;
vec2 streetAcross,streetAlong;

// How much of this pixel is water, how shallow it is and how sure its level is; with it the height of
// the ground there. Two pictures tell: the terrain's own levels wherever the map is, and over them the
// map of open water (water_field.js), which knows its banks to a few metres, its current and its lakes.
// How far what is seen here leans: 0 when it is level, 1 when it stands upright.
float terrainSlope(){
    vec3 fall=cross(surfaceAcross,surfaceAlong);
    return 1.-abs(dot(fall,cross(u_east,u_north)))/max(length(fall),1.e-6);
}
// The photograph as it was taken, without the light of the hour and what the weather took of its colour.
vec3 plainPhoto(vec3 photo){
    photo/=max(czm_lightColor,vec3(.1));
    photo=mix(vec3(dot(photo,vec3(.2125,.7154,.0721))),photo,1./max(u_waterPhoto.z,.4));
    return max((photo-.5)/max(u_waterPhoto.y,.5)+.5,vec3(0.))/max(u_waterPhoto.x,.5);
}
// How much of it is water here: blue-green or blue, as no lawn and no street is.
float waterInPhoto(vec3 photo,float blue,float green){
    return smoothstep(blue,blue*1.25,photo.b/max(photo.r,.012))*smoothstep(green,green+.12,photo.b/max(photo.g,.012));
}
// Water that no map draws: a basin behind a sea wall, which lies as level as the sea itself, the strip
// between a mapped shore and the photographed one, and the open sea past the last window. Beside the sea
// the strip may be wide and the terrain already high; beside a river only the dark of deep water counts,
// low on the bank or where the ground's coarse model climbs out of the canal it should lie beside.
float unmappedWater(vec3 photo,vec2 site,float altitude,float level,float have,float d){
    float sea=u_waterSea.x+dot(site,u_waterSea.yz),over=altitude-sea,loose=min(d,24000.)*.00012;
    float basin=1.-smoothstep(.4+loose,.9+loose,abs(over));
    float calm=1.-smoothstep(.02,.07,length(waterHere.yz)),still=calm*(1.-smoothstep(.6,1.1,abs(level-sea)));
    float canal=calm*(1.-smoothstep(5.,6.,level-sea)),wide=max(canal,1.-smoothstep(1.7,2.5,level-sea));     // a ship canal and a river's mouth, too
    float strip=1.-smoothstep(mix(22.,45.,wide),mix(40.,80.,wide),-waterHere.x),close=wide*(1.-smoothstep(12.,30.,-waterHere.x));
    if(strip>.003){
        // The ground is drawn in triangles tens of metres wide: a level one may lie well above a canal it
        // covers, so the height that still counts must not tell one triangle from the next there.
        float slope=terrainSlope(),climbs=smoothstep(.006,.03,slope),rise=2.+max(12.*canal*smoothstep(1.6,2.4,level-sea),4.*close);
        strip*=(1.-smoothstep(.3,.6,slope))
            *(1.-smoothstep(mix(mix(rise,34.,climbs),7.5,still)+loose,mix(mix(1.2*rise+1.6,42.,climbs),9.5,still)+loose,altitude-level));
    }
    float past=(1.-have)*(1.-smoothstep(1.2+4.*loose,2.4+4.*loose,abs(over)));
    float near=0.;
    if(max(basin,strip)>.003){
        vec3 plain=plainPhoto(photo);
        strip*=mix(1.-smoothstep(.15+.05*wide+.12*close,.24+.06*wide+.1*close,dot(plain,vec3(.24,.65,.11))),1.,still);     // shallows, close to the shore
        // A canal in the shade of its bank is greener. Bluer than any water beside a town: a roof, but
        // for what is nearly black, whose shares say nothing.
        float shaded=wide*smoothstep(1.85,2.2,plain.b/max(plain.r,.012));
        // A basin is dark in it and no river runs beside it; streets on filled ground lie at the sea's height, too.
        basin*=calm*(1.-smoothstep(.30,.36,dot(plain,vec3(.24,.65,.11))));
        near=max(basin,strip)*waterInPhoto(plain,1.4,.82-.13*shaded)*(1.-smoothstep(1.25,1.45,(plain.b+.01)/(plain.g+.04)));
    }
    return max(near,past>.003?past*waterInPhoto(plainPhoto(photo),1.2,.68):0.);
}
// Where two tiles of the ground do not quite meet, the rim that hangs from one of them shows through: a line one pixel
// wide in the colour of the ground on both its sides, with a depth that is neither's.
bool groundSeam(vec3 photo){
    vec3 px=vec3(1./czm_viewport.zw,0.);
    for(int i=0;i<2;i++){
        vec2 to=i==0?px.xz:px.zy,a=v_textureCoordinates-to,b=v_textureCoordinates+to;
        vec3 one=abs(textureLod(colorTexture,a,0.).rgb-photo),other=abs(textureLod(colorTexture,b,0.).rgb-photo);
        if(max(max(max(one.r,one.g),one.b),max(max(other.r,other.g),other.b))>.07)continue;
        float raw=textureLod(depthTexture,v_textureCoordinates,0.).r,before=textureLod(depthTexture,a,0.).r,after=textureLod(depthTexture,b,0.).r;
        if(abs(before-after)*8.<abs(raw-.5*(before+after)))return true;
    }
    return false;
}
vec3 waterAt(vec3 ec,vec3 delta,float altitude,float d,vec3 photo,out float ground){
    ground=-1000.;
    float source=0.,above=1000.;
    vec2 offset=vec2(dot(ec,u_streetRiverEast),dot(ec,u_streetRiverNorth));
    vec2 uv=u_streetField.xy+offset*u_streetField.z;
    if(u_streetField.z>0.&&all(greaterThanEqual(uv,vec2(0.)))&&all(lessThanEqual(uv,vec2(1.)))){
        vec2 local=clamp(vec2(uv.x,1.-uv.y)*u_streetLevels.z,vec2(.5),vec2(u_streetLevels.z-.5));
        // In daylight the only image is the original river mask. At night
        // that same mask shares a corner of the street atlas.
        vec2 size=vec2(textureSize(u_streetAtlas,0));
        vec2 st=size.x>512.?(vec2(1536.,1024.)+local)/size:local/size;
        vec3 told=textureLod(u_streetAtlas,st,0.).rgb;
        if(told.b>.003)ground=u_streetLevels.x+255.*told.b-16.;
        above=altitude-u_streetLevels.x-told.r*u_streetLevels.y;
        source=(1.-smoothstep(.18,1.94,above))*smoothstep(.38,.68,told.g)*(1.-smoothstep(4400.,7400.,d));
    }
    float level,sure=1.-smoothstep(.48,.81,abs(above));
    vec2 site=waterMetres(delta);
    float have=waterMap(site,level),sea=0.;
    // Dry ground, far from every bank and not as low as the sea: most of what is ever seen. Nothing below finds water there.
    if(have>.996&&waterHere.x<-80.&&abs(altitude-u_waterSea.x-dot(site,u_waterSea.yz))>.9+min(d,24000.)*.00012)return vec3(source*(1.-have),0.,sure);
    if(u_waterEye.z>0.&&(have<.996||waterHere.x<16.))sea=unmappedWater(photo,site,altitude,level,have,d);
    if(have<=0.){
        if(sea>.003)waterHere=vec4(300.,0.,0.,0.);
        return vec3(max(source,sea),0.,max(sure,sea));
    }
    // The terrain drawn far off is coarser and may stand some metres off the water it carries.
    float over=altitude-level,loose=d*.0006;
    if(abs(over)>.3+loose&&waterHere.x>2.&&d<9000.&&groundSeam(photo)){over=0.;sure=1.;}
    float footprint=2.*d/max(1.,czm_viewport.w*czm_projection[1][1]);
    float bank=waterHere.x;
    // No shore is made of straight lines.
    if(footprint<2.6&&abs(bank)<14.)
        bank+=((detailAt(site,31.,footprint).b-.5)*6.4+(detailAt(site,7.3,footprint).b-.5)*2.1)*(1.-smoothstep(1.,2.6,footprint));
    waterHere.x=bank;
    float aa=clamp(.63*footprint,.35,14.);
    // Well inside the banks a coarse triangle of the bank, drawn far off, can rise a few metres through
    // the water; a bridge deck still stands above that. Near by the river's bed is as level as the
    // river, and what stands a metre out of it is a boat or a landing stage. A narrow stream lies in
    // terrain too coarse for its banks.
    float inside=smoothstep(3.,17.,bank),rough=smoothstep(600.,2400.,d);
    float depth=1.-smoothstep(mix(.9,mix(.7,3.1,rough),inside)+loose,mix(2.7,mix(1.4,5.3,rough),inside)+loose,over);
    // The ground's own model is too coarse for a canal and lets its banks slope into the water. What is
    // dark and bluish in the photograph there is still the canal; a deck over it does not slope.
    float slope=terrainSlope();
    if(depth<.996&&inside>0.&&over<26.)
        depth=max(depth,inside*(1.-smoothstep(18.,26.,over))*mix(1.,smoothstep(.0007,.0035,slope),smoothstep(2.5,4.5,over))
            *waterInPhoto(plainPhoto(photo),1.15,.62)*(1.-smoothstep(.34,.48,dot(photo,vec3(.24,.65,.11)))));
    // Two still waters are drawn higher than their level is told, and show the photograph of dark water
    // there. A pond by the sea stands a few metres over the cell it shares with it. And the coarse ground
    // has the ship canal narrower than it is: a bank rises out of the water, steep, but not upright as a pier.
    float leaning=0.;
    if((depth<.996||slope>.02)&&bank>-1.&&over<46.&&dot(waterHere.yz,waterHere.yz)<.0049){
        vec3 plain=plainPhoto(photo);
        float dark=(1.-smoothstep(.02,.07,length(waterHere.yz)))*waterInPhoto(plain,1.4,.69)*(1.-smoothstep(.2,.3,dot(plain,vec3(.24,.65,.11))));
        leaning=dark*smoothstep(.02,.06,slope)*(1.-smoothstep(.45,.65,slope))*(1.-smoothstep(34.,46.,over));
        sea=max(sea,max(leaning,dark*(1.-smoothstep(6.,8.8,over))));
    }
    // Two mapped waters may leave a strip a few metres wide between them, beside a bridge most of all. It lies as level
    // and as low as the river and is as dark in the photograph.
    if(bank<3.&&bank>-6.5&&abs(over)<1.2)
        sea=max(sea,(1.-smoothstep(.6,1.2,abs(over)))*(1.-smoothstep(.27,.34,dot(photo,vec3(.24,.65,.11))))*(1.-smoothstep(.02,.06,slope))*smoothstep(-6.5,-4.,bank));
    float wet=smoothstep(-aa,aa+.9,bank)*depth;
    waterDamp=have*(1.-wet)*smoothstep(-4.8,-.6,bank)*(1.-smoothstep(.6,2.4,over))*(1.-smoothstep(1.,2.2,footprint));
    waterHere.x=mix(bank,abs(bank),sea);
    waterDamp*=1.-sea;
    return vec3(max(mix(source,wet,have),sea),have*smoothstep(-aa,aa,bank)*(1.-smoothstep(4.,62.,bank))*(1.-leaning),
        max(mix(sure,1.-smoothstep(1.,1.8,abs(over)-loose),have),sea));
}

// Some pontoons and boat roofs occupy just a few bright aerial texels at
// the same ellipsoid height as the water. Let these pixels survive without
// bringing the much darker duplicate road deck back through the river.
float floatingPhoto(vec3 photo,float d,float shallows){
    // Snow is laid on the photograph before this is asked, and makes all of it as bright as a raft: nothing is told by it then.
    if(shallows<.003||d<23.||d>2250.||u_weather.w>.3)return 0.;
    float day=smoothstep(.04,.65,u_sun.z);
    float light=dot(photo,vec3(.24,.65,.11));
    float cutoff=mix(.26,.54,day)-.057*u_climate.x;
    float hold=smoothstep(cutoff,cutoff+.13,light);
    if(light>cutoff-.22&&light<cutoff+.13){
        vec2 stepUV=vec2(4.5,1.7)/czm_viewport.zw;
        vec3 nearby=max(textureLod(colorTexture,v_textureCoordinates-stepUV,0.).rgb,textureLod(colorTexture,v_textureCoordinates+stepUV,0.).rgb);
        float white=smoothstep(cutoff+.032,cutoff+.19,dot(nearby,vec3(.24,.65,.11)));
        hold=max(hold,white*smoothstep(cutoff-.22,cutoff-.01,light));
    }
    return hold*smoothstep(.002,.085,shallows)*(1.-smoothstep(1350.,2250.,d))*(1.-smoothstep(.02,.3,u_weather.w));
}
vec4 surfaceField(vec3 ec,float cameraHeight,float d,vec3 photo){
    vec3 delta=czm_inverseViewRotation*ec;
    float dz=dot(delta,cross(u_east,u_north));
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    float ground;
    vec3 channel=waterAt(ec,delta,altitude,d,photo,ground);
    // Rafts, landing stages and moored boats beside a bank are in the photograph and in no map.
    if(channel.x>.001)channel.x*=1.-floatingPhoto(photo,d,channel.y);
    // A single 30–40 cm DEM step changes the derivative across the entire
    // 2x2 fragment quad. Trust the level in open water, but keep the slope
    // test at the banks, on piles, and on exposed photographic pontoons.
    float levelWater=smoothstep(.96,.999,channel.x)*(1.-smoothstep(.015,.14,channel.y))*channel.z;
    return vec4(channel.x,ground,channel.y,levelWater);
}

bool litCell(float mask,vec2 cell,float columns){
  int index=int(cell.y*columns+cell.x);
  return (int(mask)&(1<<index))!=0;
}
${PAVEMENT_GLSL}
// The runway and the pad of a drone field are painted on the ground like the roads, and a road of the park that runs on
// under them is not painted over them (field_world.js).
uniform vec4 u_ownFieldAlong;  // where the strip runs in the world, and half its length: nothing without one
uniform vec4 u_ownFieldSide;
uniform vec3 u_ownFieldMiddle; // from the eye
float offOwnField(vec3 ec){
    if(u_ownFieldAlong.w<=0.)return 1.;
    vec3 at=czm_inverseViewRotation*ec-u_ownFieldMiddle;
    vec2 out2=abs(vec2(dot(at,u_ownFieldAlong.xyz),dot(at,u_ownFieldSide.xyz)))-vec2(u_ownFieldAlong.w,u_ownFieldSide.w);
    return smoothstep(-.25,.25,max(out2.x,out2.y));
}
vec4 streetRead(vec2 pixel){
    vec4 encoded=textureLod(u_streetAtlas,pixel/vec2(2048.0,4096.0),0.);
    return encoded*encoded;
}
vec4 streetCity(vec2 site){
    vec2 pixel=site/40.0+vec2(1024.,512.);
    vec2 cell=floor(pixel/512.);
    if(any(lessThan(cell,vec2(0.)))||any(greaterThan(cell,vec2(3.,1.))))return vec4(0.);
    if(!litCell(u_streetReady.x,cell,4.0))return vec4(0.);
    return streetRead(clamp(pixel,vec2(.5),vec2(2047.5,1023.5)));
}
vec4 streetBlock(vec2 site,float stepM,float baseY,float mask,vec4 fallback){
    vec2 pixel=site/stepM;
    vec2 cell=floor(pixel/508.);
    vec2 centre=floor(u_streetEye.xy/(508.*stepM));
    if(any(greaterThan(abs(centre-cell),vec2(1.))))return fallback;
    vec2 slot=mod(cell,3.);
    if(!litCell(mask,slot,3.0))return fallback;
    return streetRead(slot*512.+mod(pixel,508.)+vec2(2.,baseY+2.));
}
vec4 streetEnergy(vec2 site,float span,float footprint){
    float mid=(1.-smoothstep(3300.,5030.,span))*(1.-smoothstep(11.,35.,footprint));
    float local=(1.-smoothstep(700.,1000.,span))*(1.-smoothstep(2.6,7.,footprint));
    // From the finest map down: most places are told by one of the three alone.
    vec4 fine=local>0.?streetBlock(site,2.,2560.,u_streetReady.z,vec4(-1.)):vec4(-1.);
    if(fine.r<0.)local=0.;
    if(local>=1.)return fine;
    vec4 levels=mid>0.?streetBlock(site,10.,1024.,u_streetReady.y,vec4(-1.)):vec4(-1.);
    if(levels.r<0.)mid=0.;
    if(mid<1.)levels=mix(streetCity(site),max(levels,0.),mid);
    return mix(levels,max(fine,0.),local);
}

${CITY_REFLECTION_GLSL}
${WATER_SURFACE_GLSL}
// Short contact rays in the existing depth pass. Only near sunlit
// surfaces can cast a visible contact shadow. A missing off-screen
// sample contributes nothing and cannot shadow the ground.
float contactShade(vec3 ec,float d,vec3 n,float wet){
    // Reuse the world-space normal measured for the water mask. Discrete
    // ground shadow taps otherwise stamp multiple copies of the deck on
    // the open river. The water has its own reflected light below.
    float facing=dot(n,u_sunDirection)/max(length(n),1.e-5);
    // The metre-scale city marcher would project disjoint copies of a
    // tyre, glass edge and tilted blades onto the near deck. Its own
    // airframe footprint takes over smoothly in the last few dozen metres.
    float direct=(1.-wet)*smoothstep(.09,.48,facing)*u_sun.x*smoothstep(32.,92.,d)*(1.-smoothstep(760.,1920.,d));
    // The ground, the houses and the crowns take their shade from the pictures of the city's heights (cityShade): not one
    // of these rays is asked for there, only for aircraft, decks and what stands on them.
    if(direct<=.003||u_shadeMix.z>.5&&(shadePhoto||shadeSeen.x<.2))return 0.;
    vec3 ray=czm_viewRotation*u_sunDirection;
    float size=max(.1,d/(czm_viewport.w*czm_projection[1][1]));
    float dist=1.6*size+.22;
    float hit=0.;
    vec4 start=czm_projection*vec4(ec,1.);
    vec4 towards=czm_projection*vec4(ray,0.);
    for(int i=0;i<10;i++){
      vec4 clip=start+dist*towards;
      if(clip.w<=0.||dist>42.)break;
      vec2 uv=.5+.5*clip.xy/clip.w;
      vec2 border=min(uv,1.-uv);
      float edge=min(border.x,border.y);
      if(edge<.002)break;
      float raw=textureLod(depthTexture,uv,0.).r;
      if(raw<.9999999){
          vec4 other=czm_windowToEyeCoordinates(uv*czm_viewport.zw,raw);
          float gap=other.z/other.w-(ec.z+dist*ray.z);
          float soft=smoothstep(size*.7,size*1.85+.07,gap);
          float thick=max(1.8,size*3.5+dist*.49);
          soft*=1.-smoothstep(thick*.52,thick,gap);
          hit=max(hit,soft*smoothstep(.002,.028,edge)*(1.-smoothstep(16.,42.,dist)));
          if(hit>.95)break;
      }
      dist=dist*1.46+.38;
    }
    return hit*direct;
}
${WEATHER_SURFACE_GLSL}
vec3 daylightCity(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    vec3 delta=czm_inverseViewRotation*ec;
    vec3 up=cross(u_east,u_north);
    float dz=dot(delta,up);
    float wet=survey.x;
    vec3 slopeAxis=cross(surfaceAcross,surfaceAlong);
    float slope=abs(dot(slopeAxis,up))/max(length(slopeAxis),1.e-6);
    float shade=contactShade(ec,d,slopeAxis,wet);
    // Deep shadows baked into the orthophoto survive every change of
    // daylight. Restore some diffuse skylight on low, level ground while
    // keeping the mapped water, elevated decks and roofs out of the lift.
    float height=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    float ground=1.-smoothstep(2.,8.,abs(height-survey.y));
    float dim=1.-smoothstep(.055,.33,dot(color,vec3(.21,.72,.07)));
    float fill=dim*ground*smoothstep(.86,.97,slope)*(1.-wet)*u_sun.z;
    color+=vec3(.044,.046,.052)*fill;
    contactHit=shade;
    return color*(1.-shade*vec3(.31,.275,.221)*(1.-u_shadeMix.z));
}

// A low road-level wash from headlamps and tail lamps. The profile is an
// animated material on the road, never an object in the operations picture.
// Store direction and phase in the unoccupied right edge of the same atlas.
// A cell hand-off occurs beyond the fade, including in negative quadrants.
vec3 roadLights(vec2 site,vec2 view,float span,float pixel){
    float fade=(1.-smoothstep(1000.,1400.,span))*(1.-smoothstep(8.,20.,pixel));
    // Hand near-field illumination over to the moving model headlights.
    if(u_carRange>0.)fade*=smoothstep(.67*u_carRange,u_carRange,span);
    if(fade<=.001)return vec3(0.);
    vec2 cell=floor(site/3048.);
    vec2 centre=floor(u_streetEye.xy/3048.+.5);
    if(any(greaterThan(abs(cell-centre+.5),vec2(.51))))return vec3(0.);
    vec2 slot=mod(cell,2.);
    if(!litCell(floor(u_streetReady.x/256.),slot,2.))return vec3(0.);
    vec2 texel=vec2(1538.,1538.+512.*(slot.x+slot.y*2.))+mod(site/6.,508.);
    vec4 data=(textureLod(u_streetAtlas,texel/vec2(2048.,4096.),0.)*255.-128.)/127.;
    float amplitude=length(data.rg);
    if(amplitude<.068||dot(data.ba,data.ba)<.005)return vec3(0.);
    float toward=-dot(data.rg,view)/max(1.,amplitude*span);
    float front=smoothstep(-.53,.53,toward);
    vec3 hue=mix(vec3(1.,.085,.03),vec3(1.,.94,.84),front);
    // Vary spacing within each 256 m repeat. Filtering in metres keeps a
    // narrow highlight from sparkling in a rotating, grazing view.
    float angle=atan(data.a,data.b)-u_view.z*u_streetMotion*.295;
    float phase=angle*7.+1.65*sin(3.*angle)+.82*sin(angle-.4);
    float gap=abs(fract(phase*.15915494)-.5);
    float width=.023*pixel;
    float head=1.-smoothstep(.023,.091+width,gap);
    float beam=1.-smoothstep(.05,.31+width,gap);
    float group=.59+.48*sin(5.*angle+.75)*sin(5.*angle+.75);
    float power=amplitude*amplitude*group*fade;
    return hue*power*(.085+.42*beam+.79*head/(1.+width*8.));
}

// The two kinds of lamps of the city as a camera set for them sees their light: old sodium, and the white that has
// taken its place nearly everywhere.
const vec3 AMBER=vec3(1.,.58,.23),WHITE=vec3(1.,.935,.845);
// What stands in the column of a place given in metres from the eye along the axes of the world: how far the houses (x)
// and the crowns (y) reach above it, far below nought where there are none, and how well that is known here (z).
vec3 standingAt(vec3 at){
    vec3 p=(u_shadeNear*vec4(at,1.)).xyz;
    vec2 rim=min(p.xy,u_shadeSpan.x-p.xy);
    float known=smoothstep(4.,60.,min(rim.x,rim.y));
    if(known<=0.)return vec3(-4000.,-4000.,0.);
    return vec3(texelFetch(u_shadeField,ivec2(p.xy)+ivec2(u_shadeNear[0][3],u_shadeNear[1][3]),0).ba-p.z,known);
}
// Boards over the shops of a busy street, three storeys of them and no two in one colour. Asked only on the lower walls
// of houses: a terminal or a pier has none.
vec3 shopBoards(vec2 site,float lift,float busy,float pixel){
    float h=lift/3.1,row=floor(h),f=h-row;
    vec2 cell=floor(site/5.3)+row*17.;
    float seed=hash(cell),kind=hash(cell+31.7),soft=clamp(.5*pixel/3.1,.02,.5);
    vec3 tint=kind<.40?vec3(1.,.93,.80):kind<.58?vec3(1.,.20,.13):kind<.72?vec3(.25,.50,1.):kind<.84?vec3(.28,.95,.50):vec3(1.,.66,.16);
    float shown=step(.40+.16*row,seed)*smoothstep(.40-soft,.40+soft,f)*(1.-smoothstep(.84-soft,.84+soft,f));
    float far=smoothstep(1.6,4.5,pixel);
    return mix(tint*shown,vec3(.24,.19,.14),far)*busy*step(0.,row)*(1.-smoothstep(8.6,9.3,lift))*(.45+.55*fract(seed*7.3));
}
vec3 streetLighting(vec3 color,vec3 ec,float cameraHeight,float d,vec4 survey){
    vec3 delta=czm_inverseViewRotation*ec;
    vec3 up=normalize(czm_viewerPositionWC*vec3(1.,1.,1.0067395));
    float dz=dot(delta,up);
    float altitude=cameraHeight+dz+(d*d-dz*dz)/12742000.;
    vec3 slope=cross(surfaceAcross,surfaceAlong);
    vec2 dir=vec2(dot(ec,u_streetEast),dot(ec,u_streetNorth));
    float span=length(dir);
    vec2 site=u_streetEye.xy+dir;
    // Between two twigs, or a twig and the ground far behind it, the steps from pixel to pixel say nothing: no pixel
    // covers more than level ground would have in it here. Taken as they were, they put out one leaf in three.
    float footprint=min(max(length(streetAcross),length(streetAlong)),
        3.2*d/max(32.,czm_viewport.w*czm_projection[1][1])/clamp(abs(dz)/d,.05,1.));
    // Across depth discontinuities a divergent footprint must not turn a foreground roof into a light strip.
    float low=(1.-smoothstep(95.,245.,altitude))*(1.-smoothstep(1.,4.,footprint/max(18.,d*.015)));
    if(low<=0.||span>38000.)return color;
    float ground=survey.y,wet=survey.x;
    float lift=altitude-ground;
    lift=ground> -999.?max(lift,0.):0.;
    vec3 face=slope/max(length(slope),1.e-6);
    float deck=smoothstep(.52,.90,abs(dot(face,up)));
    deck=max(deck,survey.w);
    // A wall takes the light of the street before it, a crown that of the lamps round it whichever way its twigs
    // turn: asked by their slope alone, every tree by a road was full of glittering points.
    vec3 stands=d<1900.?standingAt(delta):vec3(-4000.,-4000.,0.);
    float crown=smoothstep(-2.2,-.6,stands.y)*stands.z,house=smoothstep(-5.,-2.4,stands.x)*stands.z*(1.-crown);
    // The leaves of a planted deck turn every way too: what stands on a structure is lit as one.
    float loose=max(1.-stands.z,smoothstep(.25,.8,-stands.x)*(1.-smoothstep(6.,9.,-stands.x)));
    deck=mix(deck,mix(.52,deck,1.-smoothstep(2.,6.,lift)),loose);
    float upright=(1.-deck)*(1.-crown)*(1.-wet);
    // The upper storeys stand above the light of any street.
    float reach=1.-upright*smoothstep(38.,52.,lift);
    if(reach<=0.)return color;
    vec2 outward=vec2(dot(face,czm_inverseViewRotation*u_streetEast),dot(face,czm_inverseViewRotation*u_streetNorth));
    outward*=dot(outward,dir)>0.?-1.:1.;
    vec4 energy=streetEnergy(site+outward*(5.5*upright),span,footprint);
    // No lamp stands on a roof: what counts as a house in the middle of a pool of light is the slab of a viaduct.
    house*=1.-smoothstep(.10,.34,energy.r+energy.g+energy.a);
    float wide=.93+.46*smoothstep(500.,3200.,span)+.41*smoothstep(4300.,12700.,span);
    vec3 source=energy.r*AMBER+energy.g*WHITE;
    vec3 spill=energy.a*mix(WHITE,AMBER,energy.r/(energy.r+energy.g+.004));
    vec3 bridge=energy.b*vec3(.20,.245,.34);
    float carries=1.-wet;
    // Stop lamp pools climbing onto roofs or aircraft. The ground
    // channel shares the 125 m DEM sampling grid with the river; allow
    // the extra clearance only along the marked bridge alignments.
    if(ground> -999.){
        float overpass=smoothstep(.002,.05,energy.b);
        // What is level, high and no house is a viaduct whose lamps the map does not call a bridge's.
        float allowed=mix(6.+20.*stands.z*deck*(1.-house)*(1.-crown),34.,overpass);
        float road=1.-smoothstep(allowed,allowed+12.,lift);
        // Lamps hang some eight metres up: the lower floors stand in their light, the roofs above it only in what the
        // walls and the air carry on.
        float up_=lift/8.5,near=exp(-up_*up_),far=exp(-lift/19.);
        float open=mix(1.,.10*near,house*deck*(1.-overpass));
        source*=road*(1.-max(upright,crown))*open+mix(.62*near*upright,.50*exp(-lift/11.),crown);
        carries*=road*deck*(1.-house*(1.-overpass))*(1.-crown);
        spill*=mix(.30+.70*far,far,upright)*reach;
        bridge*=road;
        // A pier has no rooms: the windows every photographed wall lights at night go out on what carries a bridge.
        color=mix(color,min(color,vec3(.050,.047,.043)),overpass*upright);
    }
    vec3 moving=ground< -999.||carries<.004?vec3(0.):carries*roadLights(site,dir,span,footprint);
    float under=clamp(energy.b/max(.001,energy.r+energy.g),0.,1.)*wet;
    // A span is above the water. Avoid drawing its illumination on a
    // second horizontal surface, directly below the real deck.
    // Nor does open water show the pool of light a lamp on the bank throws on it: only the lamp itself, below.
    source*=(1.-under)*(1.-.82*wet);
    bridge*=1.-wet;
    spill*=1.-.91*wet;
    // A second, reflected ray can see the lamps high above a calm surface.
    // Use only the bridge channel, stretched vertically by short ripples.
    if(wet>.01&&span<4300.&&dz< -1.){
        float waterFade=1.-smoothstep(2590.,4270.,span);
        // Lamps on the bridges and along the banks, drawn out towards the eye by the waves: at every step
        // ahead the lamps there count by the share of facets tilted to send them here, about the tilt the
        // water already has at this pixel. A bank's lamps hang 14 m above the water, a bridge's 28 m.
        vec2 ahead=dir/span;
        float lobe=clamp(2.5*sqrt(waterWaves.z+.0014),.11,.34);
        float glance=-dz/span+1.2*dot(waterWaves.xy,ahead);
        float nearest=14./(max(glance,.01)+2.*lobe),furthest=clamp(28./max(glance-1.7*lobe,.03),1.6*nearest,900.);
        int steps=u_waterCells.w>0.?16:9;
        float ratio=pow(furthest/nearest,1./float(steps-1)),at=nearest*pow(ratio,.55*waterStir(ahead));
        vec3 streaks=vec3(0.),faint=vec3(0.);
        float from=0.,much=0.,apart=1.;
        for(int i=0;i<16;i++){
            if(i>=steps)break;
            // The fine map keeps each lamp apart as long as no step can miss one.
            float stride=at*(ratio-1.);
            bool fine=stride<15.&&span+at<940.;
            vec4 lamp=stride>50.?streetCity(site+ahead*at):
                streetBlock(site+ahead*at,fine?2.:10.,fine?2560.:1024.,fine?u_streetReady.z:u_streetReady.y,vec4(0.));
            // Of a lamp's pool of light on the road the water shows the lamp: the brightest of it.
            if(fine){float pool=lamp.r+lamp.g;lamp.rg*=min(1.7,3.6*pool*pool);}
            float raised=clamp(lamp.b/max(.001,lamp.r+lamp.g),0.,1.),height=mix(14.,28.,raised);
            float off=(height/at-glance)/lobe;
            vec3 light=(lamp.r*AMBER+lamp.g*WHITE+lamp.b*vec3(.34,.40,.50))
                       *exp(-.5*off*off)*min(1.,height*(ratio-1.)/(at*lobe))*(1.-smoothstep(380.,800.,at));
            if(stride>22.){faint+=light;float share=light.r+light.g+light.b;much+=share;from+=share*at;}
            else streaks+=light;
            at*=ratio;
        }
        // A step that long passes over the gaps between two lamps, and the row would lie on the water as
        // one white band. Where its light came from is known by now: there the map that still tells its
        // lamps apart is read across the road.
        if(much>.0004){
            vec2 row=site+ahead*(from/much);
            float mean=dot(streetCity(row).rg,vec2(1.)),here=0.;
            for(int i=-2;i<=2;i++)
                here+=dot(streetBlock(row+ahead*(float(i)*14.),10.,1024.,u_streetReady.y,vec4(mean*.62)).rg,vec2(1.));
            // Water near the eye would show each ten metres of that map as a pale patch.
            // A row of lamps seen flat across the water is a comb of single streaks: every fifteen metres of it another one.
            apart=mix(1.,.05+.80*smoothstep(.40,.86,noise(row*.066)),smoothstep(.42,.16,-dz/span));
            streaks+=faint*(mix(.30,1.,smoothstep(110.,420.,span))*clamp(here/max(3.1*mean,1.e-4),0.,2.6));
        }
        float facing=clamp(-dz/span+.5*lobe,0.,1.);
        // A lamp is far brighter than the road under it, and the flatter the glance the more facets
        // stand in one pixel: its streak fades late, and it fades as one colour.
        streaks*=.80*(.20+1.5*pow(1.-facing,4.))/clamp(-dz/span,.12,.5);
        float most=max(streaks.r,max(streaks.g,streaks.b));
        source+=streaks*(apart*(1.25-.70*smoothstep(260.,1000.,span))*(1.-exp(-most*(.30+1.35*most)))/max(most,1.e-4))*wet*waterFade;
    }
    if(u_weather.z>0.&&ground> -999.&&span<940.&&dz< -1.){
        // A narrow lobe of the real lamp field, pulled toward the eye.
        // Its reach shortens as the viewer looks down at the roadway.
        float grazing=1.-smoothstep(.03,.90,-dz/d);
        float film=(1.-wet)*u_weather.z*(1.-smoothstep(570.,940.,span))
                   *(1.-smoothstep(11.,23.,altitude-ground))*grazing;
        if(film>.012){
            vec2 back=dir/max(span,1.)*(.75+4.8*grazing);
            vec4 gloss=streetEnergy(site+back,span,footprint)*.6+
                       streetEnergy(site+back*2.6,span,footprint)*.32;
            // What makes a wet street at night: every lamp drawn out into a streak towards the eye, up to
            // thirty metres long. The cube of the field keeps the lamps alone, so that a streak is narrower
            // than the pool of light it comes from.
            for(int i=0;i<5;i++){
                float at=float(i);
                vec4 lamp=streetBlock(site+back*(.9+at*(.85+.07*at)),2.,2560.,u_streetReady.z,vec4(0.));
                float core=max(lamp.r,lamp.g);
                gloss+=lamp*core*core*(.62-.09*at);
            }
            vec3 pull=gloss.r*AMBER+gloss.g*WHITE;
            source+=film*pull*(.72+.81*noise(site*1.46));
            moving*=1.+film*.54;
        }
    }
    // Light falls on what is there: markings, joints and grass are seen in it, and a dark street stays darker than a
    // pale square. What the picture holds here is the scene's own faint light on the same ground.
    float own=dot(color,vec3(.2126,.7152,.0722));
    vec3 paint=mix(vec3(1.),clamp(color/max(own,.012),.55,1.7),.5)*mix(.44,1.46,smoothstep(.012,.20,own));
    vec3 lit=(source*1.30+spill*1.70+bridge*.81)*wide*mix(paint,vec3(1.),wet)+moving*wide;
    if(upright>.45&&stands.z>.5&&lift<9.3&&ground> -999.){
        float busy=smoothstep(.10,.34,energy.r+energy.g)*smoothstep(.45,.9,upright);
        // One step into the house its roof has to stand over this place.
        if(busy>.02&&standingAt(delta-1.8*(outward.x*u_east+outward.y*u_north)).x>3.)
            lit+=1.15*shopBoards(site,lift,busy,footprint);
    }
    // Roll off the cores gradually but leave the faded street photograph.
    lit=.84*(1.-exp(-lit*1.42))*(1.-color*.54);
    return color+lit*low*u_streetEye.z*(1.-smoothstep(18500.,38000.,span));
}

// A short lens glow, sampled off the same color buffer before the grade.
// Threshold above ordinary facade albedo. No additional render target.
vec3 cityGlow(vec2 uv){
    vec3 c=textureLod(colorTexture,uv,0.).rgb;
    return c*smoothstep(.35,.90,max(c.r,max(c.g,c.b)));
}
vec3 cityHalo(){
    vec2 px=1./vec2(textureSize(colorTexture,0));
    vec2 uv=v_textureCoordinates;
    // Four places on a turned square, which lie in eight different rows and columns.
    vec2 a=px*vec2(1.9,.7),b=px*vec2(-.7,1.9);
    return .112*(cityGlow(uv+a)+cityGlow(uv-a)+cityGlow(uv+b)+cityGlow(uv-b));
}
`;
