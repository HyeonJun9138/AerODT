// Rain on the KP-2A's outer laminate. The cinema uses the same packed
// surface and blade as the flight view, including for a fixed photograph.
import {KP2_WIPER} from './airframe_lighting.js';

export const kp2PaneFunction=`
// Approximate developed millimetres, including the model's display scale.
// fit_windows spreads the nose laterally in UV and stores height as V.
// Measure the pixel footprint here, before any divergent branches.
const vec2 kp2PaneMm=vec2(1040.,1580.);
vec3 kp2Hash(vec2 p){
    vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
    q+=dot(q,q.yxz+33.33);
    return fract((q.xxy+q.yxx)*q.zyx);
}
// Time of the last pass at a point, not a common fade of the old pattern.
// The two strokes push water in opposite directions. It breaks up along the
// rubber and collects at its tip. The arm itself does not wipe the glass.
vec4 kp2Sweep(vec2 uv,float paneZ,float wet,vec4 wipe,float pixel){
    vec4 untouched=vec4(20.,0.,0.,0.);
    if(wipe.w<=0.||abs(uv.x)>.90)return untouched;
    vec2 pane=vec2(uv.y-${KP2_WIPER.sill},paneZ*.722390232);
    float radius=length(pane);
    if(radius<${KP2_WIPER.inner}-.004||radius>${KP2_WIPER.outer}+.014||
       abs(pane.y)>.68*pane.x+.025)return untouched;
    float theta=atan(pane.y,max(.0001,pane.x));
    float hit=acos(clamp(theta/${KP2_WIPER.park},-1.,1.))*.15915494;
    float age=min(fract(wipe.z-hit),fract(wipe.z+hit));
    float outer=(radius-${KP2_WIPER.outer})*1360.;
    float arc=1.-smoothstep(${KP2_WIPER.park}-.003,${KP2_WIPER.park}+.006,abs(theta));
    float swept=arc*smoothstep(${KP2_WIPER.inner}-.002,${KP2_WIPER.inner}+.003,radius)
        *(1.-smoothstep(-1.8,1.8,outer))*step(age,wipe.w);
    float since=mix(20.,age/(.48+.58*wet),swept);
    vec2 blade=mat2(wipe.x,-wipe.y,wipe.y,wipe.x)*vec2(${Math.cos(KP2_WIPER.park)},${Math.sin(KP2_WIPER.park)});
    float sense=wipe.z<.5?-1.:1.;
    float lead=dot(pane,vec2(-blade.y,blade.x))*(1360.*sense);
    if((lead<6.||lead>19.)&&(outer< -8.||outer>16.)&&since>.18)return vec4(since,0.,0.,0.);
    float spot=radius*1360.+12.*theta;
    float pool=.5+.29*sin(spot*.169)+.15*sin(spot*.447)+.06*sin(spot*1.53);
    float lip=lead-10.1-2.1*pool;
    float size=.3+1.3*pool*pool;
    float pushed=(1.-smoothstep(size-pixel,size+pixel,abs(lip)))*smoothstep(.16,.82,pool)
        *(1.-smoothstep(0.,6.,outer))*abs(sin(6.2831853*wipe.z));
    float gather=.5+.26*sin(83.*theta)+.24*sin(273.*theta);
    float rim=outer-1.-2.3*gather;
    float edge=(1.-smoothstep(.4-pixel,1.4+pixel,abs(rim)))*gather*gather*arc*step(age,wipe.w);
    float mark=fract(spot*.118+pool*1.6);
    float trace=swept*(1.-smoothstep(.02,.18,since))*smoothstep(.85,1.,mark)*pool;
    vec2 slope=pushed>edge?vec2(blade.x,-blade.y)*sense*lip/size:vec2(pane.y,pane.x)*rim/max(radius,.001);
    float film=.98*pushed+.54*edge+.16*trace;
    // A few beads leave the outer end at the instant the tip passes
    // their angle. They fly outwards, catch and shrink outside the wipe.
    if(outer>0.&&outer<16.&&age<wipe.w&&arc>0.){
        float strip=theta*(${KP2_WIPER.outer}*1360./13.);
        vec3 seed=kp2Hash(vec2(floor(strip),73.));
        float tipAge=age/(.48+.58*wet);
        float reach=(3.+9.*seed.y)*smoothstep(.0,.15,tipAge);
        vec2 d=vec2(13.*(fract(strip)-.26-.48*seed.x),outer-2.-reach);
        float r=.45+.82*seed.z;
        float bead=arc*step(.52,seed.z)*(1.-smoothstep(.21,.56,tipAge))
            *(1.-smoothstep(r-pixel,r+pixel,length(d)));
        if(bead>film){
            film=bead;
            slope=mat2(pane.x,-pane.y,pane.y,pane.x)*d/(radius*r);
        }
    }
    return vec4(since,wet*film,clamp(slope,-1.,1.));
}

// A cap is clear through its centre. Integrate its feathered edge over a
// pixel so a mist bead smaller than a pixel cannot become a white speck.
vec4 kp2Cap(vec2 at,float radius,float pixel){
    float wide=max(radius,.62*pixel);
    float amount=(1.-smoothstep(wide-pixel,wide+pixel,length(at)))*min(1.,radius*radius/(wide*wide));
    return vec4(clamp(at/wide,-1.,1.),amount,0.);
}
// Two unequal droplets thrown free at impact. Their flight is shorter than
// the time a drop takes to flatten. No luminous circles around collisions.
vec4 kp2Impact(vec2 offset,vec2 dir,float age,vec3 seed,float radius,float pixel){
    float t=age*7.7;
    float spread=t*(2.-t);
    vec2 side=vec2(-dir.y,dir.x);
    vec2 bounce=dir*(1.6*t-3.3*t*(1.-t));
    vec4 a=kp2Cap(offset-bounce-side*(radius+.38+spread*(1.4+seed.y)),.39*radius,pixel);
    vec4 b=kp2Cap(offset-.61*bounce+side*(radius+spread*1.5),.26*radius,pixel);
    vec4 cap=a.z>b.z?a:b;
    cap.z*=1.-smoothstep(.37,1.,t);
    return cap;
}

// Separate arrivals on staggered patches of glass. New rain has its own
// place and size. A strike that predates the blade cannot reappear behind it.
vec4 kp2Catch(vec2 mm,vec2 dir,float force,float pixel,float wet,float time,
              float sinceBlade,float fine,float detail,float headwind){
    float spacing=mix(13.9,6.5,fine);
    // Two different orientations keep rows out of the sky at a shallow view.
    vec2 axis=mix(vec2(.9396926,.3420201),vec2(.8290376,-.5591929),fine);
    mat2 planeAxes=mat2(axis.x,axis.y,-axis.y,axis.x);
    vec2 grid=planeAxes*mm/spacing;
    grid.x+=.618034*floor(grid.y);
    vec2 cell=floor(grid);
    vec3 clock=kp2Hash(cell+11.7*fine);
    float rate=.53+.73*clock.x+.31*fine;
    float cycle=time*rate+clock.y;
    float age=fract(cycle),seconds=age/rate;
    if(seconds>sinceBlade)return vec4(0.);
    vec3 seed=kp2Hash(cell+vec2(7.3,2.7)*floor(cycle)+31.3*fine);
    float catchment=fract(seed.z*17.73+seed.y*27.18);
    if(catchment>wet*(.82+.16*clock.z-.48*fine))return vec4(0.);
    float volume=seed.z*seed.z;
    float radius=mix(.69+1.16*volume,.24+.42*volume,fine)*(.84+.27*wet);
    vec2 side=vec2(-dir.y,dir.x);
    float loose=smoothstep(.38-.18*headwind,.98,seed.z)*min(1.,force)*(1.-fine);
    float slip=smoothstep(.16-.11*headwind,.96-.24*headwind,age)*loose;
    float travel=2.6+3.9*headwind;
    vec2 margin=vec2(radius*1.07)+loose*abs(planeAxes*dir)*travel*.55;
    vec2 centre=.5+(seed.xy-.5)*max(vec2(.08),1.-2.*margin/spacing);
    vec2 impact=(fract(grid)-centre)*spacing*planeAxes+dir*.46*loose*travel;
    vec2 offset=impact-dir*(slip*travel);
    float along=dot(offset,dir),across=dot(offset,side);
    // The leading edge is round. A little water clings to the trailing
    // edge, more when a gust stretches the drop across the canopy.
    float pinch=clamp(-along/radius,-1.,1.);
    float stretch=slip*(.32+.31*headwind);
    float bend=(.22*seed.y-.09)*pinch+(.18*clock.z-.08)*pinch*pinch;
    vec2 p=dir*along*(1.-stretch*smoothstep(-.62,.80,pinch))
        +side*(across+bend*radius)*(1.+.16*pinch*(.4+slip));
    // Surface tension arrests most arrivals. A large one flattens, then
    // relaxes into an asymmetric bead and finally begins to slide.
    float land=1.-smoothstep(.0,.082,seconds);
    radius*=.89+.22*age+land*.31;
    p+=vec2(p.y,p.x)*(.29*(seed.x-.5));
    p.x*=.87+.29*clock.z;
    p*=1.+.08*(seed.x-seed.y)*clamp(p.x*p.y/(radius*radius),-1.,1.);
    vec4 bead=kp2Cap(p,radius,pixel);
    bead.z*=(1.-.47*fine)*smoothstep(0.,.023,seconds)*(1.-smoothstep(.82,1.,age));
    if(slip>.08){
        float thread=slip*smoothstep(0.,radius,-along)*(1.-smoothstep(.0,slip*travel,-along-radius));
        bead.w=.46*thread*(1.-smoothstep(.32-pixel,.45+pixel,abs(across)))*(1.-smoothstep(.81,1.,age));
    }
    if(detail>0.&&fine<.5&&seconds<.129&&seed.z>.54){
        vec4 thrown=kp2Impact(impact,dir,seconds,seed,radius,pixel);
        if(thrown.z*detail>bead.z){bead=thrown;bead.z*=detail;}
    }
    return bead;
}

// Water collecting along one wandering track. A running drop takes the
// pinned one it meets, widens, and leaves a thinning ribbon in a clear wake.
vec4 kp2Run(vec2 mm,vec2 dir,float force,float pixel,float wet,float time,float sinceBlade,float headwind,out float wake){
    wake=0.;
    const mat2 gridAxes=mat2(.913545,.406737,-.406737,.913545);
    vec2 grid=gridAxes*mm/54.;
    grid.x+=.387*floor(grid.y);
    vec2 cell=floor(grid);
    vec3 clock=kp2Hash(cell+37.);
    float rate=.43+.32*clock.y;
    float cycle=time*rate+clock.z;
    float age=fract(cycle),seconds=age/rate;
    if(clock.x>wet*.91||seconds>sinceBlade||age<.02||force<.12)return vec4(0.);
    vec3 seed=kp2Hash(cell+floor(cycle)*8.7+59.);
    vec2 centre=.5+(seed.xy-.5)*(.76-.60*abs(gridAxes*dir));
    vec2 offset=(fract(grid)-centre)*54.*gridAxes;
    vec2 side=vec2(-dir.y,dir.x);
    float along=dot(offset,dir),across=dot(offset,side);
    float path=smoothstep(.095-.073*headwind,.96-.42*headwind,age);
    float reach=(24.+11.*seed.z)*min(1.,force);
    float head=(path-.5)*reach;
    float behind=head-along,meeting=(seed.x-.5)*reach*.59;
    if(abs(across)>5.||(behind< -4.&&abs(along-meeting)>2.5)||along<-.5*reach-4.)return vec4(0.);
    float curve=(1.-.55*headwind)*(.87*sin(along*.216+seed.x*17.)+.36*sin(along*.48+seed.y*11.));
    across+=curve;
    float joined=smoothstep(-1.5,1.5,head-meeting);
    float radius=(1.12+.63*seed.z+.33*path+.40*joined)*(.81+.28*wet);
    float back=smoothstep(-.2,2.3,behind);
    vec2 lens=side*across*(.92+.24*back)-dir*behind*(.93-back*(.35+.14*headwind));
    vec4 cap=kp2Cap(lens,radius,pixel);
    if(joined<1.){
        vec4 partner=kp2Cap(side*across+dir*(along-meeting),.88+.22*seed.y,pixel);
        cap.z=min(1.,cap.z+.45*min(cap.z,partner.z));
        if(partner.z*(1.-joined)>cap.z){cap=partner;cap.z*=1.-joined;}
    }
    float life=smoothstep(.02,.13,age)*(1.-smoothstep(.86,1.,age));
    float tail=smoothstep(.6,2.2,behind)*(1.-smoothstep(4.,27.,behind))*smoothstep(-1.,2.,along+.5*reach);
    float width=.30+.44*tail+.18*sin(along*1.12);
    float runoff=tail*(1.-smoothstep(width-pixel,width+pixel,abs(across)));
    wake=life*tail*(1.-smoothstep(1.,2.2,abs(across)));
    if(.58*runoff>cap.z)cap.xy=side*clamp(across/width,-1.,1.);
    cap.z*=life;
    cap.w=life*runoff*.83;
    return cap;
}

vec4 kp2PaneDrops(vec2 uv,float paneZ,float wet,float time,vec4 wipe,vec4 flow){
    vec2 mm=uv*kp2PaneMm;
    float footprint=.7071*length(fwidth(mm));
    if(footprint>=5.5)return vec4(0.);
    float pixel=max(.32,footprint*.80);
    vec4 sweep=kp2Sweep(uv,paneZ,wet,wipe,pixel);
    float sinceBlade=sweep.x;
    vec4 bead=vec4(0.);
    if(sinceBlade>.012){
        vec2 drift=flow.xy+vec2(clamp(1.3*uv.x,-1.,1.)*flow.z,0.);
        float speed=length(drift),force=min(speed,1.32);
        vec2 dir=speed>.02?drift/speed:vec2(0.,-1.);
        bead=kp2Catch(mm,dir,force,pixel,wet,time,sinceBlade,0.,flow.w,flow.z);
        if(flow.w>0.&&footprint<2.35){
            vec4 mist=kp2Catch(mm+vec2(31.,17.),dir,force,pixel,wet,time,sinceBlade,1.,0.,flow.z);
            mist.z*=flow.w*(1.-smoothstep(1.3,2.35,footprint));
            if(mist.z>bead.z)bead=mist;
            float wake;
            vec4 run=kp2Run(mm,dir,force,pixel,wet,time,sinceBlade,flow.z,wake);
            bead.z*=1.-wake*flow.w;
            run.zw*=flow.w;
            if(run.z+run.w>bead.z)bead=run;
        }
    }
    if(sweep.y>bead.z+bead.w)bead=vec4(sweep.zw,0.,sweep.y);
    bead.zw*=1.-smoothstep(1.8,5.5,footprint);
    return bead;
}

vec4 kp2PaneDrops(vec2 uv,float paneZ,float wet,float time,vec4 wipe){
    return kp2PaneDrops(uv,paneZ,wet,time,wipe,vec4(0.,-1.,0.,1.));
}`;
