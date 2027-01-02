import {snowSurface} from './aircraft_snow.js';
import {stickAngles,leverAngle} from './cockpit_inceptors.js';
import {aircraftWeatherUniforms,setAircraftWeather} from './aircraft_finish.js';
import {KP2_WIPER} from './airframe_lighting.js';
import {kp2PaneFunction} from './windscreen_rain.js';
export {kp2PaneFunction};

// One environment vector per Cesium scene. CustomShader reads the same object
// for every frame, including after a camera or aircraft model swap.
const skies=new WeakMap();
const finite=(value,fallback)=>Number.isFinite(value)?value:fallback;
const saturate=value=>Math.min(1,Math.max(0,value));

export function skyVector(C,scene){
  let value=scene&&skies.get(scene);
  if(!value){
    value=new C.Cartesian4(1,0,0,0);
    if(scene)skies.set(scene,value);
  }
  return value;
}

export function updateAircraftLight(C,scene,parameters,elapsed){
  const v=skyVector(C,scene), precipitation=parameters?.precipitation;
  v.x=saturate(finite(parameters?.tones?.daylight,1));
  v.y=saturate(finite(precipitation?.rain,0));
  v.z=saturate(finite(precipitation?.snow,0));
  v.w=finite(elapsed,0);
  setAircraftWeather(C,scene,v,parameters?.overcast);
}

// The glass borrows the live opaque texture, just for the translucent
// draw. A CustomShader texture uniform would own, upload and destroy it.
export function bindPaneView(shader,scene){
  if(!shader?.uniformMap)return;
  const {u_kp2Sky:sky,u_kp2Flow:flow}=shader.uniforms;
  shader.uniformMap.u_kp2Outside=()=>{
    const fallback=scene?.context?.defaultTexture??shader._defaultTexture;
    if(flow.value.w<=0||sky.value.y+.32*sky.value.z<=.001)return fallback;
    return scene?.aerodtAtmosphere?.paneBackdrop?.()??fallback;
  };
}

export function airframeUniforms(C,scene){
  return {
    ...aircraftWeatherUniforms(C,scene),
    u_kp2Sky:{type:C.UniformType.VEC4,value:skyVector(C,scene)},
    u_kp2Flow:{type:C.UniformType.VEC4,value:new C.Cartesian4(0,-1,0,1)},
    u_kp2Wipe:{type:C.UniformType.VEC4,value:new C.Cartesian4(1,0,0,0)},
    u_kp2Lamps:{type:C.UniformType.VEC4,value:new C.Cartesian4(1,1,0,0)},
    u_kp2Demist:{type:C.UniformType.VEC4,value:new C.Cartesian4(1,0,.5,.5)},
    u_kp2Panel:{type:C.UniformType.VEC4,value:new C.Cartesian4(1,0,0,0)},
    u_kp2Hands:{type:C.UniformType.VEC4,value:new C.Cartesian4(0,0,0,0)},
    u_kp2Seated:{type:C.UniformType.VEC4,value:new C.Cartesian4(0,0,0,0)}
  };
}

// Each view has at most one live manual session. Resolve the owner by
// that session, even if a different aircraft is selected. Store just the
// vector needed to clear a released model. A replay without recorded
// commands stays at the authored neutral pose.
const heldHands=new WeakMap();
const handsOf=model=>model&&!model.isDestroyed?.()?model.customShader?.uniforms?.u_kp2Hands?.value:undefined;
// Puts the pilot's hands of this aircraft where the stick and the lever stand ({pitch, roll, yaw, throttle}). The one
// writer of the pose: the map's flown aircraft (updatePilotHands) and the flight room's own come through here.
export function poseHands(model,controls) {
  const hands=handsOf(model);
  if (!hands) return;
  const angles=stickAngles(controls??{});
  // All four stops are within +/-30 degrees. Send sine once per frame
  // and recover the positive cosine, including on lower-precision GPUs.
  hands.x=Math.sin(angles.pitch);
  hands.y=Math.sin(angles.roll);
  hands.z=Math.sin(angles.yaw);
  hands.w=Number.isFinite(controls?.throttle)?Math.sin(leverAngle(controls.throttle)):0;
}
export function updatePilotHands(globe) {
  const state=globe.cockpit?.readControls?.();
  let hands,flown;
  if (state && state.active!==false) {
    const single=state.entity_id==='preview:selected-flight';
    const rig=single?globe.flightLayer:globe.items?.get(state.entity_id);
    const sample=single?rig?.sample:rig&&globe.entityScene?.manualSample?.(rig);
    const model=rig?.model;
    if (sample?.manual) hands=handsOf(flown=model);
  }
  const last=heldHands.get(globe);
  if (last!==hands) {
    if (last) last.x=last.y=last.z=last.w=0;
    if (hands) heldHands.set(globe,hands);
    else heldHands.delete(globe);
  }
  if (hands) poseHands(flown,state);
}

