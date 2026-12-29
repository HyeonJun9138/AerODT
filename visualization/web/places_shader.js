// One program for everything that stands round the vertiports (places_parts.js): boxes, tubes, vaults, wires, nets and
// parked cars differ by their unit shape and by the material each instance names, not by the program.
import {MATERIAL as M} from './places_parts.js';

export const PLACES_VERTEX=`
in vec4 corner;
in vec4 finish;
in vec4 place;
in vec4 turn;
in vec4 size;
in vec4 look;
in vec4 more;
uniform vec3 u_origin;
uniform vec4 u_frame;
out vec3 v_delta;
out vec3 v_normal;
out vec4 v_colour;
out vec3 v_local;
flat out vec4 v_kind;
flat out vec4 v_more;
void main(){
    vec3 base=u_origin+place.xyz;
    float range=place.w,d=length(base);
    float shown=min(1.-smoothstep(.84*range,range,d),turn.w<0.?1.:smoothstep(0.,.55,u_frame.y-turn.w));
    float material=floor(look.a*255.+.5);
    vec3 up=normalize((czm_viewerPositionWC+base)*vec3(1.,1.,1.0067395));
    vec3 east=normalize(vec3(-up.y,up.x,0.));
    vec3 forward=turn.x*east+turn.y*cross(up,east),left=cross(up,forward);
    vec3 delta;
    float pixel=u_frame.z;
    v_colour=vec4(look.rgb,1.);
    v_normal=vec3(0.);
    if(material==${M.wire}.){
        float t=corner.x;
        vec3 middle=base+forward*(size.x*t)+up*(size.z*t-4.*size.w*t*(1.-t));
        vec3 along=normalize(forward*size.x+up*(size.z-4.*size.w*(1.-2.*t)));
        vec3 aside=normalize(cross(along,normalize(middle)));
        float wide=max(size.y*.5,.62*pixel*length(middle)),part=size.y*.5/wide;
        delta=middle+aside*(wide*1.35*corner.y);
        v_colour.a=max(part,more.x*255.==1.?.42:.16);
        // A cable is lost to the eye where it is a thirtieth of a pixel.
        shown*=smoothstep(.028,.032,part);
        v_local=vec3(corner.y*1.35,0.,0.);
        v_normal=up;
    }else{
        vec3 p=corner.xyz,n=finish.xyz,s=size.xyz;
        if(finish.w<0.){
            // A light is a point: never smaller than the eye can hold, and dark by day.
            if(material==${M.beacon}.){s=max(s,vec3(2.*pixel*d));shown*=smoothstep(.2,.6,u_frame.x);}
            // What is thinner than a pixel is drawn one pixel wide: thin posts would twinkle otherwise.
            // It then covers only part of what is drawn, and no more of what is behind it is lost.
            if(material<${M.netting}.){vec2 full=max(s.xy,vec2(.85*pixel*d)),part=s.xy/full;v_colour.a=pow(max(part.x,part.y),.8);s.xy=full;}
            float narrow=mix(1.,size.w,p.z);
            p.xy*=narrow;
            n=normalize(vec3(n.xy/s.xy,(n.z+(1.-size.w)*.5*length(n.xy)*step(.001,length(n.xy)))/s.z));
            v_local=vec3((abs(finish.x)>.5?p.y*s.y:p.x*s.x),p.z*s.z,(abs(finish.x)>.5?s.y:s.x)*narrow);
            if(material==${M.roadway}.&&finish.z>.5)v_local=vec3(p.x*s.x,p.y*s.y,s.y);
            p*=s;
        }else{
            v_colour.rgb=material==1.&&finish.w==1.?finish.rgb*look.rgb:finish.rgb;
            material=finish.w;
            n=vec3(0.);
            p*=s;
            v_local=vec3(0.);
        }
        float c=cos(turn.z),q=sin(turn.z);
        p.xz=vec2(c*p.x-q*p.z,q*p.x+c*p.z);
        n.xz=vec2(c*n.x-q*n.z,q*n.x+c*n.z);
        delta=base+forward*p.x+left*p.y+up*p.z;
        v_normal=forward*n.x+left*n.y+up*n.z;
    }
    v_kind=vec4(material,shown,size.z,size.x);
    v_more=floor(more*255.+.5);
    v_delta=delta;
    gl_Position=shown<=0.?vec4(0.,0.,2.,1.):czm_projection*vec4(czm_viewRotation*delta,1.);
    czm_vertexLogDepth();
}`;

