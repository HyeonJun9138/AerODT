// Incompressible projection on a staggered 3D grid. One texel stores
// positive-face velocities (m/s) and the pressure impulse p*dt/(rho*h).
// A 2D atlas allows the same passes on WebGL2 without WebGPU or readback.
export const maxDisks=16;
export const samples=96;
export function gridShader(g){
  return `
  const ivec3 dims=ivec3(${g.nx},${g.ny},${g.nz});
  const int cols=${g.cols};
  const float resolution=${g.n}.;
  const vec3 origin=vec3(${g.origin.map(k=>k-.5).join(',')});
  const vec3 X=vec3(1,0,0),Y=vec3(0,1,0),Z=vec3(0,0,1);
  const ivec3 iX=ivec3(1,0,0),iY=ivec3(0,1,0),iZ=ivec3(0,0,1);
  // Position in units of h relative to the atlas core. Outside the
  // airframe band, identical logical strides span larger distances.
  const vec3 growMinus=vec3(${g.minus?.join(',')??'0.'});
  const vec3 growPlus=vec3(${g.plus?.join(',')??'0.'});
  vec3 growth(vec3 d){return max(-growMinus*d,growPlus*d);}
  const vec3 innerMin=vec3(${g.lo?.join(',')??'0.'});
  const vec3 innerMax=vec3(${g.hi?.join(',')??'0.'});
  vec3 offsetFromCore(vec3 p){return p-clamp(p,innerMin,innerMax);}
  vec3 fromIndex(vec3 p){
    vec3 d=offsetFromCore(p);
    return p+d*growth(d);
  }
  vec3 toIndex(vec3 pos){
    vec3 d=offsetFromCore(pos);
    return pos-d+2.*d/(1.+sqrt(1.+4.*growth(d)));
  }
  // Cell width is the difference between the transformed half-integer
  // faces. Centre-to-centre distance is used for normal gradients.
  vec3 cellSize(vec3 p){return 1.+2.*growth(offsetFromCore(p));}
  vec3 faceSpacing(vec3 p){return fromIndex(p+1.)-fromIndex(p);}
  uniform sampler2D velocity,hull;
  uniform float stepH,pressureUnit,speedCap;
  uniform vec3 wind;
  uniform vec4 deck;
  uniform int diskCount;
  uniform vec4 hub[${maxDisks}],axis[${maxDisks}];
  ivec3 cell(ivec2 uv){
    return ivec3(uv%dims.xy,uv.x/dims.x+cols*(uv.y/dims.y));
  }
  ivec2 tile(int z){return ivec2(z%cols,z/cols)*dims.xy;}
  ivec2 pixel(ivec3 p){return tile(p.z)+p.xy;}
  vec4 fetchCell(sampler2D field,ivec3 p){
    return texelFetch(field,pixel(clamp(p,ivec3(0),dims-1)),0);
  }
  vec4 volume(sampler2D field,vec3 p){
    p=clamp(p,vec3(0),vec3(dims-1));
    int z=int(p.z);
    vec2 uv=p.xy+.5,size=vec2(textureSize(field,0));
    return mix(texture(field,(uv+vec2(tile(z)))/size),
               texture(field,(uv+vec2(tile(min(z+1,dims.z-1))))/size),fract(p.z));
  }
  vec3 centred(sampler2D field,vec3 p){
    return vec3(volume(field,p-.5*X).r,volume(field,p-.5*Y).g,volume(field,p-.5*Z).b);
  }
  bool solid(ivec3 p){
    return dot(fromIndex(vec3(p))-origin,deck.xyz)<deck.w||fetchCell(hull,p).r>0.;
  }
  bool outer(ivec3 p){
    return any(lessThanEqual(p,ivec3(0)))||any(greaterThanEqual(p,dims-1));
  }
  vec3 openFaces(ivec3 p){
    return vec3(!solid(p+iX),!solid(p+iY),!solid(p+iZ));
  }
  vec3 capSpeed(vec3 v){
    return v*min(1.,speedCap*inversesqrt(max(.00001,dot(v,v))));
  }
  `;
}

export const initialise=`
void main(){
  ivec3 p=cell(ivec2(gl_FragCoord.xy));
  gl_FragColor=vec4(solid(p)?vec3(0):wind*openFaces(p),0.);
}`;