export function applyPanelState(model,{brightness=1,warning=false,caution=false,inside=false}={}){
  if(!model||model.isDestroyed?.())return false;
  const shader=model.customShader,p=shader?.uniforms?.u_kp2Panel?.value;
  if(!p){
    // The other aircraft wear the seat's shader (seat_glass.js): the panel's brightness is one number there.
    const held=shader?.uniforms?.u_seatPanel,level=saturate(finite(brightness,1));
    if(!held||!inside||held.value===level)return false;
    shader.setUniform('u_seatPanel',level);
    return true;
  }
  const x=saturate(finite(brightness,1)), y=warning?1:0, z=caution?1:0, w=inside?1:0;
  if(p.x===x&&p.y===y&&p.z===z&&p.w===w)return false;
  p.x=x;p.y=y;p.z=z;p.w=w;
  return true;
}

// Close LOD only. Negative UV1 codes are assigned by build_kp2_finish.py.
// No per-vehicle cube maps, screen copies, ray marches or texture allocations.
const kp2EnvironmentFunction=`${snowSurface}
vec3 kp2Environment(vec3 ray,vec3 up,float day) {
    float h=dot(ray,up);
    float sky=smoothstep(-.12,.18,h);
    vec3 ground=mix(vec3(.076,.082,.091),vec3(.25,.274,.272),smoothstep(-.92,-.02,h));
    vec3 vault=mix(vec3(.73,.83,.92),vec3(.095,.267,.49),smoothstep(.03,.88,h));
    float horizon=1.-smoothstep(.01,.13,abs(h-.028));
    vec3 zenith=mix(ground,vault,sky)+horizon*vec3(.092,.082,.073);
    float sun=max(0.,dot(ray,czm_lightDirectionEC));
    float cloud=u_aircraftWeather.w;
    zenith=mix(zenith,vec3(.42,.46,.50),sky*cloud*.62);
    vec3 light=vec3(1.,.91,.76)*(pow(sun,22.)*.20+pow(sun,480.)*1.25)*(1.-cloud);
    return mix(vec3(.004,.009,.021)+horizon*vec3(.045,.031,.019),
               zenith+light,day);
}`;

