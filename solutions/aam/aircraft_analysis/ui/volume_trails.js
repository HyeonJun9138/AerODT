// GPU pathlines carry the history of individual parcels. When a parcel
// leaves the volume or hits the wall its new head never joins the old tail.
export const parcels=960,history=72;
// Display colours of a pathline by where its parcel was released, and
// of the vortex cloud by its sense of rotation. The key above the view
// draws the same colours.
export const lineTints={free:[.71,.9,.98],surface:[.28,.92,1],rotor:[1,.66,.23]};
export const cloudTints={minus:[.06,.79,1],plus:[1,.47,.116]};
const vec=c=>'vec3('+c.join(',')+')';

// Use consecutive instances; thinning a cyclic emitter list by a fixed
// stride can discard every parcel belonging to three of four motors.
export function seedPlan(rake,drives){
  const disks=drives.map((_,i)=>i).filter(i=>rake!=='front'||drives[i].front);
  const compact=rake==='overview',multi=compact||rake==='all';
  const count=compact?270:multi?parcels:360;
  return Array.from({length:count},(_,i)=>{
    if(multi){
      const j=Math.floor(i/3);
      if(i%3===1)return [1,j%2];
      if(i%3===2&&disks.length)return [2,disks[j%disks.length]];
    }
    if(rake==='wing'||rake==='tail')return [1,rake==='wing'?0:1];
    if(rake==='rotor'||rake==='front'||rake==='boom'){
      if(disks.length)return [rake==='boom'?3:2,disks[i%disks.length]];
    }
    return [0,0];
  });
}
export const transport=`
uniform sampler2D trails,taps,emitters;
uniform ivec2 tapCount;
uniform int rake,stride;
uniform bool shift;
uniform float frameSeed;
float randomValue(float x){
  vec3 h=fract((x+vec3(.1,.2,.3))*vec3(.1031,.1030,.0973));
  h+=dot(h,h.yzx+33.33);
  return fract((h.x+h.y)*h.z);
}
vec3 seedPoint(int id,float u,float v,float f){
  ivec2 source=ivec2(texelFetch(emitters,ivec2(id,0),0).xy);
  int kind=source.x;
  if(kind>=2){
    int i=source.y;
    vec3 d=axis[i].xyz;
    float theta=u*6.283185;
    vec3 radius=vec3(-d.y,d.x,0)*cos(theta)+Z*sin(theta);
    if(kind==3)return hub[i].xyz+radius*hub[i].w*.43-d*(1.+4.*f);
    return hub[i].xyz+radius*hub[i].w*sqrt(.1+.86*v)+d*(1.+f);
  }
  if(kind==1){
    int row=source.y;
    int n=tapCount[row];
    if(n>0){
      // Bias some parcels toward the two outermost stations.
      float station=id%4==0?(id%8==0?.04*u:1.-.04*u):u;
      vec4 tap=texelFetch(taps,ivec2(min(n-1,int(station*float(n))),row),0);
      return vec3(tap.x,v<.5?tap.y-2.*f:tap.z+2.*f,tap.w);
    }
  }
  vec3 d=length(wind)>.01?normalize(wind):vec3(0,-1,0);
  vec3 right=normalize(cross(d,abs(d.y)<.95?Y:X));
  vec3 up=cross(right,d);
  float spread=rake==1?.15:.57;
  vec3 p=(right*((u*2.-1.)*spread)+up*((v-.43)*.42)-d*(.39+.29*f))*resolution+origin;
  return clamp(p,fromIndex(vec3(2)),fromIndex(vec3(dims-3)));
}
void main(){
  ivec2 uv=ivec2(gl_FragCoord.xy);
  if(uv.y>0){gl_FragColor=texelFetch(trails,uv-ivec2(0,shift?1:0),0);return;}
  int id=uv.x;
  vec4 old=texelFetch(trails,uv,0);
  float key=float(id)+.37*frameSeed;
  float life=float(stride)*(104.+148.*randomValue(float(id)*.913));
  vec3 mid=old.xyz+.5*stepH*centred(velocity,toIndex(old.xyz));
  vec3 p=old.xyz+stepH*centred(velocity,toIndex(mid));
  ivec3 nextCell=ivec3(floor(toIndex(p)+.5));
  if(old.w<.5||old.w>life||outer(nextCell)||solid(nextCell)||solid(ivec3(toIndex(mid)+.5))){
    p=seedPoint(id,randomValue(key),randomValue(key+7.5),randomValue(key+13.7));
    gl_FragColor=vec4(p,solid(ivec3(toIndex(p)+.5))?0.:1.);
  }else gl_FragColor=vec4(p,old.w+1.);
}`;