export const PLACES_FRAGMENT=`
in vec3 v_delta;
in vec3 v_normal;
in vec4 v_colour;
in vec3 v_local;
flat in vec4 v_kind;
flat in vec4 v_more;
uniform vec4 u_frame;
// Share of a pixel that bars of a width cover, spaced a period apart: exact near the eye, their mean far away.
float bars(float x,float period,float width){
    float f=max(fwidth(x),1e-4),d=abs(fract(x/period+.5)-.5)*period;
    float c=clamp((width*.5+f*.5-d)/f,0.,1.)*min(1.,width/f);
    return mix(c,width/period,smoothstep(.3,.7,f/period));
}
float grain(vec2 p){return fract(sin(dot(floor(p),vec2(12.9898,78.233)))*43758.5453);}
void main(){
    float m=v_kind.x,shown=v_kind.y,alpha=v_colour.a,night=u_frame.x;
    if(shown<1.&&fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))))>=shown)discard;
    vec3 eye=-normalize(v_delta),up=normalize(czm_viewerPositionWC);
    vec3 n=dot(v_normal,v_normal)>.01?normalize(v_normal):normalize(cross(dFdx(v_delta),dFdy(v_delta)));
    if(dot(n,eye)<0.)n=-n;
    vec3 base=v_colour.rgb;
    float glow=0.,shine=0.,veil=0.;
    if(m>=${M.netting}.){
        if(m==${M.wire}.){
            alpha*=1.-smoothstep(.45,1.35,abs(v_local.x));
            // In rain, snow and fog the air before the far ground would hide a line that has no depth of its own, all but its
            // upper half. Little of the water's bed is left to see then, so the whole line gets one.
            float down=dot(eye,up);
            bool high=down<.010||u_frame.w>0.;
            if(v_more.x>0.&&high!=(v_more.x<1.5))discard;
            // The far ground that shines through such a line has lost its air with it and would stand out dark: as much of it
            // as the air hides is grey here. Hills stand a little above the level of the eye, and the sky there is as grey.
            if(u_frame.w>0.&&v_more.x>0.&&down>-.2){
                if(alpha<.10)discard;
                float hidden=(1.-exp(-u_frame.w*max(60.,czm_eyeHeight-40.)/max(down,.002)))*smoothstep(-.2,-.1,down);
                float body=1.-(1.-alpha)*(1.-hidden);
                veil=1.-alpha/body;alpha=body;
            }
        }else if(m==${M.netting}.){
            float cover=v_more.x/255.,post=v_more.y*.1;
            // A veil from anywhere but right in front of it: its threads are finer than a pixel.
            alpha=mix(cover,max(bars(v_local.x,.12,.12*cover*.5),bars(v_local.y,.12,.12*cover*.5)),smoothstep(.030,.008,fwidth(v_local.x)));
            if(post>0.){
                alpha=max(alpha,bars(v_local.x,post,.09));
                float top=v_kind.z-v_local.y,f=fwidth(v_local.y);
                alpha=max(alpha,clamp((.08+f*.5-top)/f,0.,1.)*min(1.,.08/f));
            }
        }else{
            float w=max(v_local.z,.05),u=v_local.x/w,v=v_local.y,cell=max(w,.8),bar=clamp(w*.08,.08,.30);
            float cross_=max(bars(v+u*cell,cell,bar),bars(v-u*cell,cell,bar)),f=max(fwidth(v_local.x),1e-4);
            float leg=clamp((bar*1.6+f*.5-(.5-abs(u))*w)/f,0.,1.)*min(1.,bar*1.6/f);
            alpha=max(cross_*.85,leg)*v_more.x/255.;
            if(v_more.y>0.)base=mix(base,vec3(.90,.90,.88),step(.5,fract(v_local.y/v_kind.z*v_more.y*.5)));
        }
        if(alpha<.012)discard;
    }else if(m==${M.glass}.||m==2.){
        shine=1.;
        if(m==${M.glass}.){
            float frame=max(bars(v_local.x,2.4,.12),bars(v_local.y,3.4,.5));
            base=mix(vec3(.13,.18,.21),base,frame);shine=1.-frame;
            glow=night*.34*(1.-frame);
        }
    }else if(m==${M.lamp}.){
        glow=night*v_more.x/255.;
        base=mix(base,vec3(1.,.93,.78),night*step(.35,-dot(n,up)+abs(dot(n,normalize(v_normal)))));
    }else if(m==${M.film}.){
        float rib=bars(v_local.x,1.8,.10);
        base*=mix(1.,.80,rib)*(.95+.07*grain(vec2(v_local.x*.25,v_more.x)));
        shine=.22;
    }else if(m==${M.bands}.){
        base=mix(base,vec3(.88,.88,.85),step(.5,fract(v_local.y/v_kind.z*v_more.x*.5+.25)));
        if(v_more.y<200.&&v_local.y<v_kind.z*.62)base=vec3(.74,.73,.70);
    }else if(m==${M.boxcar}.){
        float f=fwidth(v_local.x);
        base*=1.-.22*smoothstep(.25,.02,f)*(.5+.5*sin(v_local.x*20.9))-.10*bars(v_local.y,2.55,.16);
    }else if(m==${M.cabin}.){
        // Rows of cabin windows along both sides of the fuselage.
        float side=1.-smoothstep(.32,.42,abs(dot(n,up)-.13)),f=fwidth(v_local.y);
        float window=bars(v_local.y,.78,.34)*smoothstep(.05,.01,abs(dot(n,up)-.13)-.045);
        base=mix(base,vec3(.12,.14,.17),window*.85*side);
        base*=mix(.86,1.,smoothstep(-.55,-.1,dot(n,up)));
        shine=.18;
    }else if(m==${M.coach}.){
        // The side of a rail car: a dark band of windows between its doors, the colour of its line above and below.
        if(abs(dot(n,up))<.5){
            float y=v_local.y,x=v_local.x,kind=v_more.w,f=max(fwidth(y),1e-4);
            vec3 band=v_more.rgb/255.;
            float low=clamp((.17+f*.5-abs(y-(kind==2.?.34:.72)))/f,0.,1.)*min(1.,.34/f),high=clamp((.11+f*.5-abs(y-2.34))/f,0.,1.)*min(1.,.22/f);
            float glass=clamp((.42+f*.5-abs(y-1.58))/f,0.,1.)*min(1.,.84/f);
            base=mix(base,band,max(low,high*step(kind,1.5)));
            // Doors: seams, and a narrower pane.
            float period=kind==2.?17.:4.9,door=bars(x,period,1.36),pane=glass*mix(1.-bars(x,1.63,.22),.72,door);
            base*=1.-.16*bars(x-.68,period,.09)-.16*bars(x+.68,period,.09);
            base=mix(base,vec3(.10,.13,.16),pane*(kind==3.?.25:.9));
            glow=night*pane*.55*step(kind,2.5);
            shine=pane*.35;
        }
    }else if(m==${M.tank}.){
        base*=1.-.09*bars(v_local.y,2.4,.12)-.05*grain(vec2(v_local.y*.4,v_kind.w));
    }else if(m==${M.panel}.){
        float k=floor(v_local.x/2.);
        base*=.95+.08*grain(vec2(k,v_more.x))-.25*bars(v_local.x,2.,.07);
        base=mix(base,vec3(.86,.87,.85),step(v_kind.z-.5,v_local.y)*.6*step(v_more.y,128.));
    }else if(m==${M.roadway}.){
        // Seen from above a road: lanes, the middle line, a pavement along both edges.
        if(dot(n,up)>.7){
            float y=abs(v_local.y),f=max(fwidth(v_local.y),1e-4),walk=smoothstep(-f,f,y-v_local.z*.5+1.9),lanes=v_local.y+(v_more.x>0.?0.:1.65);
            float line=bars(lanes,3.3,.16)*mix(bars(v_local.x,8.,3.),.375,smoothstep(1.,3.,fwidth(v_local.x)));
            float middle=v_more.x>0.?clamp((.24+f*.5-y)/f,0.,1.)*min(1.,.48/f):0.;
            base*=.96+.05*grain(vec2(v_local.x*.12,v_local.y*.6));
            base=mix(mix(base,vec3(.88),line*.8),vec3(.80,.63,.24),middle);
            base=mix(base,vec3(.67,.65,.61),walk);
        }else base=vec3(.66,.65,.62);
    }else if(m==${M.wood}.){
        base*=1.-.2*bars(v_local.x,.12,.02);
    }else if(m==3.){glow=0.;base*=.92;}
    else if(m==4.){base*=.85;}
    float sun=max(0.,dot(czm_viewRotation*n,czm_lightDirectionEC)),sky=dot(n,up)*.5+.5,facing=clamp(dot(eye,n),0.,1.);
    vec3 c=base*(.38+.28*sky+.38*sun);
    if(veil>0.)c=mix(c,vec3(.64,.65,.67)*(.66+.38*max(0.,dot(czm_viewRotation*up,czm_lightDirectionEC))),veil);
    float edge=pow(1.-facing,3.);
    if(shine>0.){
        float h=dot(reflect(-eye,n),up);
        vec3 tint=mix(vec3(.056,.084,.11),vec3(.39,.52,.64),smoothstep(-.28,.75,h));
        c=mix(c,mix(base,tint,.63)+edge*.16,shine);
    }else if(m==1.||m==${M.metal}.)c+=vec3(.08,.10,.125)*edge*sky;
    c*=mix(vec3(1.),vec3(.275,.265,.25),night);
    c=mix(c,max(base,vec3(.9,.8,.6)*step(.2,glow)),clamp(glow,0.,1.));
    if(m==${M.beacon}.)c=v_colour.rgb;
    out_FragColor=vec4(c,alpha);
    czm_writeLogDepth();
}`;
