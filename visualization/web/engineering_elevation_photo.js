import * as T from 'three';

// Read the original tile's UVs, including its orientation and atlas offsets. No municipal
// photograph is stored a second time on disk. Each strip belongs to just one registered plane.
export function elevationPhotographs(tile,walls,launch) {
  const scale=12, gutter=3;
  const charts=walls.map(w=>{
    const start=new T.Vector3(w.start[1]-launch[1],0,launch[0]-w.start[0]);
    const end=new T.Vector3(w.end[1]-launch[1],0,launch[0]-w.end[0]);
    const tangent=end.clone().sub(start).normalize(),normal=new T.Vector3(tangent.z,0,-tangent.x);
    return {start,tangent,normal,width:Math.ceil(start.distanceTo(end)*scale),height:Math.ceil(w.height*scale),triangles:[]};
  });
  const canvas=document.createElement('canvas');canvas.width=Math.max(...charts.map(c=>c.width))+2*gutter;
  canvas.height=charts.reduce((h,c)=>h+c.height+2*gutter,0);
  const ctx=canvas.getContext('2d');ctx.fillStyle='#b6aca0';ctx.fillRect(0,0,canvas.width,canvas.height);
  let top=gutter;
  for(const chart of charts){
    const {start,tangent,normal,width,height}=chart;
    // Capture this strip's immutable offset for the later, instanced window placements.
    const stripTop=top;
    chart.uv=(x,y)=>[(gutter+T.MathUtils.clamp(x*scale,.5,width-.5))/canvas.width,
      (stripTop+T.MathUtils.clamp(height-y*scale,.5,height-.5))/canvas.height];
    tile.traverse(mesh=>{
      const geo=mesh.geometry,map=mesh.material?.map?.image;
      if(!map||!geo?.attributes.uv)return;
      const pos=geo.attributes.position,uv=geo.attributes.uv,idx=geo.index;
      const loc=Array.from({length:pos.count},(_,i)=>{
        const p=new T.Vector3().fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld).sub(start);
        return [p.dot(tangent),p.y,p.dot(normal)];
      });
      for(let i=0;i<(idx?.count??pos.count);i+=3){
        const ids=[0,1,2].map(j=>idx?idx.getX(i+j):i+j),v=ids.map(id=>loc[id]);
        if(!v.every(([x,,depth])=>Math.abs(depth)<.35&&x>=-.6&&x<=width/scale+.6))continue;
        const dst=v.map(([x,y])=>[gutter+x*scale,top+height-y*scale]);
        const src=ids.map(id=>[map.width*uv.getX(id),map.height*uv.getY(id)]);
        const [s,a,b]=src,[d,e,f]=dst;
        const u=a[0]-s[0],v0=a[1]-s[1],p=b[0]-s[0],q=b[1]-s[1],det=u*q-v0*p;
        if(Math.abs(det)<.001)continue;
        const ax=((e[0]-d[0])*q-(f[0]-d[0])*v0)/det,bx=((f[0]-d[0])*u-(e[0]-d[0])*p)/det;
        const ay=((e[1]-d[1])*q-(f[1]-d[1])*v0)/det,by=((f[1]-d[1])*u-(e[1]-d[1])*p)/det;
        if(Math.abs((e[0]-d[0])*(f[1]-d[1])-(e[1]-d[1])*(f[0]-d[0]))>2)chart.triangles.push(v);
        ctx.save();ctx.beginPath();ctx.moveTo(...d);ctx.lineTo(...e);ctx.lineTo(...f);ctx.closePath();ctx.clip();
        ctx.transform(ax,ay,bx,by,d[0]-ax*s[0]-bx*s[1],d[1]-ay*s[0]-by*s[1]);ctx.drawImage(map,0,0);ctx.restore();
      }
    });
    top+=height+2*gutter;
  }
  const texture=new T.CanvasTexture(canvas);texture.colorSpace=T.SRGBColorSpace;texture.flipY=false;texture.anisotropy=8;
  return {charts,texture};
}

// The same photographic illumination is projected onto the measured wall and its new relief.
// All optical cameras sample the same fixed facade coordinates.
export function registerElevationMaterial(material,photo,instanced) {
  material.userData.engineeringPhoto={photo,instanced};
  material.addEventListener('dispose',()=>photo.dispose());
}
export function applyElevationMaterial(shader,{photo,instanced}) {
  shader.uniforms.elevationPhoto={value:photo};
  const attr=instanced?'attribute vec4 siteChart;':'attribute vec2 siteUV;attribute float siteBlend;varying float fieldMix;';
  shader.vertexShader='varying vec2 elevationUv;\n'+attr+'\n'+shader.vertexShader.replace('#include <begin_vertex>',
    '#include <begin_vertex>\nelevationUv='+(instanced?'siteChart.xy+siteChart.zw*position.xy;':'siteUV;fieldMix=siteBlend;'));
  shader.fragmentShader=(instanced?'':'varying float fieldMix;')+'varying vec2 elevationUv;uniform sampler2D elevationPhoto;\n'+shader.fragmentShader.replace('#include <color_fragment>',
    `#include <color_fragment>
    vec3 facadePhoto=texture2D(elevationPhoto,elevationUv).rgb;
    float siteLight=dot(facadePhoto,vec3(.2126,.7152,.0722));
    `+(instanced?
      'diffuseColor.rgb*=.65+1.40*sqrt(siteLight);diffuseColor.rgb+=facadePhoto*.075;':
      `vec3 pigment=clamp(facadePhoto/(siteLight+.035),vec3(.62),vec3(1.32));
       diffuseColor.rgb*=mix(vec3(1.),pigment,.72)*(.57+.93*sqrt(siteLight));
       diffuseColor.rgb=mix(diffuseColor.rgb,facadePhoto*(.35+1.35*sampledDiffuseColor.rgb),fieldMix);`));
}

