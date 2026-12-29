// The atlas stores vector references. Resolve paint in metres in the already
// depth-tested asphalt pass. Use the precomputed pixel axes instead of
// derivatives inside divergent branches, including on mobile ANGLE.
export const ROAD_MARKING_GLSL=`
uniform sampler2D u_markAtlas;
uniform vec4 u_markGrid;  // lower tile x/y, resident bits, tiles per side

ivec4 paintBytes(ivec2 at) {
    return ivec4(texelFetch(u_markAtlas,at,0)*255.+.5);
}
int paintWord(ivec2 bytes) { return bytes.x+(bytes.y<<8); }
vec2 paintPoint(ivec2 at) {
    ivec4 b=paintBytes(at);
    return vec2(paintWord(b.xy),paintWord(b.zw))*.25-512.;
}
float paintPixel(vec2 direction,vec2 across,vec2 along) {
    return max(.027,length(vec2(dot(across,direction),dot(along,direction))));
}
// Box-filtered coverage retains the energy of a narrow line as the camera
// rises. A conventional smoothstep alone fattens subpixel paint.
float paintStrip(float offset,float width,float pixel) {
    return clamp((.5*(width+pixel)-abs(offset))/pixel,0.,min(1.,width/pixel));
}
ivec2 paintRecord(ivec2 origin,int id) {
    return origin+ivec2((id&127)*4,512+(id>>7));
}

// Longitudinal dimensions are in the painted arrow's local frame, with
// t increasing in the actual travel direction and s positive to the left.
float paintHead(float back,float side,float len,float width,float px,float py){
    float w=width*clamp(back/len,0.,1.);
    return paintStrip(back-.5*len,len,px)*paintStrip(side,w,py);
}
float paintTurn(float t,float s,float px,float py,float at){
    float bend=.47;
    vec2 q=vec2(t-at+bend,s-bend);
    float arc=paintStrip(length(q)-bend,.23,max(px,py));
    float mask=smoothstep(-px*.5,px*.5,q.x)*(1.-smoothstep(-py*.5,py*.5,q.y));
    float elbow=paintStrip(t-at,.24,px)*paintStrip(s-.53,.20,py);
    return max(max(arc*mask,elbow),paintHead(1.12-s,t-at,.56,1.24,py,px));
}
float paintArrow(int code,float t,float s,float px,float py,float span){
    t*=5./span;px*=5./span;
    bool through=(code&2)!=0,uturn=(code&8)!=0;
    bool combined=uturn&&(code&7)!=0;
    float bend=through?(combined?2.92:2.35):3.94;
    float stem=through?3.83:bend-.47;
    if(uturn)s+=combined?.23:.40;
    float alpha=paintStrip(t-stem*.5,stem,px)*paintStrip(s,.23,py);
    if(through)alpha=max(alpha,paintHead(5.-t,s,1.59,1.12,px,py));
    if((code&1)!=0)alpha=max(alpha,paintTurn(t,s,px,py,bend));
    if((code&4)!=0)alpha=max(alpha,paintTurn(t,-s,px,py,bend));
    if(uturn){
        float k=combined?1.77:3.47;
        float curve=paintStrip(length(vec2(t-k,s-.43))-.43,.22,max(px,py));
        alpha=max(alpha,curve*smoothstep(k-.5*px,k+.5*px,t));
        alpha=max(alpha,paintStrip(t-k+.29,.6,px)*paintStrip(s-.86,.22,py));
        alpha=max(alpha,paintHead(t-k+1.55,s-.86,1.15,.70,px,py));
    }
    return alpha;
}

// The two halves of a single cubic meet at full slope. Continue past
// the join by up to one lookup cell if its centre was on the other side.
float paintTaper(float distanceM,float reach){
    float x=1.-clamp(distanceM/reach,-1.,1.);
    return .5*x*x*(3.-x);
}

vec3 roadMarkings(vec3 asphalt,vec2 site,vec2 cell,vec2 across,vec2 along,float distanceM,float grain,float age){
    float n=u_markGrid.w;
    vec2 activeCell=cell-u_markGrid.xy;
    if(any(lessThan(activeCell,vec2(0.)))||any(greaterThanEqual(activeCell,vec2(n))))return asphalt;
    vec2 slot=mod(cell,n);
    if(!litCell(u_markGrid.z,slot,n))return asphalt;
    float visibility=1.-smoothstep(n==2.?315.:690.,n==2.?504.:1008.,distanceM);
    if(visibility<=.001)return asphalt;
    ivec2 page=ivec2(slot)*ivec2(512,544);
    vec2 p=site-cell*1016.+4.;
    ivec4 pair=paintBytes(page+ivec2(p*.5));
    int lane=paintWord(pair.xy),walk=paintWord(pair.zw);
    if((lane|walk)==0)return asphalt;
    vec3 white=vec3(.864,.858,.801);
    vec3 yellow=vec3(.978,.710,.136);
    vec3 blue=vec3(.12,.52,.89);
    vec3 ink=white;
    float alpha=0.,keep=1.;

    int other=0;
    if((walk&16384)!=0){
        ivec4 refs=paintBytes(paintRecord(page,walk&4095));
        walk=paintWord(refs.xy);
        other=paintWord(refs.zw);
    }
    for(int i=0;i<2;i++){
        int mark=i==0?walk:other;
        if(mark==0)break;
        ivec2 record=paintRecord(page,mark&4095);
        vec2 a=paintPoint(record),b=paintPoint(record+ivec2(1,0));
        ivec4 spec=paintBytes(record+ivec2(2,0));
        float width=float(spec.y)*.25;
        float span=length(b-a);
        vec2 axis=(b-a)/max(.01,span),normal=vec2(-axis.y,axis.x);
        vec2 q=p-a;
        float t=dot(q,axis),s=dot(q,normal);
        float px=paintPixel(axis,across,along),py=paintPixel(normal,across,along);
        if((mark&32768)!=0){
            alpha=max(alpha,paintArrow(spec.x,t,s,px,py,span));
            continue;
        }
        float band=paintStrip(s,width,py);
        float extent=paintStrip(t-.5*span,max(.1,span-.35),px);
        // Centre whole bars within the mapped kerbs. Use the average
        // coverage when the stripe period is smaller than a screen pixel.
        float repeatM=span/max(2.,floor(span+.5));
        float stripe=paintStrip(mod(t,repeatM)-.5*repeatM,.48*repeatM,px);
        stripe=mix(stripe,.48,smoothstep(.35,.94,px/repeatM));
        alpha=max(alpha,band*extent*stripe);
        keep*=1.-paintStrip(s,width+.85,py)*paintStrip(t-.5*span,span+.4,px);
        if((spec.x&16)!=0){
            // The stop bar is perpendicular to traffic even for a diagonal
            // crossing. For two-way streets paint only each approach side.
            float angle=float(paintWord(spec.zw))*(6.28318530718/65536.);
            vec2 forward=vec2(cos(angle),sin(angle));
            vec2 right=vec2(forward.y,-forward.x);
            float ratio=float(spec.x&15)/16.;
            float split=span*ratio;
            float lateral=dot(q,right),projected=dot(axis,right);
            // A sharply oblique footway may cross the intersection itself.
            // Do not extrapolate a second stop line into the junction.
            if(projected<.90||abs(dot(axis,forward))*span>6.)continue;
            bool entering=lateral>=split*projected;
            if((spec.x&(entering?64:128))==0)continue;
            float left=entering?split:0.,end=entering?span:split;
            float halfSpan=(end-left)*.5;
            vec2 approach=q-axis*(left+halfSpan);
            float signM=entering?1.:-1.;
            float approachDist=-signM*dot(approach,forward);
            float setback=.5*width+1.75+abs(dot(axis,forward))*halfSpan;
            float spanPaint=paintStrip(dot(approach,right),max(0.,2.*halfSpan*projected-.55),
                paintPixel(right,across,along));
            float bar=paintStrip(approachDist-setback,.42,paintPixel(forward,across,along));
            alpha=max(alpha,spanPaint*bar);
            if(approachDist<setback+.3&&approachDist>=0.)keep*=1.-spanPaint;
        }
    }
    if(lane!=0&&keep>.001){
        ivec2 record=paintRecord(page,lane);
        vec2 a=paintPoint(record),b=paintPoint(record+ivec2(1,0));
        ivec4 spec=paintBytes(record+ivec2(2,0));
        float lengthM=length(b-a);
        vec2 axis=(b-a)/max(.01,lengthM);
        vec2 left=vec2(-axis.y,axis.x);
        float s=dot(p-a,axis),side=dot(p-a,left);
        ivec4 joint=paintBytes(record+ivec2(3,0));
        // If the 2 m lookup cell straddles a bend, continue in the adjacent
        // segment's frame using its half-angle tangent. No round caps.
        float t0=float(joint.x-128)/127.,t1=float(joint.y-128)/127.;
        bool before=joint.x>0&&s<side*t0;
        bool after=joint.y>0&&s>lengthM-side*t1;
        if(before||after){
            float k=before?-t0:t1;
            axis=((1.-k*k)*axis+2.*k*left)/(1.+k*k);
            left=vec2(-axis.y,axis.x);
            vec2 q=p-(before?a:b);
            side=dot(q,left);
            s=dot(q,axis)+(before?0.:lengthM);
        }
        float px=paintPixel(left,across,along),py=paintPixel(axis,across,along);
        float limits=joint.x==0?smoothstep(-.5*py,.5*py,s):1.;
        if(joint.y==0)limits*=1.-smoothstep(lengthM-.5*py,lengthM+.5*py,s);
        int count=spec.x&15,back=spec.x>>4;
        int data=paintWord(spec.zw);
        int rank=(data>>10)&3,bus=data>>12;
        float halfWidth=float(spec.y)*.125;
        float outer=halfWidth-(rank==3?.45:.29);
        float spacing=2.*outer/float(count);
        int line=int(clamp(floor((outer-side)/spacing+.5),0.,float(count)));
        float shift=0.;
        if((joint.z|joint.w)!=0){
            float reach=min(11.,lengthM*.5);
            if(joint.z>0)shift+=float(joint.z-128)*paintTaper(s,reach)/32.;
            if(joint.w>0)shift+=float(joint.w-128)*paintTaper(lengthM-s,reach)/32.;
            if(abs(side-outer+float(back)*spacing-shift)<.40*spacing){
                line=back;
                if(abs(shift)>.001)limits=1.;
            }
        }
        float offset=side-outer+float(line)*spacing;
        float opacity=paintStrip(offset,.15,px);
        vec3 paint=white;
        if(line==0||line==count){
            // The one-way median is on the driver's left. Do not invent
            // parking restrictions or painted shoulders on minor streets.
            if(rank==0&&bus==0)opacity=0.;
            if(back==0&&line==0&&rank<3&&count>1)paint=yellow;
            if(count==1&&bus!=0)paint=blue;
        }else if(line==back){
            paint=yellow;
            offset-=shift;
            if(count>=4&&spacing>=2.85){
                opacity=paintStrip(offset-.143,.13,px)+paintStrip(offset+.143,.13,px);
            }else opacity=paintStrip(offset,.17,px);
        }else if(((bus&1)!=0&&line==count-1)||((bus&2)!=0&&line==back+1)||
                 ((bus&4)!=0&&line==1)||((bus&8)!=0&&line==back-1)){
            paint=blue;
        }else{
            float cycle=rank==3?20.:8.;
            float filled=rank==3?10.:3.;
            float phase=mod(s+float(data&1023)/32.+.5*(cycle-filled),cycle)-.5*cycle;
            opacity*=paintStrip(phase,filled,py);
        }
        // Stop the adjacent white divider before it turns into a centreline.
        if(shift*float(back-line)>0.&&abs(back-line)==1)
            opacity*=1.-smoothstep(.03,.30,abs(shift)/spacing);
        float coverage=opacity*limits*keep;
        if(coverage>alpha){alpha=coverage;ink=paint;}
    }
    if(alpha<=.001)return asphalt;
    // Worn paint inherits fine aggregate and the same shadows, rain and
    // snow as its road. The noise stays in the map frame during replay.
    float wear=clamp(.89+.10*age+grain*.61,.58,.98);
    return mix(asphalt,ink+grain*.28,alpha*wear*visibility);
}
`;