// KP-2C has a white moulded insert in place of the cabin and glazing.
// The second component of its paint label holds baked sky access minus
// three. Only fixed parts attenuate it, leaving free rotors and hinges.
export const kp2cFinishFunction=`${kp2EnvironmentFunction}
void kp2Wood(FragmentInput fsInput,inout czm_modelMaterial m,float exposure) {
    vec2 grain=fsInput.attributes.texCoord_0;
    float wave=grain.y*1430.+1.13*sin(grain.x*47.)+.53*sin(grain.x*84.);
    float visible=(1.-smoothstep(1.2,4.4,fwidth(wave)))*(1.-smoothstep(.08,.55,exposure));
    float fibre=sin(wave)+.38*sin(wave*2.03);
    float day=u_kp2Sky.x;
    vec3 n=normalize(fsInput.attributes.normalEC);
    float sun=abs(dot(n,czm_lightDirectionEC));
    vec3 lacquer=vec3(1.32,1.23,1.04)*(1.+visible*.135*fibre);
    m.diffuse*=lacquer;
    m.roughness=.32+.07*visible*fibre-.062*u_kp2Sky.y;
    m.emissive+=m.diffuse*(.15+day*(1.14+1.75*sun));
}
void applyKp2Finish(FragmentInput fsInput,inout czm_modelMaterial m,float inside) {
    vec2 tag=fsInput.attributes.texCoord_1;
    float id=-tag.x;
    if(id<20.5||id>39.5)return;
    float day=u_kp2Sky.x;
    float rain=u_kp2Sky.y,snow=u_kp2Sky.z;
    float wetSky=clamp(rain+snow,0.,1.);
    vec3 view=normalize(-fsInput.attributes.positionEC);
    vec3 n=normalize(fsInput.attributes.normalEC);
    if(dot(n,view)<0.)n=-n;
    vec3 up=czm_viewRotation*normalize(czm_viewerPositionWC);
    float sky=clamp(dot(n,up)*.5+.5,0.,1.);
    float direct=max(0.,dot(n,czm_lightDirectionEC));
    float grazing=pow(1.-clamp(dot(view,n),0.,1.),4.);
    vec3 reflection=reflect(-view,n);
    vec3 gloss=kp2Environment(reflection,up,day);
    vec3 base=m.diffuse;
    if(id>38.5){
        m.emissive+=base*(2.4-1.5*day);
        return;
    }
    if(id<25.5){
        float access=clamp(tag.y+3.,.25,1.);
        vec3 irradiance=mix(vec3(.127,.105,.086),vec3(.492,.557,.648),sky*sky);
        irradiance+=vec3(.63,.545,.438)*direct*(1.-.8*wetSky);
        m.emissive+=base*access*(irradiance*day*(1.-.18*wetSky)
                    +mix(vec3(.052,.032,.025),vec3(.016,.036,.069),sky)*(1.-day));
        m.emissive+=gloss*(.077+grazing*(.26+.19*rain))*(.37+.63*access);
        m.diffuse*=mix(vec3(.133,.161,.193),vec3(.91,.931,.965),day)*(.48+.52*access);
        float powder=settledSnow(fsInput.attributes.positionMC,dot(n,up),u_snowCover);
        rain=min(1.,rain+u_snowCover.w);
        m.specular*=1.-.84*powder;
        m.emissive=mix(m.emissive,irradiance*day*.39,powder);
        m.roughness=clamp(m.roughness-.081*rain+.39*powder,.14,.84);
        m.diffuse=mix(m.diffuse,vec3(.78,.85,.955)*(.18+.82*day),powder);
        return;
    }
    // Keep carbon and tyres dark. Catch grazing light on fittings and
    // give machined surfaces a wider sky reflection than composite.
    float metal=id<28.5?clamp(tag.y,0.,1.):(id<30.?.85:.06);
    m.emissive+=base*(vec3(.41,.44,.48)*day*(.58+.42*sky)+vec3(.041,.043,.049));
    m.emissive+=gloss*(.028+.09*grazing+.165*metal);
    m.diffuse*=.24+.76*day;
    m.roughness=clamp(m.roughness-.115*metal-.066*rain,.18,.86);
}`;

