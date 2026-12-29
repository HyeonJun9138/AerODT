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
// Preserve the national photograph including signs, mullions and roof
// equipment. A grazing pane catches more of the sky than a wall facing us.
// The specular lobe follows the actual scene sun; no environment cubemap.
vec3 dayFacade(vec3 photo,vec3 base,vec3 positionEC,vec3 normalEC,float direct,vec3 tint) {
    vec3 delta=czm_inverseViewRotation*positionEC;
    vec3 up=normalize(czm_viewerPositionWC*vec3(1.,1.,1.0067395));
    vec3 normal=czm_inverseViewRotation*normalEC;
    float wall=1.-smoothstep(.08,.62,abs(dot(up,normal)));
    float grey=dot(photo,vec3(.213,.715,.072));
    float light=dot(base,vec3(.213,.715,.072));
    float nearShare=1.-smoothstep(900.,3400.,length(delta));
    float neutral=1.-smoothstep(.04,.47,max(photo.g,max(photo.r,photo.b))-min(photo.g,min(photo.b,photo.r)));
    float blue=smoothstep(-.02,.1,photo.b-photo.r);
    float glass=wall*(1.-smoothstep(.085,.49,grey))*(.21+.32*neutral+.47*blue);
    vec3 eye=normalize(positionEC);
    float facing=clamp(abs(dot(eye,normalEC)),0.,1.);
    float fresnel=.055+.78*pow(1.-facing,4.5);
    vec3 reflected=reflect(eye,normalEC);
    float tilt=dot(czm_inverseViewRotation*reflected,up);
    float horizon=exp(-3.6*abs(tilt));
    vec3 sky=mix(vec3(.095,.13,.19),vec3(.37,.53,.74),smoothstep(-.67,.24,tilt));
    float cloud=u_cityWeather.x,rain=u_cityWeather.y,snow=u_cityWeather.z;
    float weather=min(1.,.73*cloud+.15*rain+.26*snow);
    sky=mix(sky,vec3(.45,.505,.568)+.14*horizon,weather);
    sky=mix(sky,tint,(.13+.33*horizon)*(1.-.48*weather));
    float dz=dot(delta,up),z=u_cityEye.z+dz+max(0.,dot(delta,delta)-dz*dz)/12742000.;
    vec2 site=u_cityEye.xy+vec2(dot(delta,streetE),dot(delta,streetN));
    vec2 side=vec2(dot(normal,streetE),dot(normal,streetN));
    float along=abs(side.x)>abs(side.y)?site.y:site.x;
    vec2 point=vec2(along/1.65,z/3.52);
    vec2 footprint=fwidth(point);
    vec2 fw=clamp(footprint*.5,vec2(.005),vec2(.5));
    vec2 frame=fract(point);
    float clear=paneBand(frame.x,.033,.967,fw.x)*paneBand(frame.y,.17,.95,fw.y);
    float variation=.83+.37*paneNoise(floor(point)).b;
    float spec=pow(max(0.,dot(reflected,czm_lightDirectionEC)),76.)*direct;
    // The source photograph already contains sunlight and deep shade.
    // Slight skylight in dark areas and a gentle shoulder keep both.
    vec3 color=mix(vec3(light),base,.90-.10*weather-.08*snow);
    color*=1.-.15*smoothstep(.48,1.,light);
    // Match shadow fill to the sky. Wet masonry goes darker and the
    // glazing reflects a wider, greyer part of the cloud cover.
    color+=mix(vec3(.008,.012,.022),vec3(.022,.026,.029),weather)*(1.-smoothstep(.045,.53,light));
    color*=1.-rain*wall*vec3(.159,.14,.116)*(1.-.58*glass);
    color+=vec3(.006,.009,.015)*wall*(1.-smoothstep(.0,.22,light));
    float amount=min(.23,(.028+fresnel*.35)*glass*variation*mix(.50,clear,nearShare));
    color=mix(color,sky,amount*(1.+.48*rain));
    color+=tint*spec*glass*nearShare*variation*clear*.28;
    // The distant prisms carry one colour per wall. Break up flat faces only
    // where the source lacks detail. Average the glazing below one floor/pixel.
    float flatWall=wall*(1.-smoothstep(.001,.035,fwidth(grey)))*(1.-nearShare);
    float floors=1.-smoothstep(.42,1.14,footprint.y);
    float opening=mix(.5,clear*variation,floors);
    color=mix(color,sky*.52+color*.14,flatWall*(.10+.28*opening)*neutral);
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
    vec3 warm=vec3(1.,.48,.135),cool=vec3(.24,.56,1.);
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
    vec3 city=vec3(.0009,.0016,.0033)*(.6+smoothstep(-.54,.02,rise));
    city+=mix(vec3(.025,.013,.004),vec3(.006,.014,.024),panes.g)*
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
vec3 nightFacade(vec3 colour, vec3 base, vec3 positionEC, vec3 normalEC) {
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
    vec2 point=vec2(along/1.68,z/3.52);
    vec2 fw=max(vec2(.005),abs(dFdx(point))+abs(dFdy(point)));
    vec2 halfPixel=clamp(.5*fw,.005,.5);
    vec2 cell=floor(point),f=fract(point);
    vec2 bayCell=floor(point/vec2(4.,1.));
    vec3 row=paneNoise(vec2(floor(across/28.),cell.y));
    vec3 zone=paneNoise(floor(site/vec2(41.,35.)));
    vec3 bay=paneNoise(bayCell);
    vec3 pane=paneNoise(cell+vec2(117.,-27.));
    float grey=dot(colour,vec3(.2126,.7152,.0722));
    float glass=1.-smoothstep(.047,.48,grey);
    float coolGlass=smoothstep(-.09,.10,colour.b-colour.r);
    float office=clamp(.56*zone.y+.31*coolGlass+.2*glass,0.,1.);
    float width=mix(.31,.455,office);
    float lower=mix(.31,.18,office);
    float upper=.86;
    float opening=paneBand(f.x,.50-width,.50+width,halfPixel.x);
    float band=paneBand(f.y,lower,upper,halfPixel.y);
    float lintel=paneBand(f.y,upper-.073,upper,halfPixel.y);
    float occupancy=bay.r*.69+row.x*.31+.13*zone.z;
    float occupied=smoothstep(.675,.778,occupancy);
    // Tall curtain walls have banks of lit offices. Low masonry and
    // riverside service structures keep more of their original texture.
    occupied*=mix(.21,1.,smoothstep(38.,58.,z));
    occupied*=mix(.64,1.09,smoothstep(.31,.87,office));
    float lamp=.11+1.1*bay.z*bay.z+.38*row.z+.43*pow(row.z,8.);
    float warmth=clamp(.54*bay.y+.21*row.y+.24*zone.x+.04*pane.y,0.,1.);
    vec3 tint=mix(vec3(1.,.41,.105),vec3(.39,.73,1.0),smoothstep(.25,.78,warmth));
    vec3 lampColor=mix(tint,vec3(1.,.87,.63),.32*(1.-abs(2.*warmth-1.)));
    float shade=mix(.095,1.,smoothstep(.08,.58,pane.x));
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
    float glow=bankLight*.021*paneBand(f.y,.11,.965,halfPixel.y);
    float lit=bankLight*shade*opening*(band*room+.22*lintel)+glow;
    lit=mix(lit,bankLight*.24*band,smoothstep(.27,1.05,fw.x));
    float filtered=bankLight*.151;
    lit=mix(lit,filtered,smoothstep(.43,1.10,fw.y));
    vec3 block=paneNoise(floor(point/vec2(9.,3.)));
    // A tiny window cannot cover an entire pixel. At distance resolve
    // groups of rooms, then whole buildings, with a stable colour and
    // gently brighter upper floors instead of uniform grey districts.
    float rise=smoothstep(104.,160.,z);
    float cluster=smoothstep(.48,.86,block.x)*(.45+.55*zone.z);
    float district=.0022+(.031+.056*rise)*cluster;
    float remote=smoothstep(3.4,10.0,detail);
    float average=.0044+(.006+.021*zone.y)*rise;
    lit=mix(lit,district,smoothstep(.71,1.8,max(fw.x*.27,fw.y)));
    lit=mix(lit,average,remote);
    float fade=smoothstep(.19,1.4,detail);
    vec3 bank=mix(vec3(1.,.54,.25),vec3(.37,.67,1.),smoothstep(.23,.78,zone.y));
    vec3 emission=mix(lampColor,bank,fade*.89)*lit*mix(.28+1.23*glass,.83+.41*glass,fade);
    if(z>67.&&vertical>.01)emission+=districtLighting(site,z,min(fw.y*3.52,14.));
    // Restrained vertical accent lighting on taller glass towers. Use the
    // same metric axis as the glazing, so a rotating camera cannot drag it.
    float highrise=rise*glass*glass*smoothstep(.29,.7,office);
    float tape=paneBand(f.x,.043,.127,halfPixel.x)*step(.92,paneNoise(vec2(cell.x,31.)).x);
    float accent=tape*highrise*(1.-smoothstep(.31,.93,detail));
    emission+=.59*accent*mix(vec3(.16,.53,1.),vec3(1.,.55,.23),smoothstep(.38,.68,paneNoise(vec2(cell.x,43.)).x));
    if(vertical>.01&&detail<1.15){
        emission+=facadeWash(point,z,glass,detail,zone,across);
        if(detail<.31&&glass>.045)
            emission+=glazingReflection(delta,normal,up,axis,point,detail)*glass*opening*band*(1.-smoothstep(.20,.31,detail));
    }
    // Deep blue glazing and quieter roofs keep the city's lights legible.
    vec3 moon=mix(vec3(.17,.205,.32),vec3(.16,.20,.33),vertical);
    vec3 unlit=base*moon*(1.-u_cityWeather.y*.16);
    unlit+=vec3(.0014,.00165,.0021)*u_cityWeather.z;
    unlit+=vertical*vec3(.00085,.0013,.0024)*(1.-.42*band);
    return mix(base,unlit+vertical*emission,u_cityNight);
}`;
