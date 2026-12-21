// One colour pass, shared by day/night and both catalogues. The ordinary
// depth buffer still occludes the silhouettes; atmosphere_pass applies the
// same optical depth as for the foreground. No screen overlay or pick ID.
import {towerFrame} from './skyline_mesh.js';

const literals=v=>'vec3('+v.map(x=>x.toFixed(6)).join(',')+')';
const axis=name=>literals(towerFrame(name).up);
const origin=name=>literals(towerFrame(name).point);

// A tower in the photo database can already be a simplified rectangular
// stand-in at medium range. Only substitute its upper structure. Never cut
// a hole in a district before the replacement is actually drawable.
export const TOWER_CUT=`
bool cityTowerReplaced(vec3 p, float threshold){
    if (u_citySwap.x>=threshold) {
        vec3 d=p-${origin('namsan')};
        float h=dot(d,${axis('namsan')});
        vec3 side=d-h*${axis('namsan')};
        if(h>45. && h<264. && dot(side,side)<484.) return true;
    }
    if (u_citySwap.y>=threshold) {
        vec3 d=p-${origin('lotte')};
        float h=dot(d,${axis('lotte')});
        vec3 side=d-h*${axis('lotte')};
        if (h>47. && h<610. && dot(side,side)<mix(5700.,2420.,smoothstep(60.,430.,h))) return true;
    }
    return false;
}`;

export const SKY_VERTEX=`
in vec3 position3DHigh;
in vec3 position3DLow;
in vec4 towerProfile;
in vec2 towerSide;
in float batchId;
out vec4 v_profile;
out vec2 v_panel;
out vec3 v_delta;
void main(){
    vec4 position=czm_computePosition();
    v_profile=towerProfile;
    v_panel=towerSide;
    v_delta=position.xyz;
    gl_Position=czm_modelViewProjectionRelativeToEye*position;
}`;
export const SKY_FRAGMENT=`
void main(){
    czm_materialInput mi;
    mi.s=0.;mi.st=vec2(0.);mi.str=vec3(0.);mi.normalEC=vec3(0.,0.,1.);
    mi.tangentToEyeMatrix=mat3(1.);mi.positionToEyeEC=vec3(0.);
    czm_material m=czm_getMaterial(mi);
    out_FragColor=vec4(m.emission,1.);
}`;

