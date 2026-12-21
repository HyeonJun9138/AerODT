// The wire carries six physical cameras. The two extra inference tiles are alternative
// projections of the same side photographs for the existing four-lens metric model.
const rad=Math.PI/180;
export function sidePixel(u,v,metricFov,nativeFov){
  const x=2*u-1,y=2*v-1,r=Math.hypot(x,y),theta=r*metricFov*rad/2;
  if(r>1||theta>=Math.PI/2)return null;
  const scale=r?Math.tan(theta)/(r*Math.tan(nativeFov*rad/2)):0;
  return [(.5+.5*x*scale),(.5+.5*y*scale)];
}
export function nativeCameraTile(image,cam){
  return image.height===2*image.width&&(cam===2||cam===3)?cam+4:cam;
}
export function drawPhysicalCameras(ctx,image,width,height){
  if(image.height!==2*image.width){ctx.drawImage(image,0,0,width,height);return;}
  const side=image.width/2;
  for(let i=0;i<6;i++){
    const source=nativeCameraTile(image,i);
    ctx.drawImage(image,source%2*side,Math.floor(source/2)*side,side,side,
      i%2*width/2,Math.floor(i/2)*height/3,width/2,height/3);
  }
}

const vertex='attribute vec2 corner; varying vec2 topUV; void main(){topUV=vec2(.5+.5*corner.x,.5-.5*corner.y);gl_Position=vec4(corner,0.,1.);}';
const fragment=`precision highp float;
  uniform sampler2D rgb; uniform float angle; uniform vec2 tangent,vertical; varying vec2 topUV;
  void main(){
    vec2 cell=topUV*vec2(2.,4.),uv=fract(cell);
    float col=floor(cell.x),row=floor(cell.y);
    if(row==1.||(row==0.&&vertical.x>0.)){
      vec2 disk=2.*uv-1.;float r=length(disk),theta=r*angle;
      if(r>1.||theta>=1.5707963){gl_FragColor=vec4(0.,0.,0.,1.);return;}
      vec2 focal=row==0.?vertical:tangent;
      uv=.5+.5*disk*(tan(theta)/(max(r,.000001)*(col<1.?focal.x:focal.y)));
      if(any(lessThan(uv,vec2(0.)))||any(greaterThan(uv,vec2(1.)))){gl_FragColor=vec4(0.,0.,0.,1.);return;}
    }
    gl_FragColor=texture2D(rgb,(vec2(col,row==3.?1.:row)+uv)/vec2(2.,3.));
  }`;

function surface(w,h){
  if(typeof OffscreenCanvas==='function')return new OffscreenCanvas(w,h);
  const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
function freeze(canvas){return canvas.transferToImageBitmap?.()??createImageBitmap(canvas);}
function gpuProjection(){
  const canvas=surface(2,4),gl=canvas.getContext('webgl',{alpha:false,antialias:false,depth:false});
  if(!gl)return null;
  const program=gl.createProgram();
  for(const [type,code] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type);gl.shaderSource(shader,code);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))return null;
    gl.attachShader(program,shader);gl.deleteShader(shader);
  }
  gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))return null;
  gl.useProgram(program);gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
  const attr=gl.getAttribLocation(program,'corner');
  gl.enableVertexAttribArray(attr);gl.vertexAttribPointer(attr,2,gl.FLOAT,false,0,0);
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  for(const p of [gl.TEXTURE_MIN_FILTER,gl.TEXTURE_MAG_FILTER])gl.texParameteri(gl.TEXTURE_2D,p,gl.LINEAR);
  for(const p of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T])gl.texParameteri(gl.TEXTURE_2D,p,gl.CLAMP_TO_EDGE);
  const angle=gl.getUniformLocation(program,'angle'),tangent=gl.getUniformLocation(program,'tangent'),vertical=gl.getUniformLocation(program,'vertical');
  return (image,rig)=>{
    if(gl.isContextLost()||2*image.width>gl.getParameter(gl.MAX_VIEWPORT_DIMS)[1])return null;
    if(canvas.width!==image.width){canvas.width=image.width;canvas.height=2*image.width;}
    gl.viewport(0,0,canvas.width,canvas.height);
    gl.uniform1f(angle,rig.hfov_deg*rad/2);gl.uniform2f(tangent,...rig.lateral_mounts.map(m=>Math.tan(m.hfov_deg*rad/2)));
    gl.uniform2f(vertical,...(rig.vertical_mounts?.map(m=>Math.tan(m.hfov_deg*rad/2))??[0,0]));
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
    gl.drawArrays(gl.TRIANGLES,0,3);
    return freeze(canvas);
  };
}
let gpu;
let softwareCanvas;
const indexMaps=new Map();
function softwareProjection(image,rig){
  const w=image.width,n=w/2;
  if(!softwareCanvas||softwareCanvas.width!==w)softwareCanvas=surface(w,2*w);
  const ctx=softwareCanvas.getContext('2d',{alpha:false,willReadFrequently:true});
  ctx.drawImage(image,0,0);ctx.drawImage(image,0,n,w,n,0,3*n,w,n);
  for(const row of (rig.vertical_mounts?[0,1]:[1])){
    const data=ctx.getImageData(0,row*n,w,n),src=new Uint32Array(data.data.buffer),out=ctx.createImageData(w,n);
    const pixels=new Uint32Array(out.data.buffer);
    const mounts=row?rig.lateral_mounts:rig.vertical_mounts;
    for(let cam=0;cam<2;cam++){
    const fov=mounts[cam].hfov_deg,key=[n,rig.hfov_deg,fov].join('/');
    let map=indexMaps.get(key);
    if(!map){
      if(indexMaps.size>=8)indexMaps.clear();
      map=new Int32Array(n*n).fill(-1);
      for(let y=0;y<n;y++)for(let x=0;x<n;x++){
        const uv=sidePixel((x+.5)/n,(y+.5)/n,rig.hfov_deg,fov);
        if(uv&&uv.every(v=>v>=0&&v<1))map[y*n+x]=Math.floor(uv[1]*n)*w+Math.floor(uv[0]*n);
      }
      indexMaps.set(key,map);
    }
    for(let y=0;y<n;y++)for(let x=0;x<n;x++){
      const i=map[y*n+x];pixels[y*w+cam*n+x]=i<0?0xff000000:src[cam*n+i];
    }
    }
    ctx.putImageData(out,0,row*n);
  }
  return freeze(softwareCanvas);
}
export function metricAndPhysicalCameras(image,rig){
  if(gpu===undefined)gpu=gpuProjection();
  return gpu?.(image,rig)??softwareProjection(image,rig);
}