// Five lever pivots and two rotating pointer inlays. Static housings and
// tick marks remain batched with the rest of the panel.
export const overheadVertexShader=`
// The detailed pilot lives in the seat's authored (x forward, y up,
// z right) frame. Both meshes share the original material and draw.
// Rotate the hand and lever as one part about the cockpit pivot.
vec3 kp2Grip(vec3 v,vec3 s){
    vec3 p=vec3(v.z,v.y,-v.x);
    vec3 c=sqrt(max(vec3(0.),1.-s*s));
    p.xz=mat2(c.z,-s.z,s.z,c.z)*p.xz;
    p.xy=mat2(c.y,s.y,-s.y,c.y)*p.xy;
    p.yz=mat2(c.x,s.x,-s.x,c.x)*p.yz;
    return vec3(-p.z,p.y,p.x);
}
// Shortest arc from one unit bone axis to another. The controls have
// mechanical travel limits, so opposite directions are unreachable.
vec3 kp2Swing(vec3 p,vec3 from,vec3 to){
    vec3 a=cross(from,to);
    return p+cross(a,p)+cross(a,cross(a,p))/(1.+dot(from,to));
}
vec3 kp2Pilot(vec3 p,float code){
    bool stick=code<5.5;
    vec3 sine=stick?u_kp2Hands.xyz:vec3(u_kp2Hands.w,0.,0.);
    if(dot(sine,sine)<1.e-12)return p;
    float k=code-(stick?2.:6.);
    float side=stick?1.:-1.;
    vec3 pivot=vec3(.205,stick?.263:.265,.305*side);
    vec3 hand=pivot+kp2Grip(p-pivot,sine);
    if(k>=3.)return hand;

    // Neutral joints from kp2a_cabin_people.pilot_pose, in pilot-local
    // model units (the full-size pilot of the true-size KP-2A, 2026-12-14).
    // Keep bone lengths. At the limit the shoulder follows the reaching
    // arm instead of stretching the forearm.
    vec3 shoulder=vec3(-.01256446,.61118429,.12712446*side);
    vec3 elbow=stick?vec3(.00825387,.41857110,.21593374):vec3(-.00706301,.42177319,-.22466155);
    vec3 wrist=stick?vec3(.14789518,.30693194,.28225423):vec3(.14805269,.33524642,-.29404203);
    vec3 target=pivot+kp2Grip(wrist-pivot,sine);
    vec3 axis=normalize(target-shoulder);
    vec3 pole=vec3(-1.,-.75,.22*side);
    vec3 bend=normalize(pole-axis*dot(pole,axis));
    float a=length(elbow-shoulder),b=length(wrist-elbow);
    float d=length(target-shoulder);
    float excess=max(0.,d-(a+b-.003));
    float slide=excess<.002?excess*excess*250.:excess-.001;
    d-=slide;
    vec3 start=shoulder+slide*axis;
    float along=(d*d+a*a-b*b)/(2.*d);
    vec3 mid=start+axis*along+bend*sqrt(max(0.,a*a-along*along));
    vec3 upper=start+kp2Swing(p-shoulder,(elbow-shoulder)/a,(mid-start)/a);
    vec3 lower=mid+kp2Swing(p-elbow,(wrist-elbow)/b,(target-mid)/b);
    return k<=1.?mix(p,upper,k):k<=2.?mix(upper,lower,k-1.):mix(lower,hand,k-2.);
}
// Pivots at the individual necks in the five seat frames. A bounded
// phase with integer frequencies can wrap and seek without snapping.
vec3 kp2Seated(vec3 p,float code){
    float id=floor((code-10.)*.5);
    float weight=code-10.-2.*id;
    bool pilot=id<.5;
    float t=u_kp2Seated.x, amount=weight*(pilot?1.:u_kp2Seated.y);
    vec2 neck=pilot?vec2(-.01589,.67466):id<1.5?vec2(-.06844,.61119):
              id<2.5?vec2(-.07285,.64100):id<3.5?vec2(-.07561,.65963):vec2(-.07450,.65218);
    vec3 pivot=vec3(neck,0.);
    vec3 q=p-pivot;
    float slow=sin((7.+id)*t+id*2.44);
    float glance=sign(slow)*smoothstep(.48,.94,abs(slow));
    float down=smoothstep(.58,.96,sin((5.+id)*t+id*4.11-.32));
    float breath=sin((21.+id)*t+id*5.45);
    float yaw=((pilot?.090:.188)*glance+.017*sin(13.*t+id))*amount;
    float pitch=((pilot?-.135:-.089)*down+.013*breath)*amount;
    q.xy=mat2(cos(pitch),sin(pitch),-sin(pitch),cos(pitch))*q.xy;
    q.xz=mat2(cos(yaw),sin(yaw),-sin(yaw),cos(yaw))*q.xz;
    q.y+=amount*breath*.00086;
    return pivot+q;
}
void vertexMain(VertexInput vsInput,inout czm_modelVertexOutput vsOutput){
    vec2 tag=vsInput.attributes.texCoord_1;
    if(tag.x==-28.&&tag.y>2.){
        // Pivot at the sill. Interpolate the four baked depths along
        // the curved canopy rather than swinging a flat blade through it.
        vec2 origin=vec2(${KP2_WIPER.sill},${KP2_WIPER.centre});
        vec2 p=vsOutput.positionMC.yz-origin;
        float c=u_kp2Wipe.x,s=u_kp2Wipe.y;
        mat2 turn=mat2(c,-s,s,c);
        vec2 q=turn*p;
        float r=length(p);
        float t=3.*clamp((r-q.x)/max(.00001,r-p.x),0.,1.4);
        vec4 d=vec4(tag.y,2.+vsInput.attributes.texCoord_0,vsOutput.positionMC.x);
        vsOutput.positionMC=vec3(dot(d,vec4(-(t-1.)*(t-2.)*(t-3.),3.*t*(t-2.)*(t-3.),
            -3.*t*(t-1.)*(t-3.),t*(t-1.)*(t-2.)))/6.,origin+q);
    }else if(tag.x==-30.&&tag.y>10.&&u_kp2Seated.z>.5){
        vsOutput.positionMC=kp2Seated(vsOutput.positionMC,tag.y);
    }else if(tag.x==-30.&&tag.y>=2.&&tag.y<=9.){
        vsOutput.positionMC=kp2Pilot(vsOutput.positionMC,tag.y);
    }else if(tag.x==-36.&&tag.y>.5&&tag.y<5.5){
        vec2 pivot=vec2(1.972,1.451);
        float selected=tag.y<1.5?u_kp2Lamps.x:tag.y<2.5?u_kp2Lamps.y:
                       tag.y<3.5?u_kp2Lamps.z:tag.y<4.5?u_kp2Lamps.w:u_kp2Demist.x;
        float neutral=tag.y<2.5||tag.y>4.5?1.:0.;
        float a=(neutral-selected)*.84570785;
        float c=cos(a),s=sin(a);
        vsOutput.positionMC.xy=pivot+mat2(c,s,-s,c)*(vsOutput.positionMC.xy-pivot);
    }else if(tag.x==-36.&&tag.y>5.5&&tag.y<7.5){
        bool fan=tag.y<6.5;
        vec2 pivot=vec2(1.972,fan?.085:.115);
        float a=((fan?u_kp2Demist.z:u_kp2Demist.w)-.5)*4.1887902;
        float c=cos(a),s=sin(a);
        vsOutput.positionMC.xz=pivot+mat2(c,-s,s,c)*(vsOutput.positionMC.xz-pivot);
    }
}`;