// skyClip is a camera-relative ground centre and the rendered VWorld
// radius in metres. skyBlend.xy selects the two non-prismatic landmarks.
// No cell coordinates come from screen pixels or from the wall clock.
export const SKY_MATERIAL=`
in vec4 v_profile;
in vec2 v_panel;
in vec3 v_delta;
float towerHash(vec2 p){
    vec3 t=fract(p.xyx*vec3(.1031,.1030,.0973));
    t+=dot(t,t.yzx+33.33);
    return fract((t.x+t.y)*t.z);
}
czm_material czm_getMaterial(czm_materialInput mi){
    float kind=floor(v_profile.z+.00001);
    float seed=fract(v_profile.z);
    float dist=length(v_delta);
    float z=v_profile.y;
    float height=v_profile.w;
    float vertical=clamp(z/height,0.,1.);
    float night=skyBlend.w;
    float threshold=buildingThreshold();
    vec3 normal=normalize(cross(dFdx(v_delta),dFdy(v_delta)));
    float dz=max(.03,fwidth(z));
    float dx=max(.01,fwidth(v_profile.x));
    float sidePixel=clamp(fwidth(v_panel.x),.001,1.);
    if(kind>7.5){
        if(threshold>(kind<8.5?skyBlend.x:skyBlend.y))discard;
    }else{
        float reach=skyBlend.z*mix(.59,1.,smoothstep(96.,265.,height));
        float city=1.-smoothstep(.90*skyClip.w,.99*skyClip.w,length(v_delta-skyClip.xyz));
        float share=skyStyle.y*(1.-smoothstep(.78*reach,reach,dist));
        if(threshold<=city||threshold>share)discard;
    }
    float sun=max(.0,dot(czm_viewRotation*normal,czm_lightDirectionEC));
    float facing=abs(dot(normal,normalize(v_delta)));
    float rim=pow(1.-facing,3.);
    float f=min(v_panel.x,1.-v_panel.x);
    float edge=1.-smoothstep(.003,.016+min(.23,sidePixel*.64),f);
    float crest=1.-smoothstep(1.3,3.6+min(dz,10.),height-z);
    float roof=v_panel.y;
    vec3 tint=mix(vec3(.75,.80,.84),vec3(.50,.63,.72),seed);
    if(kind<1.5)tint=mix(vec3(.72,.69,.65),vec3(.84,.85,.84),seed);
    if(kind==3.)tint=vec3(.83,.65,.37);
    if(kind==5.)tint=mix(vec3(.52,.68,.77),vec3(.69,.24,.17),edge*.55);
    if(kind==9.)tint=vec3(.72,.81,.85);
    float value=.58+.37*skyStyle.x*sun+.09*rim+.035*vertical;
    vec3 day=tint*(value-.035*roof);
    // Glass catches a neutral part of the sky; the warm component follows
    // the same directional light as the real tiled facades.
    day*=mix(vec3(1.),vec3(1.09,.93,.78),skyStyle.z*sun);
    vec2 blocks=vec2(v_profile.x/7.,z/4.);
    float room=towerHash(floor(blocks)+seed*119.);
    float soft=towerHash(floor(blocks/vec2(3.,3.))+seed*81.);
    float occupancy=mix(smoothstep(.45,.75,room),.24+.41*soft,smoothstep(1.,5.,max(dx,dz)));
    occupancy=mix(occupancy,.34+.19*seed,smoothstep(8.,26.,max(dz,dx)));
    float windowRow=mix(smoothstep(.17,.28,fract(blocks.y))*(1.-smoothstep(.87,.95,fract(blocks.y))),
        .63,smoothstep(.5,3.5,dz));
    vec3 lamp=mix(vec3(1.,.66,.35),vec3(.52,.78,1.),smoothstep(.16,.78,seed));
    vec3 lit=vec3(.052,.067,.108)+vec3(.032,.042,.069)*facing;
    lit+=lamp*occupancy*windowRow*(.37+.18*seed)*(1.-roof);
    lit+=vec3(.78,.78,.80)*(.125*edge+.15*crest);
    if(kind==3.)lit+=vec3(.49,.24,.056)*(.34+edge*.56+crest*.45);
    if(kind==4.)lit+=vec3(.30,.52,.69)*(.49*edge+.71*crest);
    if(kind==5.){
        float red=1.-smoothstep(.009,.051+.28*sidePixel,f);
        lit+=vec3(.66,.094,.045)*max(red,.83*crest);
    }
    if(kind==8.){
        // Tapered concrete, the restaurant / observation ring and red
        // and white antenna sections are separate parts of the same mesh.
        day=vec3(.91,.885,.816)*value;
        lit=mix(vec3(.12,.41,.71),vec3(.62,.89,.97),pow(facing,1.75))*(.67+.32*vertical);
        if(z>122.&&z<150.){
            float glazing=step(124.6,z)*step(z,144.);
            day=mix(day,vec3(.25,.35,.43)+vec3(.22)*rim,glazing);
            float floors=.54+.46*max(windowRow,step(1.7,dz)*.55);
            lit=mix(vec3(.58,.82,1.),vec3(1.,.70,.33)*floors,glazing);
            if(abs(z-136.)<1.15||abs(z-124.)<1.25||abs(z-145.)<1.15)lit=vec3(.9,.98,1.);
        }
        if(z>154.8){
            float red=step(.5,fract((z-155.)/29.));
            day*=mix(vec3(1.),vec3(.9,.18,.105),red);
            lit=mix(vec3(.94,.94,1.),vec3(1.,.19,.07),red)*(.62+.32*facing);
        }
        if(z>height-4.)lit=vec3(1.,.19,.085);
    }else if(kind==9.){
        float crown=smoothstep(431.,514.,z);
        float seam=1.-smoothstep(.07,.26,abs(v_panel.x-.5));
        float lightWash=.13+.17*vertical;
        vec3 cool=vec3(.43,.74,1.);
        lit+=cool*(lightWash+.10*seam);
        lit=mix(lit,(vec3(.4,.68,.94)+vec3(.13,.15,.08)*facing)*(.85+.14*vertical),crown);
        lit+=vec3(.36,.27,.14)*crest;
        day+=vec3(.06)*crown;
    }
    czm_material m=czm_getDefaultMaterial(mi);
    m.emission=mix(day,lit,night);
    m.alpha=1.;
    return m;
}`;