export const ribbons=`
uniform sampler2D trails,emitters;
uniform bool smoke;
uniform int stride;
uniform float screenY,pixelRatio;
varying vec4 colour;
varying float widthCoord;
void main(){
  int id=gl_InstanceID;
  int k=gl_VertexID/6,corner=gl_VertexID%6;
  vec4 a=texelFetch(trails,ivec2(id,k),0),b=texelFetch(trails,ivec2(id,k+1),0);
  int kind=int(texelFetch(emitters,ivec2(id,0),0).x);
  bool rotor=kind==2;
  // Two stored points of one parcel are one stride of steps apart, and
  // the head is at most that far ahead. Any other age gap is a new release.
  float steps=a.w-b.w,gap=float(stride);
  if(b.w<.5||steps<.5||(k>0?abs(steps-gap)>.1:steps>gap+.1)||length(a.xyz-b.xyz)>2.1*steps){
    gl_Position=vec4(2.,2.,2.,1.);return;
  }
  vec4 p=modelViewMatrix*vec4((a.xyz-origin)/resolution,1.);
  vec4 q=modelViewMatrix*vec4((b.xyz-origin)/resolution,1.);
  vec2 dir=normalize(p.xy/max(.01,-p.z)-q.xy/max(.01,-q.z)+vec2(.0000001));
  bool first=corner==0||corner==1||corner==3;
  float side=corner==0||corner==3||corner==5?-1.:1.;
  float t=(float(k)+(first?0.:1.))/${history-1}.;
  vec4 start=first?p:q;
  float px=pixelRatio*max(.0001,-start.z)*2./(screenY*projectionMatrix[1][1]);
  float radius=smoke?max(.003,.011*t):max(px*1.2,.0009);
  start.xy+=side*vec2(-dir.y,dir.x)*radius+dir*(first?1.:-1.)*min(.0005,.4*px);
  gl_Position=projectionMatrix*start;
  widthCoord=side;
  float opacity=(1.-smoothstep(.06,1.,t))*smoothstep(0.,.09,length(a.xyz-b.xyz)/steps);
  vec3 tint=rotor?${vec(lineTints.rotor)}:(kind==1?${vec(lineTints.surface)}:${vec(lineTints.free)});
  colour=vec4(tint,opacity*(smoke?.24:.88));
}`;
export const ink=`
varying vec4 colour;
varying float widthCoord;
void main(){
  gl_FragColor=vec4(colour.rgb,colour.a*(1.-smoothstep(.03,1.,abs(widthCoord))));
}`;

// Q = -tr((grad u)^2)/2. Show rotation-dominated regions only, not fast
// straight jets. Each sprite is depth tested at a real fluid cell.
export const cores=`
uniform float screenY;
uniform float qScale;
uniform bool smoke;
varying vec4 colour;
vec3 cv(ivec3 p){return texelFetch(velocity,pixel(p),0).xyz;}
void main(){
  ivec3 p=cell(ivec2(gl_VertexID%textureSize(velocity,0).x,gl_VertexID/textureSize(velocity,0).x));
  gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;
  vec3 pos=fromIndex(vec3(p));
  if(outer(p)||solid(p)||dot(pos-origin,deck.xyz)<deck.w+2.)return;
  vec3 width=fromIndex(vec3(p)+1.)-fromIndex(vec3(p)-1.);
  vec3 dx=(cv(p+iX)-cv(p-iX))/width.x,dy=(cv(p+iY)-cv(p-iY))/width.y,dz=(cv(p+iZ)-cv(p-iZ))/width.z;
  vec3 diag=vec3(dx.x,dy.y,dz.z);
  float Q=-.5*dot(diag,diag)-dx.y*dy.x-dx.z*dz.x-dy.z*dz.y;
  if(Q<qScale*.42)return;
  float power=smoothstep(.42,5.,Q/qScale);
  vec3 local=(pos-origin)/resolution;
  vec4 point=modelViewMatrix*vec4(local,1.);
  gl_Position=projectionMatrix*point;
  gl_PointSize=clamp(1.32*screenY*projectionMatrix[1][1]/(resolution*max(.01,-point.z)),2.,110.);
  vec3 curl=vec3(dy.z-dz.y,dz.x-dx.z,dx.y-dy.x);
  float strength=abs(curl.x)>abs(curl.y)?curl.x:-curl.y;
  vec3 shade=mix(${vec(cloudTints.minus)},${vec(cloudTints.plus)},smoothstep(-.2,.2,strength));
  colour=vec4(shade,power*(smoke?.22:.124));
}`;
export const mist=`
varying vec4 colour;
void main(){
  vec2 p=gl_PointCoord*2.-1.;
  gl_FragColor=vec4(colour.rgb,colour.a*max(0.,exp(-4.*dot(p,p))-.021));
}`;