export const kp2FinishFunction=`
uniform sampler2D u_kp2Outside;
${kp2PaneFunction}
${kp2EnvironmentFunction}
// Only wet pixels read the city. A convex drop sees the ground near its
// upper edge and the sky below. Where the opaque buffer has no sky yet,
// use the overcast light. No screen copy or retained frame.
vec3 kp2Bend(vec2 slope,float day,float detail,float wet){
    float daylight=.035+.965*day;
    vec3 sky=vec3(.66,.708,.75)*daylight;
    vec3 distant=vec3(.27,.31,.34)*daylight;
    vec3 through=mix(distant,sky,smoothstep(-.48,.68,-slope.y));
    if(detail>0.&&textureSize(u_kp2Outside,0).x>1){
        vec2 at=(gl_FragCoord.xy-czm_viewport.xy)/czm_viewport.zw;
        vec2 shift=slope*.057*vec2(czm_projection[0][0],czm_projection[1][1]);
        vec4 nearRay=textureLod(u_kp2Outside,clamp(at-.36*shift,.001,.999),0.);
        vec4 farRay=textureLod(u_kp2Outside,clamp(at-shift,.001,.999),0.);
        // In the flight viewer the clear background has alpha zero.
        vec3 lens=mix(sky,nearRay.rgb,smoothstep(.0,.9,nearRay.a))*.38
                 +mix(sky,farRay.rgb,smoothstep(.0,.9,farRay.a))*.62;
        through=mix(through,lens,detail*(.86-.18*wet));
    }
    return through;
}

vec3 kp2WaterLight(vec2 slope,vec2 local,float day,float detail,float wet){
    vec3 ray=kp2Bend(slope,day,detail,wet);
    float beadRim=smoothstep(.48,.98,length(local));
    // Refraction inside the cap, a dark edge towards the sky, a narrow
    // caustic below it and a softer reflection of the sky above.
    float lower=smoothstep(.08,.86,-local.y);
    float upper=smoothstep(.08,.79,local.y);
    float glint=1.-smoothstep(.07,.54,length(local-vec2(-.26,.38)));
    float caustic=(1.-smoothstep(.07,.32,abs(length(local)-.68)))*lower;
    float light=.11+.89*day;
    vec3 color=ray*(1.08-.22*beadRim-.22*upper);
    color+=vec3(.87,.94,1.)*light*(.36*glint+.31*caustic+.17*lower+.056*beadRim);
    // The opaque colour is display-referred. The airframe pipeline will
    // tone-map, then convert this return to display space exactly once.
    return color*color+.028*light;
}
void applyKp2Finish(FragmentInput fsInput,inout czm_modelMaterial m,float inside) {
    vec2 tag=fsInput.attributes.texCoord_1;
    float id=-tag.x;
    if(id<20.5||id>39.5)return;
    float day=u_kp2Sky.x;
    float rain=u_kp2Sky.y;
    float snow=u_kp2Sky.z;
    vec3 eye=-fsInput.attributes.positionEC;
    float dist2=max(.001,dot(eye,eye));
    vec3 view=eye*inversesqrt(dist2);
    vec3 up=czm_viewRotation*normalize(czm_viewerPositionWC);
    vec3 n=normalize(fsInput.attributes.normalEC);
    if(id==28.&&tag.y>2.){
        // Derive the moving rubber and arm normals from the displaced surface.
        vec3 face=cross(dFdx(eye),dFdy(eye));
        if(dot(face,face)>1.e-18)n=normalize(face);
        m.normalEC=n;
    }
    if(dot(view,n)<0.)n=-n;
    float sunlit=clamp(dot(n,up)*.5+.5,0.,1.);
    float incidence=clamp(dot(n,view),0.,1.);
    float fresnel=pow(1.-incidence,4.);
    vec3 reflection=reflect(-view,n);
    vec3 ambient=vec3(.36,.43,.53)*(.09+.91*day);
    // Cesium's ambient probe also captures the day imagery under a midnight
    // light. Follow local irradiance on the enamel, not the map texture.
    float wetSky=clamp(rain+snow,0.,1.);
    vec3 probe=mix(vec3(.155,.177,.216),vec3(.85,.87,.89),day);
    probe*=mix(.76,1.,sunlit)*(1.-.23*wetSky);
    vec3 base=m.diffuse;
    if(id>38.5){
        // A broad pulse on the two anti-collision lenses. Position lights
        // stay steady. No extra light objects or full-screen bloom.
        float pulse=1.-smoothstep(.024,.173,abs(fract(u_kp2Sky.w*.89)-.52));
        if(tag.y>.5){
            m.diffuse*=.31;
            m.emissive=vec3(1.,.022,.01)*(.012+u_kp2Lamps.y*(.024+2.35*pulse));
        }else{
            m.emissive*=u_kp2Lamps.x*(1.+(.31+.83*fresnel)*(1.-day));
            m.diffuse*=.24+.76*u_kp2Lamps.x;
        }
        return;
    }
    if(id>37.5){
        m.diffuse*=probe;
        m.specular*=.26+.72*day;
        return;
    }
    if(id<23.5){
        // One reflection per laminate. The other physical face contributes
        // only absorption. A passenger looking out can still see the runway.
        bool outside=id<21.5;
        // From the seat we see the back of the outer laminate. A clearcoat
        // normal facing away makes its Fresnel term one and suppresses all
        // colour from the water underneath. Use the same side as the glass.
#ifdef USE_CLEARCOAT
        m.clearcoatNormal=n;
#endif
        if(id>22.5){
            m.alpha=.48;
            m.diffuse=vec3(.026,.036,.043);
            m.specular=vec3(.017);
            m.roughness=.44;
            return;
        }
        float band=smoothstep(.13,.98,tag.y);
        bool mainSide=gl_FrontFacing;
        bool cabin=inside>.5;
        float weight=mainSide?1.:.10;
        float alpha=outside?(.263+.55*fresnel+.22*band):(.039+.095*fresnel+.077*band);
        if(cabin&&outside)alpha*=.36;
        m.alpha=clamp(weight*alpha,0.,.81);
        m.diffuse=vec3(.019,.032,.041);
        m.roughness=outside?.112:.215;
        m.specular=outside?vec3(.024):vec3(.004);
        float wet=clamp(rain+snow*.32,0.,1.);
        vec3 reflected=kp2Environment(reflection,up,day);
        vec3 tint=vec3(.019,.063,.083)*(day+.12);
        reflected=mix(reflected,vec3(.286,.332,.368),wetSky*.62*day);
        m.emissive=mix(tint,reflected,(outside?.79:.16)+.17*fresnel)*mix(1.,.46,band);
        if(wet>.001 && outside && dist2<45.){
            vec2 uv=fsInput.attributes.texCoord_0;
            vec2 dx=dFdx(uv)*kp2PaneMm,dy=dFdy(uv)*kp2PaneMm;
            vec4 bead=kp2PaneDrops(uv,fsInput.attributes.positionMC.z,wet,u_kp2Sky.w,u_kp2Wipe,u_kp2Flow);
            float film=min(1.,bead.z+.72*bead.w)*(1.-smoothstep(6.,45.,dist2));
            if(film>.018){
                vec2 gradient=vec2(dot(dx,bead.xy),dot(dy,bead.xy));
                vec2 slope=gradient*sqrt(min(1.,dot(bead.xy,bead.xy))/max(.0001,dot(gradient,gradient)));
                vec3 water=kp2WaterLight(slope,bead.xy,day,u_kp2Flow.w,wet);
                float alpha=.70*film*min(1.,film*2.7);
                m.alpha=alpha+(1.-alpha)*m.alpha;
                float share=alpha/max(.001,m.alpha);
                m.diffuse*=1.-share;
                m.specular*=1.-share;
                m.emissive=mix(m.emissive,water,share);
            }
        }
        if(!outside && u_kp2Demist.y>.001 && dist2<72.){
            // Moisture on the cabin side builds first at the gasket. The
            // demister changes this film without washing rain off the outside.
            float edge=clamp(band+.64*(1.-incidence),0.,1.);
            float mist=u_kp2Demist.y*weight*(.43+.57*edge);
            m.alpha=min(.67,m.alpha+mist*.62);
            m.roughness+=mist*.39;
            m.emissive+=mist*vec3(.6,.712,.768)*(.26+.54*day);
        }
        return;
    }
    if(id<25.5||abs(id-29.)<.5){
        bool alloy=id>28.5;
        float coat=alloy?.092:(id>24.5?.068:.049);
        float wet=min(1.,rain+u_snowCover.w)*(.34+.66*sunlit);
        // Far glints broaden rather than sparkling one pixel on one frame.
        float distant=smoothstep(95.,23000.,dist2);
        m.roughness=clamp(m.roughness-.073*wet+.087*distant,.15,.83);
        m.diffuse*=probe;
        m.specular*=mix(vec3(.26,.30,.4),vec3(.97),day);
        m.emissive+=base*ambient*(.061+.11*sunlit);
        // Cool skylight above, warmer city spill below. Broad grazing
        // reflections stay visible on the rounded nose in a dark scene.
        m.emissive+=base*(1.-day)*mix(vec3(.062,.036,.018),vec3(.01,.032,.066),sunlit);
        m.emissive+=kp2Environment(reflection,up,day)*(coat+fresnel*(.165+.081*wet))
                    *(.42+.58*sunlit);
        if(id<24.5 && abs(tag.y)>.001){
            vec3 lamp=tag.y>0.?vec3(.014,.88,.35):vec3(1.,.043,.011);
            m.emissive+=lamp*(tag.y*tag.y)*(.56-.49*day)*u_kp2Lamps.x;
        }
        float powder=alloy?0.:settledSnow(fsInput.attributes.positionMC,dot(n,up),u_snowCover);
        if(powder>0.){
            m.specular*=1.-.84*powder;
            m.emissive=mix(m.emissive,vec3(.12,.14,.18)*day,powder);
            m.diffuse=mix(m.diffuse,vec3(.77,.84,.9)*probe,powder);
            m.roughness=mix(m.roughness,.85,powder);
        }
        return;
    }
    if(id>26.5&&id<28.5){
        // The rivets and seals are one opaque draw with per-vertex metalness.
        if(id<27.5&&tag.y< -1.5){
            float lamp=max(u_kp2Lamps.z,u_kp2Lamps.w);
            m.emissive+=vec3(3.65,3.48,3.12)*lamp;
            m.roughness=.18;
            return;
        }
        float metal=tag.y>2. ? .19 : (tag.y<0.?smoothstep(.04,.32,-tag.y)*.64:tag.y);
        if(tag.y<0.)base=vec3(.88,.98,1.04)*(-tag.y);
        m.diffuse=base*(1.-.56*metal)*probe;
        m.specular=mix(vec3(.035),base,metal*.64)*(.25+.75*day);
        m.roughness=.63-.36*metal;
        m.emissive+=base*(ambient*(.39+.53*sunlit)+vec3(.065,.051,.04));
        m.emissive+=metal*kp2Environment(reflection,up,day)*.063;
        return;
    }
    if(abs(id-30.)<.5){
        float face=step(.8,tag.y);
        vec3 ceiling=1.-fsInput.attributes.color_1.rgb;
        m.diffuse*=mix(vec3(.32,.35,.37),vec3(.74,.758,.78),day);
        m.emissive+=base*face*vec3(.18,.151,.124)*(1.-day);
        m.emissive+=base*(vec3(.24,.198,.162)*(.66+.20*day)
                           +ambient*(.33+face*.33)+ceiling*1.55);
        m.roughness=max(m.roughness,.39);
        return;
    }
    if(abs(id-31.)<.5){
        m.diffuse*=probe;
        m.emissive+=base*ambient*.46+vec3(.012,.015,.018)*sunlit*(.11+day);
        return;
    }
    float power=mix(.06,1.,u_kp2Panel.x);
    // Dim the panel independently from the emissive flight displays. Only
    // the inlaid legends and control surfaces receive the local night wash.
    float backlight=(1.-smoothstep(.04,.48,day))*power;
    // Small lettering occupies a fraction of a texel in the wider views.
    // Recover the low end of the emissive mask without lifting black areas: a painted face holds up to
    // .006 of picture noise, which came out as a teal wash and as streaks across the lettering.
    if(backlight>0. && (id==26. || id==37.)){
        m.emissive+=sqrt(max(m.emissive-.006,vec3(0.)))*vec3(1.35,2.05,1.8)*backlight;
    }
    if(abs(id-26.)<.5 && tag.y>.5){
        // The faceplate is in the roof's shadow. Preserve the inlaid
        // lettering as the panel dims and put a soft edge on the lacquer.
        if(tag.y<1.5){
            float ink=smoothstep(.033,.36,max(base.r,max(base.g,base.b)));
            vec3 glow=m.emissive*(.16+1.46*power);
            m.emissive=glow+base*(.079+.28*day+.23*power);
            m.emissive+=(1.-ink)*vec3(.021,.025,.032)*(.71+.29*day);
            m.emissive+=ink*base*vec3(.24,.29,.26)*power;
            m.emissive+=ink*vec3(.42,.66,.58)*backlight;
            m.diffuse*=.36+.54*day;
            m.specular*=.4;
            m.roughness=max(.43,m.roughness);
        }else if(tag.y<2.5){
            // Frosted lens. Falloff toward the rim keeps the shade visible.
            m.emissive=vec3(.41,.365,.259)*(.13+.87*power)*(.53+.47*incidence);
            m.diffuse*=.105;
            m.specular*=.28;
            m.roughness=.43;
        }else if(tag.y<3.5){
            m.diffuse*=probe;
            m.emissive+=base*(ambient*(.43+.2*sunlit)+vec3(.095,.094,.086));
            m.emissive+=kp2Environment(reflection,up,day)*(.006+.02*fresnel);
            m.roughness=max(.61,m.roughness);
        }else{
            m.diffuse*=probe;
            m.emissive+=base*vec3(.38,.51,.43)*(.24+.37*power+.6*sunlit);
            m.emissive+=vec3(.037,.054,.057)*backlight;
            m.emissive+=kp2Environment(reflection,up,day)*(.039+.117*fresnel);
            m.specular*=.58;
            m.roughness=.53;
        }
    }else if(id>31.5&&id<33.5){
        float litSignal=id<32.5?u_kp2Panel.y:u_kp2Panel.z;
        m.emissive=base*(.043+litSignal*1.69*power);
        m.diffuse*=.34+.43*litSignal;
        m.roughness=.31;
    }else if(abs(id-34.)<.5){
        m.emissive=vec3(.13,.167,.153)*power+vec3(.08,.18,.14)*backlight;
    }else if(abs(id-35.)<.5){
        m.emissive+=vec3(.003,.006,.011)*power;
        m.roughness=.23;
    }else{
        vec3 bounce=vec3(.49,.596,.72)*(.14+.86*day)*(.56+.44*sunlit);
        vec3 wash=vec3(.12,.137,.146)*power;
        m.emissive=m.emissive*(.1+.9*power)*1.5+base*(bounce+wash);
        float bezel=step(36.5,id);
        m.emissive+=vec3(.014,.024,.029)*backlight*(.7+.5*sunlit+.45*fresnel);
        m.emissive+=(.0026+.0088*day)*vec3(.68,.81,1.)
                    *(.63+bezel+.53*sunlit+fresnel);
        if(abs(id-36.)<.5){
            m.emissive+=kp2Environment(reflection,up,day)*(.13+.19*fresnel);
            m.emissive+=base*vec3(.13,.13,.11)*(.36+.64*power);
            if(tag.y>5.5)m.emissive+=vec3(.25,.48,.39)*power;
        }
    }
}`;
