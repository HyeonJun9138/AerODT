// A picture from a file lies on the graphics card at four bytes a pixel. Here the card itself packs one into blocks of
// four by four pixels (BC3, which the card of every computer reads directly): a quarter of the memory, and less to
// fetch for each pixel that is drawn. A few milliseconds of its time once, read back without waiting for it.
import {prelinkViewport} from './parallel_shader_compile.js';

const PACK=`
precision highp int;
uniform highp sampler2D u_from;
uniform vec4 u_level;        // level of the picture, its width and height, one where covered pixels count more
uniform float u_top;         // line of the target at which this level begins
vec3 low565(vec3 c){return floor(clamp(c,0.,1.)*vec3(31.,63.,31.)+.5);}
vec2 bytes565(vec3 c){float v=c.r*2048.+c.g*32.+c.b;return vec2(mod(v,256.),floor(v/256.));}
void main(){
    ivec2 at=ivec2(gl_FragCoord.xy)-ivec2(0,int(u_top)),size=ivec2(u_level.yz),corner=ivec2(at.x>>2,at.y)*4;
    int part=at.x&3;
    vec4 t[16];
    vec3 mean=vec3(0.);
    float sum=0.,low=1.,high=0.;
    for(int i=0;i<16;i++){
        t[i]=texelFetch(u_from,min(corner+ivec2(i&3,i>>2),size-1),int(u_level.x));
        float w=mix(1.,t[i].a+.004,u_level.w);
        mean+=t[i].rgb*w;sum+=w;low=min(low,t[i].a);high=max(high,t[i].a);
    }
    if(part<2){                                         // how much is covered: eight steps between two ends
        float a0=floor(high*255.+.5),a1=floor(low*255.+.5);
        uint near=0u,far=0u;
        if(a0>a1)for(int i=0;i<16;i++){
            uint k=uint(clamp(floor((a0-t[i].a*255.)/(a0-a1)*7.+.5),0.,7.)),code=k==0u?0u:k==7u?1u:k+1u;
            if(i<8)near|=code<<uint(3*i);else far|=code<<uint(3*i-24);
        }
        out_FragColor=(part==0?vec4(a0,a1,float(near&255u),float(near>>8&255u)):
            vec4(float(near>>16&255u),float(far&255u),float(far>>8&255u),float(far>>16&255u)))/255.;
        return;
    }
    mean/=sum;
    vec3 same=vec3(0.),cross3=vec3(0.),axis=vec3(.45,.75,.45);
    for(int i=0;i<16;i++){
        vec3 d=t[i].rgb-mean;
        float w=mix(1.,t[i].a+.004,u_level.w);
        same+=w*d*d;cross3+=w*d*d.gbr;                     // xx yy zz, xy yz zx
    }
    for(int k=0;k<5;k++){
        axis=vec3(dot(vec3(same.x,cross3.x,cross3.z),axis),dot(vec3(cross3.x,same.y,cross3.y),axis),dot(vec3(cross3.z,cross3.y,same.z),axis));
        axis/=max(1e-9,max(abs(axis.x),max(abs(axis.y),abs(axis.z))));
    }
    axis/=max(1e-6,length(axis));
    float from=0.,to=0.;
    for(int i=0;i<16;i++)if(u_level.w<.5||t[i].a>.02){float s=dot(t[i].rgb-mean,axis);from=min(from,s);to=max(to,s);}
    vec3 c0=low565(mean+axis*(to-.03*(to-from))),c1=low565(mean+axis*(from+.03*(to-from)));
    if(part==2){out_FragColor=vec4(bytes565(c0),bytes565(c1))/255.;return;}
    vec3 a=c0/vec3(31.,63.,31.),d=c1/vec3(31.,63.,31.)-a;
    float span=dot(d,d);
    uint codes=0u;
    if(span>0.)for(int i=0;i<16;i++){
        uint k=uint(clamp(floor(dot(t[i].rgb-a,d)/span*3.+.5),0.,3.)),code=k==0u?0u:k==3u?1u:k+1u;
        codes|=code<<uint(2*i);
    }
    out_FragColor=vec4(float(codes&255u),float(codes>>8&255u),float(codes>>16&255u),float(codes>>24&255u))/255.;
}
`;
const pause=ms=>new Promise(done=>setTimeout(done,ms));