export const predict=`
void main(){
  ivec3 p=cell(ivec2(gl_FragCoord.xy));
  if(solid(p)){gl_FragColor=vec4(0);return;}
  if(outer(p)){
    // Prescribe incoming velocity and let outflow convect freely.
    ivec3 q=clamp(p,ivec3(1),dims-2);
    bool entering=dot(vec3(q-p),wind)>0.;
    gl_FragColor=vec4(entering?wind:fetchCell(velocity,q).xyz,0.);
    return;
  }
  vec3 a=fromIndex(vec3(p));
  vec3 u=centred(velocity,vec3(p));
  vec3 mid=centred(velocity,toIndex(a-.5*stepH*u));
  gl_FragColor=vec4(volume(velocity,toIndex(a-stepH*mid)).xyz,0.);
}`;

// Reversing the advection step estimates numerical diffusion. Limit the
// correction at extrema. Apply momentum over a thin disk, not along a
// prescribed downstream tube. Its normalised axial kernel spans 4 cells.
export const correct=`
uniform sampler2D predictor,loads;
vec3 diskForce(vec3 p){
  vec3 f=vec3(0);
  for(int j=0;j<${maxDisks};j++){
    if(j>=diskCount)break;
    vec3 q=p-hub[j].xyz,d=axis[j].xyz;
    float R=hub[j].w;
    if(dot(q,q)>(R+2.)*(R+2.))continue;
    // Evaluate the normalised disk kernel at each staggered face.
    // Sampling all components at the centre displaces a thin jet by h/2.
    vec3 a=vec3(dot(d,q))+.5*d;
    if(all(greaterThanEqual(abs(a),vec3(2))))continue;
    vec3 radial=sqrt(max(vec3(0),vec3(dot(q,q)+.25)+q-a*a));
    vec3 weight=(1.-smoothstep(vec3(R-.65),vec3(R+.65),radial))*
      (.25+.25*cos(1.57079633*clamp(a,-2.,2.)));
    float jump=texelFetch(loads,ivec2(j,0),0).x/pressureUnit;
    // Tangential source follows shaft handedness. +Y thrust is opposite the jet.
    // (d x (q + e_i/2))_i = (d x q)_i at every face.
    f+=weight*jump*(d-.18*axis[j].w*cross(d,q)/R);
  }
  return f;
}
void main(){
  ivec3 p=cell(ivec2(gl_FragCoord.xy));
  vec3 f=fetchCell(predictor,p).xyz;
  if(outer(p)||solid(p)){gl_FragColor=vec4(f,0.);return;}
  vec3 previous=fetchCell(velocity,p).xyz;
  vec3 a=vec3(p),pos=fromIndex(a);
  vec3 back=volume(predictor,toIndex(pos+stepH*centred(predictor,a))).xyz;
  vec3 plus=1./(cellSize(a)*faceSpacing(a)),minus=1./(cellSize(a)*faceSpacing(a-1.));
  vec3 lo=previous,hi=previous,mixing=vec3(0);
  for(int i=0;i<6;i++){
    ivec3 off=i<2?iX:(i<4?iY:iZ);
    vec3 v=fetchCell(velocity,p+(i%2==0?off:-off)).xyz;
    lo=min(lo,v);hi=max(hi,v);
    mixing+=(v-previous)*(i%2==0?plus[i/2]:minus[i/2]);
  }
  vec3 u=clamp(f+.5*(previous-back),lo,hi);
  // Explicit subgrid mixing with a bounded, grid-scaled viscosity.
  u+=.009*mixing;
  u+=diskForce(pos);
  gl_FragColor=vec4(capSpeed(u)*openFaces(p),0.);
}`;

// Packed (old pressure, face divergence, impermeable). The *same*
// face/centre differences are used in D, G and the Poisson stencil D G.
export const divergence=`
uniform sampler2D provisional;
uniform float reusePressure;
void main(){
  ivec3 p=cell(ivec2(gl_FragCoord.xy));
  if(solid(p)){gl_FragColor=vec4(0,0,1,0);return;}
  vec3 plus=fetchCell(provisional,p).xyz;
  vec3 minus=vec3(fetchCell(provisional,p-iX).r,fetchCell(provisional,p-iY).g,fetchCell(provisional,p-iZ).b);
  float rhs=dot(plus-minus,1./cellSize(vec3(p)));
  gl_FragColor=vec4(fetchCell(velocity,p).w*reusePressure,rhs,0.,0.);
}`;

