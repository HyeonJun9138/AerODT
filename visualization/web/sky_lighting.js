// The UAM look is a lighting preset. Use the preset sun and night key
// light for the two discs, rather than introducing a second ephemeris.
// Half a degree across in perspective. Chord distance stays precise when
// dot(ray, light) would round to 1 at the centre of a small zoomed disc.
export const FLIGHT_SKY_GLSL=`
uniform vec4 u_climate; // overcast, night clarity, east and north wind
uniform sampler2D u_lunarMap;
vec3 nightKey(){return normalize(czm_inverseViewRotation*czm_lightDirectionEC);}
float skyDisc(float radius,float range,float pixel){
    float edge=clamp(pixel*.68,.000012,radius);
    return (1.-smoothstep(radius-edge,radius+edge,range))*min(1.,4.*radius*radius/(pixel*pixel));
}
vec3 lunarSurface(vec3 sky,vec3 dir,vec3 ray,vec3 up,float range,float pixel){
    float radius=.00454;
    if(range>radius+pixel)return sky;
    vec3 side=normalize(cross(dir,up)),top=cross(side,dir);
    vec2 xy=vec2(dot(ray,side),dot(ray,top))/radius;
    float z=sqrt(max(0.,1.-dot(xy,xy)));
    vec3 normal=xy.x*side+xy.y*top-z*dir;
    float incidence=dot(normal,u_sunDirection);
    float light=smoothstep(-.04,.055+min(.22,pixel*16.),incidence);
    float albedo=.84;
    if(textureSize(u_lunarMap,0).x>1){
        vec2 uv=vec2(.5+atan(xy.x,max(.0001,z))*.15915494,.5-asin(clamp(xy.y,-1.,1.))*.31830989);
        float surface=dot(textureLod(u_lunarMap,uv,0.).rgb,vec3(.30,.58,.12));
        float textureDetail=1.-smoothstep(.0004,.0019,pixel);
        albedo=clamp(.86+(surface-.56)*mix(.30,1.24,textureDetail),.49,1.11);
    }
    // Low reflected light on the dark limb, and a terminator oriented
    // toward the same sun that lights the buildings.
    vec3 limb=vec3(.074,.099,.147);
    vec3 lit=vec3(1.08,1.036,.91)*(.75+.31*sqrt(max(incidence,0.)));
    vec3 body=mix(limb,lit,light)*albedo;
    return mix(sky,body,skyDisc(radius,range,pixel)*(.28+.72*u_climate.y));
}

vec3 flightSky(vec3 base,vec3 ray,float mu,float facing,float fade){
    vec3 up=cross(u_east,u_north);
    float height=max(0.,mu);
    float pixel=2./max(32.,czm_viewport.w*czm_projection[1][1]);
    float cloud=u_climate.x;
    vec3 sky=base;
    if(u_sun.z>.01){
        float altitude=dot(u_sunDirection,up);
        float evening=1.-smoothstep(.065,.49,altitude);
        float sundown=1.-smoothstep(.045,.24,altitude);
        float forward=facing*facing;forward*=forward;
        float halo=forward*forward*forward;
        float beam=halo*halo*halo;
        vec3 blue=mix(vec3(.153,.403,.728),vec3(.144,.245,.455),evening);
        vec3 amber=mix(vec3(.798,.876,.957),vec3(.976,.579,.311),evening);
        vec3 horizon=mix(u_hazeHorizon,amber,.27+.69*forward);
        float air=exp(-height*mix(4.32,6.65,evening));
        vec3 scatter=mix(blue,horizon,air);
        vec3 aureole=mix(vec3(.81,.876,.94),vec3(.99,.73,.441),evening);
        scatter=mix(scatter,aureole,(.16*forward+.28*halo+.24*beam)*(1.-.70*cloud));
        vec3 overcast=mix(vec3(.73,.782,.819),vec3(.46,.545,.64),sqrt(height));
        scatter=mix(scatter,overcast,.86*cloud);
        // Cesium's native sky is already clipped close to the light.
        // Recover a colour gradient there before the small solar disc.
        float blend=min(.992,.23+.23*cloud+.25*evening+.66*forward+.20*halo+
          .39*(1.-cloud)*(1.-evening));
        sky=mix(base,scatter,blend);
        if(facing>.928&&cloud<.99){
            vec3 delta=ray-u_sunDirection;
            float rr=dot(delta,delta),range=sqrt(rr);
            float core=.000103/(rr+.000103);
            float veil=.0058/(rr+.0058);
            float strength=u_sun.x*(1.-.81*cloud)*smoothstep(-.005,.023,mu)*smoothstep(.93,.977,facing);
            vec3 warm=mix(vec3(1.,.996,.954),vec3(1.,.736,.338),sundown);
            sky+=warm*(.223*core+.082*veil)*strength;
            vec3 white=mix(vec3(1.12,1.115,1.10),vec3(1.34,1.18,.89),sundown);
            sky=mix(sky,white,skyDisc(.00465,range,pixel)*strength);
        }
    }else{
        vec3 dome=mix(vec3(.027,.055,.112),vec3(.058,.138,.209),exp(-height*4.65));
        // The points are already dimmed by the city horizon and the
        // station. Apply cloud extinction and aerial perspective later.
        vec3 points=max(base-vec3(.021,.049,.078),vec3(0.));
        sky=dome+points*(u_climate.y>.001?1.24:0.);
        if(u_climate.y<=.001||mu<=0.)return mix(base,sky,fade);
        vec3 moon=nightKey();
        vec3 delta=ray-moon;
        float rr=dot(delta,delta);
        // Low haze around the moon. It is not a disc painted on top of a cloud.
        float bloom=.000168/(rr+.000168)+.27*.007/(rr+.007);
        sky+=u_climate.y*vec3(.158,.185,.226)*bloom;
        if(rr<.00024)sky=lunarSurface(sky,moon,ray,up,sqrt(rr),pixel);
    }
    return mix(base,sky,fade);
}`;
