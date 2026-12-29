import {DISTRICT_LANDMARKS,LANDMARKS,siteFrame,towerFrame} from './skyline_mesh.js';

// Metres in a single orientation over the Korean peninsula. Dot the camera
// in double precision and add camera-relative offsets on the GPU. Rounding
// an ECEF building position in the fragment shader moves rows of windows as
// the camera travels. This frame never follows the camera's heading.
const lon=127.5*Math.PI/180,lat=36.5*Math.PI/180;
export const EAST=[-Math.sin(lon),Math.cos(lon),0];
export const NORTH=[-Math.sin(lat)*Math.cos(lon),-Math.sin(lat)*Math.sin(lon),Math.cos(lat)];
const project=(p,axis)=>p.x*axis[0]+p.y*axis[1]+p.z*axis[2];
export function cityEye(camera,result){
  result.x=project(camera.positionWC,EAST);
  result.y=project(camera.positionWC,NORTH);
  result.z=camera.positionCartographic.height;
  return result;
}
const vector=axis=>'vec3('+axis.map(v=>v.toFixed(9)).join(',')+')';
const siteOffset=({lon,lat,base},tower)=>{
  const [x,y,z]=(tower?towerFrame(tower):siteFrame(lon,lat,base)).point;
  const component=a=>project({x,y,z},a).toFixed(3);
  return 'vec2('+component(EAST)+','+component(NORTH)+')';
};
function districtWall(key){
  const p=DISTRICT_LANDMARKS[key],a=p.yaw*Math.PI/180;
  const tone=key.startsWith('parc')?'vec3(.68,.027,.012)':key==='gold'?'vec3(.59,.29,.044)':
      key==='trade'?'vec3(.34,.52,.82)':'vec3(.48,.73,.95)';
  const basis='vec2('+Math.cos(a).toFixed(6)+','+Math.sin(a).toFixed(6)+')';
  // Bounding test before the oriented panel. Ignore low annexes, trees
  // and station roofs even where two adjacent towers are very close.
  return `
    d=site-${siteOffset(p)};
    if(dot(d,d)<2450.&&z<${(p.height+p.base+18).toFixed(1)}){
        vec2 line=${basis};
        vec2 wall=abs(vec2(dot(d,line),dot(d,vec2(-line.y,line.x))));
        vec2 gap=vec2(${(p.width*.5).toFixed(2)},${(p.depth*.5).toFixed(2)})-wall;
        if(min(gap.x,gap.y)>-5.){
            float rise=z-${p.base.toFixed(1)};
            float upper=smoothstep(${(p.height-9).toFixed(1)},${(p.height-2).toFixed(1)},rise);
            float corner=1.-smoothstep(1.,5.4+pixel*.57,max(gap.x,gap.y));
            float crown=1.-smoothstep(0.,6.+pixel,abs(z-${(p.height+p.base-4).toFixed(1)}));
            float podium=smoothstep(32.,64.,rise);
            float tape=max(.80*corner,max(.52*crown,.21*upper));
            return ${tone}*podium*(${key==='gold'?'.118':'.022'}+tape*min(.72,3.8/(pixel+1.)));
        }
    }`;
}
const districtShader=Object.keys(DISTRICT_LANDMARKS).map(districtWall).join('');
export const FACADE_LIGHTS=`
const vec3 streetE = ${vector(EAST)};
const vec3 streetN = ${vector(NORTH)};
vec3 paneNoise(vec2 cell) {
    vec3 v = fract(mod(cell.xyx, 4096.0) * vec3(0.1031, 0.1030, 0.0973));
    v += dot(v, v.yxz + 33.33);
    return fract((v.xxy + v.yxx) * v.zyx);
}
float paneBand(float f, float start, float end, float halfPixel) {
    // Fraction of a screen pixel that lies inside this opening.
    return clamp((min(end,f+halfPixel) - max(start,f-halfPixel))/(2.0*halfPixel),0.0,1.0);
}
// What a pane shows of its surroundings, by how far up or down it throws the look: streets, horizon, sky.
vec3 paneSky(float tilt,vec3 tint,float weather) {
    float horizon=exp(-3.6*abs(tilt));
    vec3 sky=mix(vec3(.095,.13,.19),vec3(.37,.53,.74),smoothstep(-.67,.24,tilt));
    sky=mix(sky,vec3(.45,.505,.568)+.14*horizon,weather);
    return mix(sky,tint,(.13+.33*horizon)*(1.-.48*weather));
}
// Preserve the national photograph including signs, mullions and roof
// equipment. A grazing pane catches more of the sky than a wall facing us.
// The specular lobe follows the actual scene sun; no environment cubemap.
// known: the share of glass where the wall was painted by block_faces_shader.js, below zero for a
// photograph, whose glass has to be guessed from its colour. A program that draws painted walls only is
// compiled with CITY_TOLD: their windows are drawn already, so nothing of a pane is worked out again.
// No derivative is taken in here: one inside a branch pulls everything before it out of the branch.
vec3 dayFacade(vec3 photo,vec3 base,float known,vec3 positionEC,vec3 normalEC,float direct,vec3 tint) {
    vec3 up=normalize(czm_viewerPositionWC*vec3(1.,1.,1.0067395));
    vec3 normal=czm_inverseViewRotation*normalEC;
    float wall=1.-smoothstep(.08,.62,abs(dot(up,normal)));
    float grey=dot(photo,vec3(.213,.715,.072));
    float light=dot(base,vec3(.213,.715,.072));
    float neutral=1.-smoothstep(.04,.47,max(photo.g,max(photo.r,photo.b))-min(photo.g,min(photo.b,photo.r)));
    float blue=smoothstep(-.02,.1,photo.b-photo.r);
    float glass=known>=0.?known:wall*(1.-smoothstep(.085,.49,grey))*(.21+.32*neutral+.47*blue);
    float cloud=u_cityWeather.x,rain=u_cityWeather.y,snow=u_cityWeather.z;
    float weather=min(1.,.73*cloud+.15*rain+.26*snow);
    // The source photograph already contains sunlight and deep shade.
    // Slight skylight in dark areas and a gentle shoulder keep both.
    vec3 color=mix(vec3(light),base,.90-.10*weather-.08*snow);
    color*=1.-.15*smoothstep(.48,1.,light);
    // Match shadow fill to the sky. Wet masonry goes darker and the
    // glazing reflects a wider, greyer part of the cloud cover.
    color+=mix(vec3(.008,.012,.022),vec3(.022,.026,.029),weather)*(1.-smoothstep(.045,.53,light));
    color*=1.-rain*wall*vec3(.159,.14,.116)*(1.-.58*glass);
    color+=vec3(.006,.009,.015)*wall*(1.-smoothstep(.0,.22,light));
    // A roof or a bare wall mirrors nothing. Most of a city is one of the two.
    if(glass<.004)return color;
    float away=length(positionEC);
    vec3 eye=positionEC/away;
    float facing=clamp(abs(dot(eye,normalEC)),0.,1.);
    float fresnel=.055+.78*pow(1.-facing,4.5);
    vec3 reflected=reflect(eye,normalEC);
    vec3 sky=paneSky(dot(czm_inverseViewRotation*reflected,up),tint,weather);
#ifdef CITY_TOLD
    float clear=1.,nearShare=1.,variation=1.015,most=.62,share=.62;
#else
    vec3 delta=czm_inverseViewRotation*positionEC;
    float nearShare=1.-smoothstep(900.,3400.,away);
    float dz=dot(delta,up),z=u_cityEye.z+dz+max(0.,away*away-dz*dz)/12742000.;
    vec2 site=u_cityEye.xy+vec2(dot(delta,streetE),dot(delta,streetN));
    vec2 side=vec2(dot(normal,streetE),dot(normal,streetN));
    float along=abs(side.x)>abs(side.y)?site.y:site.x;
    vec2 point=vec2(along/1.65,z/3.52);
    // The width of a pixel from its distance and slant: a derivative in here would be taken for every pixel.
    float px=away*2./(czm_projection[1][1]*czm_viewport.w);
    vec2 fw=clamp(vec2(px/max(.1,facing)/1.65,px/3.52)*.5,vec2(.005),vec2(.5));
    vec2 frame=fract(point);
    float clear=paneBand(frame.x,.033,.967,fw.x)*paneBand(frame.y,.17,.95,fw.y);
    float variation=.83+.37*paneNoise(floor(point)).b,most=.23,share=.35;
#endif
    float spec=pow(max(0.,dot(reflected,czm_lightDirectionEC)),76.)*direct;
    float amount=min(most,(.028+fresnel*share)*glass*variation*mix(.50,clear,nearShare));
    color=mix(color,sky,amount*(1.+.48*rain));
    color+=tint*spec*glass*nearShare*variation*clear*.28;
    return color;
}
// Broad spill from recessed lights between bays. In elevation, a grazing
// beam spreads up its own panel. Filter the strips as they cross a pixel.
// Neutral stone picks up the warmer wash, glass gets a much narrower edge.
vec3 facadeWash(vec2 grid,float z,float glass,float detail,vec3 zone,float across){
    float tier=floor(grid.y/8.);
    vec3 style=paneNoise(vec2(floor(across/38.),tier));
    float arcade=smoothstep(.54,.83,style.x);
    float stone=mix(.45,1.,1.-glass);
    float height=fract(grid.y*.125)*8.;
    float reach=smoothstep(.15,.57,height)*(1.-smoothstep(.70,4.6,height));
    float bay=abs(fract(grid.x*.25+.5)-.5);
    float flare=.026+.041*min(4.,height);
    float cone=1.-smoothstep(flare*.28,flare+detail*.062,bay);
    vec3 warm=vec3(1.,.62,.28),cool=vec3(.80,.90,1.);
    vec3 wash=mix(warm,cool,smoothstep(.49,.85,style.b));
    float wallLight=arcade*stone*cone*reach*(1.-smoothstep(.24,.99,detail));
    float glow=.00055+.0017*zone.r+.00088*style.g;
    float low=1.-smoothstep(45.,92.,z);
    return wash*wallLight*(.017+.025*low)+warm*glow*low;
}
// A rough, angle-dependent reflection of the nearby banks of lights.
// Only at the scale of clear glass. A rough reflection cannot resolve
// an individual room at distance. No second view or cubemap is drawn.
vec3 glazingReflection(vec3 delta,vec3 normal,vec3 up,vec2 axis,vec2 grid,float detail){
    vec3 reflected=reflect(normalize(delta),normal);
    float grazing=1.-clamp(abs(dot(normal,normalize(delta))),0.,1.);
    float rise=dot(reflected,up);
    vec3 tangent=streetE*axis.x+streetN*axis.y;
    vec2 point=grid+vec2(dot(tangent,reflected)*26.,rise*11.);
    vec2 band=point/vec2(3.,1.7);
    vec3 panes=paneNoise(floor(band));
    vec2 light=smoothstep(vec2(.14,.17),vec2(.42,.45),.5-abs(fract(band)-.5));
    float visible=(1.-smoothstep(.10,.28,detail))*(1.-smoothstep(.05,.59,rise));
    vec3 city=vec3(.0016,.0015,.0015)*(.6+smoothstep(-.54,.02,rise));
    city+=mix(vec3(.025,.016,.008),vec3(.016,.017,.019),panes.g)*
          light.x*light.y*smoothstep(.49,.88,panes.r)*visible;
    return city*(.26+1.8*grazing*grazing);
}
// Light the surfaces already supplied by VWorld at the same geographic
// anchors as the skyline mesh. Depth, occlusion and fog still apply.
vec3 districtLighting(vec2 site,float z,float pixel){
    if(z<67.)return vec3(0.);
    vec2 d=site-${siteOffset(LANDMARKS.namsan,'namsan')};
    if(z>303.&&z<520.&&dot(d,d)<524.){
        float h=z-${LANDMARKS.namsan.base.toFixed(1)};
        vec3 lamp=vec3(.065,.26,.57)*mix(.37,.89,smoothstep(43.,125.,h));
        if(h>122.&&h<150.){
            float ring=max(1.-smoothstep(.2,1.5,abs(h-136.)),1.-smoothstep(9.,11.,abs(h-134.)));
            lamp=mix(vec3(.26,.44,.69),vec3(.45,.205,.054),ring);
            if(abs(h-136.)<.9||abs(h-124.)<1.1||abs(h-145.)<1.1)lamp=vec3(.59,.73,.91);
        }
        if(h>=155.)lamp=mix(vec3(.42,.49,.55),vec3(.85,.055,.015),step(.5,fract((h-155.)/29.)));
        return lamp*(.72+.21*smoothstep(86.,141.,h));
    }
    d=site-${siteOffset(LANDMARKS.lotte,'lotte')};
    if(z>84.&&z<650.&&dot(d,d)<mix(5150.,1640.,smoothstep(83.,450.,z))){
        float crown=smoothstep(464.,553.,z);
        return mix(vec3(.017,.061,.118),vec3(.24,.48,.74),crown)*smoothstep(84.,171.,z);
    }
    ${districtShader}
    return vec3(0.);
}
// panes: the grid of the painted windows with its step from pixel to pixel (zw).
vec3 nightFacade(vec3 colour, vec3 base, float known, vec4 panes, vec3 positionEC, vec3 normalEC) {
    vec3 delta = czm_inverseViewRotation * positionEC;
    vec3 up = normalize(czm_viewerPositionWC * vec3(1.0,1.0,1.0067395));
    vec3 normal = czm_inverseViewRotation * normalEC;
    float vertical = 1.0 - smoothstep(0.13,0.51,abs(dot(normal,up)));
    // Height referenced to the ellipsoid. First-order earth curvature
    // corrects the tangent-plane drop with distance.
    float dz = dot(delta,up);
    float z = u_cityEye.z + dz + max(0.0,dot(delta,delta)-dz*dz)/12742000.0;
    vec2 site = u_cityEye.xy + vec2(dot(delta,streetE),dot(delta,streetN));
    vec2 side = vec2(dot(normal,streetE),dot(normal,streetN));
    vec2 axis = abs(side.x)>abs(side.y) ? vec2(0.,1.) : vec2(1.,0.);
    if (min(abs(side.x),abs(side.y))>0.4142*max(abs(side.x),abs(side.y)))
        axis=vec2(1.,-sign(side.x*side.y))*.70710678;
    float along=dot(site,axis);
    float across=dot(site,vec2(-axis.y,axis.x));
#ifdef CITY_TOLD
    // A painted wall lights the windows it has.
    vec2 point=panes.xy,fw=max(vec2(.005),panes.zw);
#else
    vec2 point=vec2(along/1.68,z/3.52);
    vec2 fw=max(vec2(.005),abs(dFdx(point))+abs(dFdy(point)));
#endif
    vec2 halfPixel=clamp(.5*fw,.005,.5);
    vec2 cell=floor(point),f=fract(point);
    vec2 bayCell=floor(point/vec2(4.,1.));
    vec3 row=paneNoise(vec2(floor(across/28.),cell.y));
    vec3 zone=paneNoise(floor(site/vec2(41.,35.)));
    vec3 bay=paneNoise(bayCell);
    vec3 pane=paneNoise(cell+vec2(117.,-27.));
    float grey=dot(colour,vec3(.2126,.7152,.0722));
    float glass=known>=0.?.30+.60*known:1.-smoothstep(.047,.48,grey);
    float coolGlass=smoothstep(-.09,.10,colour.b-colour.r);
    float office=smoothstep(.42,.70,.62*zone.y+.31*coolGlass+.14*glass);
    float width=mix(.31,.455,office);
    float lower=mix(.31,.18,office);
    float upper=.86;
    float opening=paneBand(f.x,.50-width,.50+width,halfPixel.x);
    float band=paneBand(f.y,lower,upper,halfPixel.y);
    float lintel=paneBand(f.y,upper-.073,upper,halfPixel.y);
    // Seen close, a painted wall says itself where its glass is: no lamp shines through a pier or beside a small window.
    float told=step(0.,known)*(1.-smoothstep(.12,.36,max(fw.x,fw.y))),hole=mix(1.,smoothstep(.05,.50,known),told);
    opening=mix(opening,hole,told);band=mix(band,1.,told);lintel*=1.-told;
    // Eight in the evening: in every second home somebody is in, and not in all of its rooms. An office leaves whole
    // floors lit and others dark.
    float home=step(.47,bay.r)*mix(.10,1.,step(.30,pane.z)),work=step(.44,row.x)*mix(.07,1.,step(.20,bay.r));
    float occupied=mix(home,work,office);
    float lamp=mix(.30+.95*bay.z*bay.z+.25*pane.x,.42+.40*row.z,office);
    // White tubes and panels beside warmer lamps: no two rooms of a house quite the same.
    float warmth=fract(bay.y*3.7+.17*pane.y);
    vec3 tint=warmth<.40?vec3(1.,.60,.25):warmth<.70?vec3(1.,.80,.54):vec3(.93,.97,1.);
    vec3 lampColor=mix(tint,mix(vec3(1.,.90,.72),vec3(.86,.95,1.),row.y),office);
    float shade=mix(.22,1.,smoothstep(.06,.50,pane.x));
    float curtain=mix(.23,1.,smoothstep(pane.y*.52,pane.y*.52+.09,f.y));
    float room=.68;
    if(max(fw.x,fw.y)<.29&&occupied>.01) {
        // Intersect a ray behind the glazing with an office bay. Distinct
        // ceiling, back wall, partitions, blinds and a low furniture line.
        vec2 start=fract(point/vec2(4.,1.));
        vec3 tangent=streetE*axis.x+streetN*axis.y;
        vec2 dir=vec2(dot(delta,tangent)/6.72,dz/3.52)/max(abs(dot(delta,normal)),.1*length(delta));
        vec2 boundary=mix(start,1.-start,step(vec2(0.),dir))/max(abs(dir),vec2(.00001));
        float depth=min(4.4,min(boundary.x,boundary.y));
        vec2 inside=start+dir*depth;
        float sideWall=1.-smoothstep(.015,.07,min(inside.x,1.-inside.x));
        float fittings=1.-smoothstep(.065,.18,abs(fract(inside.x*3.+.18)-.5));
        float bounce=.44+.54*smoothstep(.30,.87,inside.y);
        float ceiling=smoothstep(.88,.995,inside.y);
        float blindLine=1.-smoothstep(.05,.15,abs(fract(f.y*12.)-.45));
        float blinds=(.27+.73*curtain)*(1.-.21*blindLine*(1.-smoothstep(.033,.07,fw.y)));
        room=bounce*(1.-.46*sideWall)*blinds;
        room+=ceiling*(.23+.78*fittings);
        room*=.37+.63*smoothstep(.12,.31,inside.y+.09*pane.z);
        room=mix(room,.68,smoothstep(.13,.28,max(fw.x,fw.y)));
    }
    // Filter illumination in display space. Resolve bays after individual
    // panes become sub-pixel. A uniform linear floor here turns whole
    // districts grey at distance after gamma correction.
    float detail=max(fw.x,fw.y);
    float bankLight=occupied*lamp;
    float glow=bankLight*.030*paneBand(f.y,.11,.965,halfPixel.y)*hole;
    float lit=bankLight*shade*opening*(band*room+.22*lintel)+glow;
    // Windows thinner than a pixel become the mean of their flat, flats that of a few floors, these that of the house:
    // a fine warm grain as far as there are houses, which neither goes out nor glitters.
    float share=mix(.20,.34,office);
    lit=mix(lit,bankLight*.95*share*band/.60,smoothstep(.27,1.05,fw.x));
    lit=mix(lit,bankLight*.95*share,smoothstep(.43,1.10,fw.y));
    vec3 block=paneNoise(floor(point/vec2(9.,3.)));
    // The upper floors of the towers are brighter, the houses of one quarter differ from those of the next.
    float rise=smoothstep(104.,160.,z);
    float evening=mix(.047,.064,office)*(.60+.80*zone.z)*(1.+.45*rise);
    float painted=step(0.,known);
    lit=mix(lit,evening*(.18+2.5*block.x*block.x),smoothstep(.71,1.8,max(fw.x*.27,fw.y)));
    lit=mix(lit,evening,smoothstep(3.4,10.0,detail));
    float fade=smoothstep(.19,1.4,detail);
    vec3 bank=mix(vec3(1.,.74,.46),vec3(1.,.93,.86),mix(block.y,zone.x,smoothstep(2.,8.,detail)));
    vec3 emission=mix(lampColor,bank,smoothstep(.71,1.8,max(fw.x*.27,fw.y)))*lit*mix(mix(.52+.85*glass,.16+1.42*glass,painted),.83+.41*glass,fade);
#ifdef CITY_TOLD
    // The street front: shop windows, a few of them shut, and over each a narrow board in its own colour.
    float front=clamp((halfPixel.y-point.y)/(2.*halfPixel.y),0.,1.)*step(point.y-halfPixel.y,0.);
    if(front>.002){
        vec3 shop=paneNoise(vec2(floor(point.x/3.),floor(across/9.)+61.));
        float open=mix(step(.34,shop.x),.66,smoothstep(1.,4.,fw.x)),strip=paneBand(point.y,-.25,-.05,halfPixel.y);
        vec3 board=shop.y<.55?vec3(1.,.90,.74):shop.y<.68?vec3(1.,.30,.20):shop.y<.80?vec3(.30,.62,1.):shop.y<.90?vec3(.35,1.,.55):vec3(1.,.66,.20);
        board=mix(board,vec3(1.,.82,.62),smoothstep(1.,4.,fw.x));
        vec3 window=mix(vec3(1.,.80,.56),vec3(1.,.95,.88),step(.4,shop.z))*mix(.06+.44*hole,.22,fade);
        emission=mix(emission,open*mix(window,board*.42,strip),front);
    }
#endif
    if(z>67.&&vertical>.01)emission+=districtLighting(site,z,min(fw.y*3.52,14.));
    // Restrained vertical accent lighting on taller glass towers. Use the
    // same metric axis as the glazing, so a rotating camera cannot drag it.
    float highrise=rise*glass*glass*smoothstep(.29,.7,office);
    float tape=paneBand(f.x,.043,.127,halfPixel.x)*step(.92,paneNoise(vec2(cell.x,31.)).x);
    float accent=tape*highrise*(1.-smoothstep(.31,.93,detail));
    emission+=.34*accent*mix(vec3(.62,.80,1.),vec3(1.,.72,.42),smoothstep(.38,.68,paneNoise(vec2(cell.x,43.)).x));
    // A stair hall burns on every landing, one above the other.
    float hall=step(.915,paneNoise(vec2(floor(cell.x*.5),71.+floor(across/28.))).y)*(1.-office)*paneBand(f.y,.38,.72,halfPixel.y)*
        paneBand(fract(point.x*.5),.36,.64,.5*halfPixel.x)*(1.-smoothstep(.31,1.2,detail));
    emission=mix(emission,vec3(1.,.90,.74)*.26,hall*(.35+.65*glass)*mix(1.,hole,told));
    if(vertical>.01&&detail<1.15){
        emission+=facadeWash(point,z,glass,detail,zone,across);
        if(detail<.31&&glass>.045)
            emission+=glazingReflection(delta,normal,up,axis,point,detail)*glass*opening*band*(1.-smoothstep(.20,.31,detail));
    }
    // The glow of the sky over a city: neutral, a little warm, the same on every kind of ground (atmosphere_pass.js).
    const vec3 moon=vec3(.160,.152,.145);
    vec3 unlit=base*moon*(1.-u_cityWeather.y*.16)*(1.-.20*painted);
    unlit+=vec3(.0030,.0030,.0031)*u_cityWeather.z;
    unlit+=vertical*vec3(.0012,.0011,.0010)*(1.-.42*band);
    // The clipped shrubs of a roof garden belong to the photographed house, and no room lies behind a leaf.
    float leaf=(1.-painted)*smoothstep(.05,.15,(colour.g-max(colour.r,colour.b))/max(colour.g,.02));
    return mix(base,unlit+vertical*emission*(1.-leaf),u_cityNight);
}`;