// This is a compute draw: it cannot be skipped when the GPU is still linking
// its program. Start the real viewport program alongside the first downloads.
// Once a frame has room, use the finished program. Falling through to a
// synchronous draw on a timer can start the same expensive link twice.
export async function preparePacking(C,scene,closed){
  const link=prelinkViewport(C,scene,PACK);
  if(!link)return;
  try{
    while(!closed()&&!scene.context._gl.isContextLost?.()&&!link.warm(1)){
      scene.requestRender?.();
      await pause(24);
    }
  }finally{
    link.release();
  }
}

// The levels of a picture one below the other in one target, four pixels to a block: [width, height, line it starts at].
export function packedLevels(width,height){
  const levels=[];
  for(let w=width,h=height,top=0;;w=Math.max(1,w>>1),h=Math.max(1,h>>1)){
    levels.push({width:w,height:h,top,across:4*Math.ceil(w/4),lines:Math.ceil(h/4)});
    top+=Math.ceil(h/4);
    if(w===1&&h===1)return levels;
  }
}

// A packed copy of `texture` (with its smaller levels), or null where the card or the browser cannot. `covered`: the
// colour of pixels that cover nothing does not matter.
export async function squeeze(C,context,texture,{covered=true,closed=()=>false,waits=400}={}){
  if(!context.s3tc||!context.webgl2||!C.PixelFormat.RGBA_DXT5)return null;
  const {width,height}=texture,levels=packedLevels(width,height),last=levels[levels.length-1],{_gl:gl}=context;
  const target=new C.Texture({context,width,height:last.top+last.lines,pixelFormat:C.PixelFormat.RGBA,pixelDatatype:C.PixelDatatype.UNSIGNED_BYTE,
    sampler:C.Sampler.NEAREST});
  const readers=[];
  let framebuffer,command,fence;
  try{
    framebuffer=new C.Framebuffer({context,colorTextures:[target],destroyAttachments:false});
    const level=new C.Cartesian4();
    let top=0;
    command=context.createViewportQuadCommand(PACK,{framebuffer,
      uniformMap:{u_from:()=>texture,u_level:()=>level,u_top:()=>top}});
    const passState=new C.PassState(context);
    for(let k=0;k<levels.length;k++){
      const {width:w,height:h,top:line,across,lines}=levels[k];
      C.Cartesian4.fromElements(k,w,h,covered?1:0,level);top=line;
      command.renderState=C.RenderState.fromCache({viewport:new C.BoundingRectangle(0,line,across,lines),depthTest:{enabled:false},depthMask:false});
      passState.framebuffer=framebuffer;passState.viewport=new C.BoundingRectangle(0,line,across,lines);
      command.execute(context,passState);
      readers.push(context.readPixelsToPBO({x:0,y:line,width:across,height:lines,framebuffer}));
    }
    fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
    if(!fence)return null;
    gl.flush();
    // Expiry must not turn an asynchronous copy into a blocking GPU read.
    // The original sheet, including all mip levels, is still available.
    const stopped=()=>closed()||context.isDestroyed?.()||gl.isContextLost();
    for(let k=0;;k++){
      if(stopped())return null;
      if(gl.getSyncParameter(fence,gl.SYNC_STATUS)===gl.SIGNALED)break;
      if(k>=waits)return null;
      await pause(8);
    }
    if(stopped())return null;
    const data=readers.map((reader,k)=>{const bytes=new Uint8Array(levels[k].across*levels[k].lines*4);reader.getBufferData(bytes);return bytes;});
    return new C.Texture({context,width,height,pixelFormat:C.PixelFormat.RGBA_DXT5,sampler:texture.sampler,
      source:{width,height,arrayBufferView:data[0],mipLevels:data.slice(1)}});
  }finally{
    if(fence)gl.deleteSync(fence);
    for(const reader of readers)reader.destroy();
    command?.shaderProgram.destroy();framebuffer?.destroy();target.destroy();
  }
}