export const jacobi=`
uniform sampler2D poisson;
float neighbor(ivec2 uv,float c){
  vec3 v=texelFetch(poisson,uv,0).xyz;
  return mix(v.x,c,v.z);
}
void main(){
  ivec3 p=cell(ivec2(gl_FragCoord.xy));
  ivec2 uv=ivec2(gl_FragCoord.xy);
  vec4 old=texelFetch(poisson,uv,0);
  if(outer(p)||old.z>.5){gl_FragColor=vec4(0,0,old.z,0);return;}
  float a=old.x;
  vec3 c=vec3(p),size=cellSize(c);
  vec3 plus=1./(size*faceSpacing(c)),minus=1./(size*faceSpacing(c-1.));
  // Unit stride inside each xy tile. Only the z pair crosses tiles.
  vec3 east=vec3(neighbor(uv+iX.xy,a),neighbor(uv+iY.xy,a),neighbor(pixel(p+iZ),a));
  vec3 west=vec3(neighbor(uv-iX.xy,a),neighbor(uv-iY.xy,a),neighbor(pixel(p-iZ),a));
  float sum=dot(east,plus)+dot(west,minus);
  float diagonal=dot(plus+minus,vec3(1));
  gl_FragColor=vec4(mix(a,(sum-old.y)/diagonal,.81),old.yz,0.);
}`;

export const project=`
uniform sampler2D provisional,poisson;
void main(){
  ivec3 p=cell(ivec2(gl_FragCoord.xy));
  vec3 v=fetchCell(provisional,p).xyz;
  float a=fetchCell(poisson,p).x;
  vec3 grad=vec3(fetchCell(poisson,p+iX).x,fetchCell(poisson,p+iY).x,fetchCell(poisson,p+iZ).x)-a;
  gl_FragColor=solid(p)?vec4(0):vec4(capSpeed(v-grad/faceSpacing(vec3(p)))*openFaces(p),a);
}`;

// Disk quadrature uses the resolved velocity before the next momentum
// source. Iterate the constant-power operating point with the incident
// (self-induced component removed) normal and edgewise flow.
export const measure=`
uniform sampler2D lastLoads,taps;
uniform vec4 rated[${maxDisks}];
uniform float rho,shaftFactor,relax;
uniform bool feedback;
uniform ivec2 tapCount;
void main(){
  int j=int(gl_FragCoord.x);
  if(j>=diskCount+2){gl_FragColor=vec4(0);return;}
  if(j>=diskCount){
    int row=j-diskCount;
    int count=tapCount[row];
    float sum=0.;
    for(int k=0;k<${samples};k++){
      if(k>=count)break;
      ivec4 q=ivec4(texelFetch(taps,ivec2(k,row),0));
      sum+=fetchCell(velocity,q.xyw).w-fetchCell(velocity,q.xzw).w;
    }
    gl_FragColor=vec4(pressureUnit*sum/float(max(1,count)),float(count),0,0);
    return;
  }
  vec3 d=axis[j].xyz;
  vec3 a=vec3(-d.y,d.x,0.);
  vec3 avg=vec3(0.);
  float count=0.;
  for(int k=0;k<40;k++){
    float r=sqrt((float(k)+.5)/40.)*hub[j].w;
    float theta=float(k)*2.39996323;
    vec3 p=hub[j].xyz+r*(a*cos(theta)+Z*sin(theta));
    if(!solid(ivec3(p+.5))){avg+=centred(velocity,p);count+=1.;}
  }
  avg/=max(1.,count);
  float through=dot(avg,d);
  vec4 ref=rated[j];
  float pressure=ref.x;
  float vi=ref.y;
  vec4 prev=texelFetch(lastLoads,ivec2(j,0),0);
  if(feedback&&pressure>0.&&prev.x>0.&&count>0.){
    float axial=max(0.,through-prev.z);
    float edge=length(avg-d*through);
    float budget=pressure*(vi+max(0.,ref.z)*shaftFactor);
    float lo=0.,hi=max(1.,pow(budget/(2.*rho),1./3.));
    for(int k=0;k<12;k++){
      float u=.5*(lo+hi);
      float cost=2.*rho*u*length(vec2(u+axial,edge))*(u+axial*shaftFactor);
      if(cost<budget)lo=u;else hi=u;
    }
    vi=.5*(lo+hi);
    float target=2.*rho*vi*length(vec2(vi+axial,edge));
    pressure=mix(prev.x,target,relax);
    vi=mix(prev.z,vi,relax);
  }
  gl_FragColor=vec4(pressure,through,vi,count);
}`;
